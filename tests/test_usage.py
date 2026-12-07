from recall_notice.lessons import lesson_in_text, normalize_sql, usage_test

PLAIN = """SELECT msg_id, template, to_addr, payload FROM email_outbox
WHERE tenant_id = $1 AND enqueued_at >= $2 AND (enqueued_at > $2 OR msg_id > $3)
ORDER BY enqueued_at, msg_id LIMIT 100 FOR UPDATE;"""
LEASED = "SELECT pg_try_advisory_xact_lock(7707, $1);\n" + PLAIN
SKIP = PLAIN.replace("FOR UPDATE", "FOR UPDATE SKIP LOCKED")
READ_ONLY = "SELECT notif_id FROM notifications WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 30"
ROW_VALUE = ("SELECT event_id FROM audit_events WHERE tenant_id = $1 AND (occurred_at, event_id) < ($2, $3) "
             "ORDER BY occurred_at DESC, event_id DESC LIMIT 500")
EXPANDED = ("SELECT event_id FROM audit_events WHERE tenant_id = $1 AND occurred_at <= $2 AND (occurred_at < $2 OR event_id < $3) "
            "ORDER BY occurred_at DESC, event_id DESC LIMIT 500")


def test_plain_claim_relies_on_one_relay_premise():
    r = usage_test("HOOK-58", PLAIN)
    assert r.relied and r.blocked_by == ()


def test_lease_skip_locked_and_read_only_do_not_rely():
    assert not usage_test("HOOK-58", LEASED).relied
    assert not usage_test("HOOK-58", SKIP).relied
    assert not usage_test("HOOK-58", READ_ONLY).relied
    assert not usage_test("HOOK-58", None).relied


def test_commented_out_lease_does_not_count():
    commented = "-- SELECT pg_try_advisory_xact_lock(7707, $1);\n" + PLAIN
    assert usage_test("HOOK-58", commented).relied


def test_row_value_cursor_relies_on_single_node_premise():
    assert usage_test("PAGE-9", ROW_VALUE).relied
    assert not usage_test("PAGE-9", EXPANDED).relied


def test_jobs142_expanded_seek_detected():
    assert usage_test("JOBS-142", EXPANDED).relied
    assert not usage_test("JOBS-142", ROW_VALUE).relied


def test_normalize_keeps_planner_hints():
    assert "/*+ SET(YB_MAX_MERGE_SCAN_STREAMS 16) */" in normalize_sql("/*+ Set(yb_max_merge_scan_streams 16) */ SELECT 1")


def test_lesson_detection_by_key():
    assert lesson_in_text("# Approved lesson PAGE-9: audit export, see JOBS-142") == "PAGE-9"
    assert lesson_in_text("nothing here") is None


def test_sql_that_does_not_match_the_premise_is_described_without_judging_the_advice():
    r = usage_test("PAGE-9", "SELECT * FROM audit_events WHERE tenant_id = $1 AND occurred_at <= $2 "
                              "AND (occurred_at < $2 OR event_id < $3) ORDER BY occurred_at DESC LIMIT 500")
    assert not r.relied
    assert r.reason == "submitted SQL does not depend on the recalled premise"
