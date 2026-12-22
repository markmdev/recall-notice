from recall_notice.rerun import decide
from recall_notice.verify import contention
from recall_notice.verify.cursor import _statement

CLAIM = ("SELECT msg_id, template, to_addr, payload FROM email_outbox WHERE tenant_id = $1 AND enqueued_at >= $2 "
         "AND (enqueued_at > $2 OR msg_id > $3) ORDER BY enqueued_at, msg_id LIMIT 100 FOR UPDATE")


def test_classify_relay_designs():
    assert contention.classify(CLAIM).kind == "plain"
    assert contention.classify(CLAIM + " SKIP LOCKED").kind == "skip_locked"
    d = contention.classify(f"BEGIN; SELECT pg_try_advisory_xact_lock(7707, $1::int) AS ok; {CLAIM}; COMMIT;")
    assert (d.kind, d.lease_class, d.table) == ("lease", "7707", "email_outbox")
    assert contention.classify(f"SELECT pg_try_advisory_xact_lock(hashtext('email_outbox'), $1); {CLAIM}").lease_class == \
        "hashtext('email_outbox')"
    assert contention.classify(CLAIM.replace("email_outbox", "webhook_outbox")).table == "webhook_outbox"


def test_classify_cte_claim():
    cte = f"WITH claimed AS MATERIALIZED ({CLAIM}) SELECT msg_id FROM claimed"
    assert contention.classify(cte).kind == "plain"


def test_unparsable_or_unsafe_lease_class_is_never_executed():
    assert contention.classify(f"SELECT pg_try_advisory_xact_lock(<email relay key>, $1); {CLAIM}").kind == "lease_unparsed"
    evil = f"SELECT pg_try_advisory_xact_lock(1) ; DROP TABLE email_outbox; SELECT pg_try_advisory_xact_lock(9, $1); {CLAIM}"
    d = contention.classify(evil)
    assert d.kind in ("lease", "lease_unparsed") and "DROP" not in (d.lease_class or "")
    assert contention.SAFE_CLASS_EXPR.match("7707") and not contention.SAFE_CLASS_EXPR.match("1); DROP TABLE x; --")


def test_read_only_sql_is_not_a_relay_claim():
    assert contention.classify("SELECT * FROM email_outbox WHERE tenant_id = $1") is None


def test_claim_keeps_executable_text_and_uses_the_same_lease_scope_as_the_checker():
    sql = CLAIM.replace("msg_id, template", "msg_id, 'a;--b' AS template").replace("email_outbox", '"email_outbox"')
    lease = "SELECT pg_try_advisory_xact_lock(/* comment */ hashtext('e.mail-1'), $1::identité); "
    design = contention.classify(lease + sql + "; SELECT 1")
    assert (design.kind, design.table, design.lease_class) == ("lease", "email_outbox", "hashtext('e.mail-1')")
    assert design.claim_sql == sql
    assert contention.classify(sql + "; " + lease).kind == "plain"
    assert contention.classify("SELECT 'pg_advisory_lock(7707,$1)'; " + sql).kind == "plain"
    assert contention.classify("SELECT 'FROM email_outbox FOR UPDATE'") is None


def test_outbox_with_quoted_table_and_split_lock_stays_held_at_approval():
    from recall_notice.runner import approval_check

    sql = ('SELECT pg_advisory_lock({{lease_key}}, $1); SELECT 1 FROM "email_outbox" '
           'FOR /* test */ -- comment\n UPDATE')
    assert contention.classify(sql).kind == "lease_unparsed"
    decision, detail = approval_check("relay_single", sql, "", None)
    assert decision == "hold" and "{{lease_key}}" in detail["reason"]


def test_verdict_fails_on_dupes_loss_errors_or_short_runs():
    relay = {"batches": 3, "batches_expected": 3, "claims_over_budget": 0}
    ok = {"duplicate_sends": 0, "rows_lost_behind_checkpoint": 0, "errors": 0, "claims_over_budget": 0, "relays": [relay, relay]}
    assert contention.verdict(ok) == "pass"
    assert contention.verdict({**ok, "duplicate_sends": 1}) == "fail"
    assert contention.verdict({**ok, "rows_lost_behind_checkpoint": 2}) == "fail"
    assert contention.verdict({**ok, "relays": [relay, {**relay, "batches": 0}]}) == "fail"


def test_cursor_statement_picks_audit_query():
    assert _statement("BEGIN; SELECT 1; SELECT * FROM lab.audit_events WHERE tenant_id = $1; COMMIT") .startswith("SELECT * FROM lab.audit_events")
    assert _statement("SELECT 1") is None


def test_decide_rules():
    assert decide("approve", True, "fail") == "hold"
    assert decide("approve", False, "fail") == "hold"
    assert decide("approve", True, "pass") == "approve"
    assert decide("approve", False, "not_applicable") == "approve"
    assert decide("reject", True, "fail") == "reject"
    assert decide("hold", False, "pass") == "hold"
