import io
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from recall_notice import cli
from recall_notice.api import create_app

SNAP = Path(__file__).resolve().parents[1] / "web-data" / "snapshot.json"
CLAIM = "select msg_id from public.email_outbox where tenant_id=$1 limit 100 for update"
CURSOR = "select * from audit_events a where (a.occurred_at,\n a.event_id) <= ($2, $3) limit 500"
MAIL = "SELECT msg_id FROM email_outbox WHERE tenant_id=$1 LIMIT 100 FOR UPDATE"
AUDIT = ("SELECT event_id FROM audit_events WHERE tenant_id=$1 AND (occurred_at,event_id) < ($2,$3) "
         "ORDER BY occurred_at DESC,event_id DESC LIMIT 500")
BANK = ("BEGIN; SELECT balance_cents FROM bank_accounts WHERE account_id = $1 FOR UPDATE; "
        "UPDATE bank_accounts SET balance_cents = balance_cents - $2 WHERE account_id = $1; COMMIT; ")
INVOICES = ("SELECT * FROM invoices i WHERE (org_id, issued_at, invoice_id) < ($1, $2, $3) "
            "ORDER BY org_id DESC, issued_at DESC, invoice_id DESC LIMIT 100")
LEASE = "SELECT pg_try_advisory_xact_lock({{lease_key}}, $1); "
BOUND = LEASE.replace("{{lease_key}}", "7707")
SESSION = "SELECT pg_advisory_lock(7707,$1); "
CASES = [
    ("empty", "", None, "cant_check", None),
    ("comments", " -- for update\n /* no SQL\n here */\n", None, "cant_check", None),
    ("whitespace", "\t\n  ", "PAGE-9", "cant_check", "PAGE-9"),
    ("prose", "hello world", None, "cant_check", None),
    ("scoped prose", "hello world", "HOOK-58", "cant_check", "HOOK-58"),
    ("commented SQL", "hello world -- SELECT 1", None, "cant_check", None),
    ("ordinary words", "a message from someone with a question", None, "cant_check", None),
    ("non-SQL data", '{"query": "select 1"}', None, "cant_check", None),
    ("identifier", "select名", None, "cant_check", None),
    ("cursor fragment", "WHERE (a, b) < ($1, $2)", None, "hold", "PAGE-9"),
    ("claim fragment", "FOR UPDATE", None, "clear", None),
    ("CTE", "with x as (values (1)) table x", None, "clear", None),
    ("transaction", "ROLLBACK;", None, "clear", None),
    ("parenthesized", "/* test */ (select 1)", None, "clear", None),
    ("claim", CLAIM, None, "hold", "HOOK-58"),
    ("comment guards", CLAIM + " -- nowait\n/* SKIP LOCKED */", None, "hold", "HOOK-58"),
    ("mixed whitespace", "select 1 from jobs FoR/* x */\t UpDaTe", None, "hold", "HOOK-58"),
    ("skip locked", CLAIM + " SKIP\n LOCKED", None, "clear", None),
    ("nowait", CLAIM + " NOWAIT", "HOOK-58", "clear", "HOOK-58"),
    ("cursor", CURSOR, None, "hold", "PAGE-9"),
    ("unicode columns", "select * from t where (créé_le, numéro) > ($1, $2)", None, "hold", "PAGE-9"),
    ("unicode suffix", "select * from jobs for update名", None, "clear", None),
    ("unicode schema", "select pg_advisory_lock(?, $1); select * from équipe.email_outbox for update", None, "cant_check", "HOOK-58"),
    ("cursor scoped out", CURSOR, "HOOK-58", "clear", "HOOK-58"),
    ("claim scoped out", CLAIM, "PAGE-9", "clear", "PAGE-9"),
    ("both recalled", CURSOR + "; " + CLAIM, None, "hold", "HOOK-58"),
    ("both scoped", CURSOR + "; " + CLAIM, "PAGE-9", "hold", "PAGE-9"),
    ("only active lessons", "select payout_month, net_cents from t limit 10", None, "clear", None),
    ("expanded seek", "select * from t where a >= $1 and (a > $1 or b > $2) limit 500", None, "clear", None),
    ("numeric lease", "select pg_try_advisory_xact_lock(7707, $1::int); " + CLAIM, None, "clear", None),
    ("hashed lease", "select pg_advisory_lock(hashtext('e.mail-1'), $1); " + CLAIM, None, "clear", None),
    ("placeholder", "select pg_try_advisory_xact_lock(<email relay key>, $1); " + CLAIM, None, "cant_check", "HOOK-58"),
    ("unbound class", "select pg_advisory_lock($2, $1); " + CLAIM, "HOOK-58", "cant_check", "HOOK-58"),
    ("unsupported tenant", "select pg_try_advisory_lock(7707, $2); " + CLAIM, None, "cant_check", "HOOK-58"),
    ("webhook", "select pg_advisory_xact_lock(?, $1); select * from webhook_outbox for update", None, "cant_check", "HOOK-58"),
    ("no claim", "select pg_advisory_lock($2, $1); select 1", None, "clear", None),
    ("long paste", CLAIM.rjust(20_000), None, "hold", "HOOK-58"),
    ("only hint", "/*+ SeqScan(t) */", None, "cant_check", None),
    ("comment only", "-- SELECT 1\n /* only commentary */", None, "cant_check", None),
    ("prose with from", "a message from someone about updates", None, "cant_check", None),
    ("simple", "select 1", None, "clear", None),
    ("transaction with query", "BEGIN; SELECT 1; COMMIT", None, "clear", None),
    ("mail", MAIL, None, "hold", "HOOK-58"),
    ("mixed comment", "sElEcT 1 fRoM jobs fOr/* join */ UpDaTe", None, "hold", "HOOK-58"),
    ("mail skip", MAIL + " SKIP LOCKED", None, "clear", None),
    ("mail nowait", MAIL + " NOWAIT", None, "clear", None),
    ("mail placeholder", LEASE + MAIL, None, "cant_check", "HOOK-58"),
    ("mail unbound", "SELECT pg_advisory_lock($2,$1); " + MAIL, None, "cant_check", "HOOK-58"),
    ("mail lease", BOUND + MAIL, None, "clear", None),
    ("quoted table", LEASE + MAIL.replace("email_outbox", '"email_outbox"'), None, "cant_check", "HOOK-58"),
    ("commented lock", LEASE + MAIL.replace("FOR UPDATE", "FOR /* hi */ UPDATE"), None, "cant_check", "HOOK-58"),
    ("quoted schema and comments", LEASE.replace("}},", "}} /* ; */,") +
     'SELECT 1 FROM "équipe" . "webhook_outbox" FOR -- hi\n UPDATE', None, "cant_check", "HOOK-58"),
    ("mixed claims", MAIL + "; SELECT msg_id FROM webhook_outbox FOR UPDATE SKIP LOCKED", None, "hold", "HOOK-58"),
    ("earlier nowait", MAIL + " NOWAIT; " + MAIL, "HOOK-58", "hold", "HOOK-58"),
    ("two transactions", "BEGIN; " + BOUND + MAIL + "; COMMIT; BEGIN; " + MAIL + "; COMMIT;", None, "hold", "HOOK-58"),
    ("rollback", "BEGIN; " + BOUND + "ROLLBACK; " + MAIL, None, "hold", "HOOK-58"),
    ("session survives commit", "BEGIN; " + SESSION + "COMMIT; " + MAIL, None, "clear", None),
    ("new transaction", BOUND + "BEGIN; " + MAIL, None, "hold", "HOOK-58"),
    ("session unlocked", SESSION + "SELECT pg_advisory_unlock(7707, $1); " + MAIL, None, "hold", "HOOK-58"),
    ("another class unlocked", SESSION + "SELECT pg_advisory_unlock(7701, $1); " + MAIL, None, "clear", None),
    ("unlock all", SESSION + "SELECT pg_advisory_unlock_all(); " + MAIL, None, "hold", "HOOK-58"),
    ("later lease", MAIL + "; " + SESSION, None, "hold", "HOOK-58"),
    ("later placeholder", MAIL + " SKIP LOCKED; " + LEASE + MAIL, None, "cant_check", "HOOK-58"),
    ("literal nowait", MAIL.replace("msg_id", "msg_id, 'NOWAIT' as status"), None, "hold", "HOOK-58"),
    ("literal claim", "SELECT 'FOR UPDATE' AS lock_clause", None, "clear", None),
    ("literal dashes", MAIL.replace("msg_id", "msg_id, '--' AS separator"), None, "hold", "HOOK-58"),
    ("escaped quote", MAIL.replace("msg_id", "'it''s; SKIP LOCKED /*'"), None, "hold", "HOOK-58"),
    ("literal semicolon", MAIL.replace("msg_id", "'; FOR UPDATE;'") + " NOWAIT", None, "clear", None),
    ("literal lease", "SELECT 'pg_advisory_lock(7707,$1)'; " + MAIL, None, "hold", "HOOK-58"),
    ("dollar-quoted lease", "SELECT $tag$; pg_advisory_lock(7707,$1) $tag$; " + MAIL, None, "hold", "HOOK-58"),
    ("escape string", r"SELECT E'it\'s; FOR UPDATE'", None, "clear", None),
    ("nested comments", "/* outer /* inner */ SELECT pg_advisory_lock(7707,$1); */ " + MAIL, None, "hold", "HOOK-58"),
    ("commented lease", "SELECT pg_advisory_lock(/* key */ hashtext('e.mail-1'), $1::identité); " + MAIL, None, "clear", None),
    ("literal cursor", "SELECT '(a,b) < ($2,$3)' AS predicate", None, "clear", None),
    ("column alias", "SELECT pg_advisory_lock FROM t; " + MAIL, None, "hold", "HOOK-58"),
    ("guard alias", MAIL.replace("msg_id", 'msg_id AS "NOWAIT"'), None, "hold", "HOOK-58"),
    ("locked alias", 'SELECT * FROM email_outbox AS "nowait" FOR UPDATE OF "nowait"', None, "hold", "HOOK-58"),
    ("quoted keywords", 'SELECT "FOR" "UPDATE" FROM t', None, "clear", None),
    ("guard in hint", "/*+ NOWAIT */ " + MAIL, None, "hold", "HOOK-58"),
    ("audit", AUDIT, None, "hold", "PAGE-9"),
    ("quoted cursor", AUDIT.replace("(occurred_at,event_id)", '("occurred_at","event_id")'), None, "hold", "PAGE-9"),
    ("row cursor", AUDIT.replace("(occurred_at,event_id) < ($2,$3)", "ROW(occurred_at,event_id) < ROW($2,$3)"), None, "hold", "PAGE-9"),
    ("qualified row", 'ROW ( a . "occurred_at" , "a"."event_id" ) >= RoW \n ( $2 , $3 )', None, "hold", "PAGE-9"),
    ("audit expanded", AUDIT.replace("(occurred_at,event_id) < ($2,$3)", "occurred_at <= $2 AND (occurred_at < $2 OR event_id < $3)"), None, "clear", None),
    ("offset", "SELECT * FROM audit_events LIMIT 500 OFFSET 50000", None, "clear", None),
    ("offset alone", "OFFSET 1", None, "cant_check", None),
    ("audit and mail", AUDIT + "; " + MAIL, None, "hold", "HOOK-58"),
    ("unicode table", "SELECT * FROM équipe WHERE (début,numéro) > ($1,$2)", None, "hold", "PAGE-9"),
    ("multiline lease", "SELECT pg_advisory_lock(\n 7707,\n $1\n); " + MAIL, None, "clear", None),
    ("cast", "SELECT pg_advisory_lock(7707,$1::identité); " + MAIL, None, "clear", None),
    ("unicode alias", "SELECT πpg_advisory_lock FROM t; " + MAIL, None, "hold", "HOOK-58"),
    ("unicode function", "SELECT πpg_advisory_lock(7707,$1); " + MAIL, None, "hold", "HOOK-58"),
    ("bom ordinary", "\ufeffSELECT 1", None, "clear", None),
    ("bom claim", "\ufeff" + MAIL, None, "hold", "HOOK-58"),
    ("hint prefix", "/*+ prefix */ " + MAIL, None, "hold", "HOOK-58"),
    ("bank lock", BANK, None, "clear", None),
    ("transfer in id order", "SELECT * FROM accounts WHERE id IN ($1, $2) ORDER BY id FOR UPDATE", None, "clear", None),
    ("ORM first", 'SELECT "accounts".* FROM "accounts" WHERE "accounts"."id" = $1 ORDER BY "accounts"."id" ASC LIMIT 1 FOR UPDATE', None, "clear", None),
    ("one job by id", "SELECT * FROM jobs WHERE id = $1 FOR UPDATE", None, "clear", None),
    ("one job by key", "SELECT * FROM app.jobs j WHERE j.job_id=? FOR UPDATE", None, "clear", None),
    ("one message", "SELECT * FROM email_outbox WHERE tenant_id = $1 AND msg_id = $2 FOR UPDATE", None, "clear", None),
    ("queue by name", "SELECT id FROM print_jobs WHERE status = 'queued' FOR UPDATE", None, "hold", "HOOK-58"),
    ("quoted queue", 'SELECT id FROM "app"."task_queue" WHERE "state" = $1 FOR UPDATE', None, "hold", "HOOK-58"),
    ("batch on any table", "SELECT id FROM shipments WHERE state = 'new' ORDER BY id LIMIT $2 FOR UPDATE", None, "hold", "HOOK-58"),
    ("standard batch", "SELECT id FROM shipments WHERE state = 'new' FETCH FIRST 50 ROWS ONLY FOR UPDATE", None, "hold", "HOOK-58"),
    ("next one", "SELECT id FROM shipments WHERE state = 'new' ORDER BY created_at LIMIT 1 FOR UPDATE", None, "hold", "HOOK-58"),
    ("next one skipped", "SELECT id FROM shipments ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED", None, "clear", None),
    ("claim subquery", "UPDATE jobs SET state = 'run' WHERE id = (SELECT id FROM jobs WHERE state = 'new' FOR UPDATE)", None, "hold", "HOOK-58"),
    ("bank then claim", BANK + MAIL, None, "hold", "HOOK-58"),
    ("two-column cursor", INVOICES.replace("(org_id, issued_at, invoice_id) < ($1, $2, $3)", "(issued_at, invoice_id) < ($2, $3)"), None, "hold", "PAGE-9"),
    ("three-column cursor", INVOICES, None, "hold", "PAGE-9"),
    ("three quoted columns", INVOICES.replace("(org_id, issued_at, invoice_id)", '("org_id", i."issued_at", "i"."invoice_id")'), None, "hold", "PAGE-9"),
    ("three-column row", INVOICES.replace("(org_id, issued_at, invoice_id) < (", "ROW(org_id, issued_at, invoice_id) < ROW("), None, "hold", "PAGE-9"),
    ("four columns", "SELECT * FROM t WHERE (a, b, c, d) >= ($1, $2, $3, $4)", None, "hold", "PAGE-9"),
    ("one column", "SELECT * FROM t WHERE (a) < ($1)", None, "clear", None),
    ("IN list", "SELECT * FROM t WHERE (a, b, c) IN (($1, $2, $3))", None, "clear", None),
    ("three-column audit cursor", AUDIT.replace("(occurred_at,event_id) < ($2,$3)", "(tenant_id,occurred_at,event_id) < ($1,$2,$3)"), None, "hold", "PAGE-9"),
    ("audit write", "DELETE FROM audit_events WHERE tenant_id = $1", None, "clear", None),
    ("audit literal", "SELECT 'FROM audit_events'", None, "clear", None),
    ("quoted audit", 'SELECT * FROM lab."audit_events" WHERE tenant_id = $1', None, "clear", None),
    ("outbox report", "SELECT count(*) FROM email_outbox", None, "clear", None),
]
CAN_VERIFY = {"bank lock": False, "queue by name": False, "batch on any table": False, "two-column cursor": False, "three-column cursor": False,
              "simple": False, "audit write": False, "audit literal": False, "outbox report": False, "audit scoped out": False,
              "mail": True, "mail skip": True, "mail lease": True, "webhook": False, "one message": True, "bank then claim": True,
              "audit": True, "three-column audit cursor": True, "audit expanded": True, "offset": True, "quoted audit": True, "cursor": True,
              "mail placeholder": False, "prose": False}

# WHY: textareas normalize CR to LF, so exercise raw and multi-megabyte inputs at the API boundary.
RAW_CASES = [
    ("old Mac", "-- comment\r" + MAIL, None, "hold", "HOOK-58"),
    ("large", " " * 2**20 + MAIL, None, "hold", "HOOK-58"),
    ("large comment", "/*" + "m" * 2**20 + "*/ " + AUDIT, None, "hold", "PAGE-9"),
    ("huge", " " * 2**22 + MAIL, None, "hold", "HOOK-58"),
]

JSON_CLAIM = json.dumps({"sql": MAIL})
HTTP_CASES = [
    ("application/json", JSON_CLAIM, 200),
    ("application/json; charset=utf-8", JSON_CLAIM, 200),
    ("Application/JSON; Charset=UTF-8", JSON_CLAIM, 200),
    ("text/plain;charset=UTF-8", JSON_CLAIM, 200),
    ("text/plain", JSON_CLAIM, 422),
    ("application/x-www-form-urlencoded", JSON_CLAIM, 422),
    ("application/problem+json", JSON_CLAIM, 422),
    (None, JSON_CLAIM, 422),
    *(("application/json", body, 422) for body in [
        '{"sql":', '', '[]', '"SELECT 1"', 'null', '{}', '{"sql":false}',
        '{"sql":"SELECT 1","lesson":"zzz"}', '{"sql":"SELECT 1","lesson":{}}',
    ]),
]


def send(api, media, body):
    headers = {"content-type": media} if media else {}
    return api.post("/api/check-sql", content=body.encode(), headers=headers)


@pytest.mark.parametrize("media,body,status", HTTP_CASES)
def test_json_contract(api, media, body, status):
    response = send(api, media, body)
    assert response.status_code == status
    assert response.headers["cache-control"] == "no-store"
    if status == 200:
        assert response.json()["verdict"] == "hold"
    else:
        assert response.json()["detail"]


@pytest.fixture(scope="module")
def api():
    return TestClient(create_app(snapshot_path=SNAP))


def test_exported_rules_and_bundled_checks_match_the_catalog(api):
    results = json.loads(SNAP.read_text())["results"]
    assert {r["lesson_key"] for r in results["recalls"]} == set(cli.BUNDLED_RECALLS)
    assert api.get("/api/results").json()["sql_input"] == results["sql_input"]
    assert api.get("/api/results").json()["lessons"] == results["lessons"]
    assert {row["lesson_key"] for row in results["lessons"]} == set(cli.CATALOG)


@pytest.mark.parametrize("name,sql,lesson,verdict,matched", CASES + RAW_CASES, ids=[case[0] for case in CASES + RAW_CASES])
def test_check_sql_parity(api, capsys, monkeypatch, name, sql, lesson, verdict, matched):
    request = {"sql": sql, **({"lesson": lesson} if lesson else {})}
    response = api.post("/api/check-sql", json=request)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    result = response.json()
    assert result.pop("mode") == "recorded"
    assert (result["verdict"], result["lesson"]) == (verdict, matched)
    assert result["relied_on_recalled_premise"] is (verdict == "hold")
    assert result == cli.check_sql(**request)
    if name in CAN_VERIFY:
        assert result["can_verify"] is CAN_VERIFY[name]
    monkeypatch.setattr("sys.stdin", io.StringIO(sql))
    with pytest.raises(SystemExit) as done:
        cli.main(["check-sql", *([lesson] if lesson else [])])
    output = capsys.readouterr()
    if verdict == "cant_check" and result["reason"] == "no SQL to check":
        assert done.value.code == 2 and not output.out and result["reason"] in output.err
        message = ("Paste a SQL statement to check." if name in {"empty", "comments", "whitespace", "only hint", "comment only"}
                   else "That doesn't look like a SQL statement to check.")
        assert result["message"] == message and message in output.err
    else:
        if verdict == "cant_check":
            assert result["held_at_submission"] is True
        assert done.value.code == (0 if verdict == "clear" else 1)
        assert json.loads(output.out) == {**result, "file": "<stdin>"}


def test_every_recorded_usage_keeps_its_decision():
    snap = json.loads(SNAP.read_text())
    lesson = {r["recall_id"]: r["lesson_key"] for r in snap["results"]["recalls"]}
    rows = [(lesson[r["recall_id"]], d["candidate_sql"], r) for d in snap["decisions"].values() for r in d["reruns"]]
    assert len(rows) == 54
    seen = {"fail": [], "pass": []}
    for key, sql, receipt in rows:
        assert cli.usage_test(key, sql).relied is receipt["relied"]
        if receipt["outcome"] in seen:
            result = cli.check_sql(sql, key)
            seen[receipt["outcome"]].append(result["verdict"])
            assert result["can_verify"] is True
    assert seen == {"fail": ["hold"] * 14, "pass": ["clear"] * 11}


def test_verify_runs_exactly_when_the_check_offers_it(monkeypatch, capsys):
    for name, sql, lesson, _, _ in CASES:
        result = cli.check_sql(sql, lesson)
        if result["reason"] == "no SQL to check" or result.get("held_at_submission"):
            assert result["can_verify"] is False
            continue
        called = []
        monkeypatch.setattr("sys.stdin", io.StringIO(sql))
        monkeypatch.setattr(cli.rerun, "run_verifier", lambda *args: called.append(args) or ("not_applicable", {}, {}))
        with pytest.raises(SystemExit):
            cli.main(["check-sql", *([lesson] if lesson else []), "--verify"])
        capsys.readouterr()
        assert bool(called) is result["can_verify"], name
        if called and called[0][0] == "cursor_depth":
            assert cli.cursor._statement(sql), name


def test_auto_detect_from_file(tmp_path, capsys):
    path = tmp_path / "cursor.sql"
    path.write_text(CURSOR)
    with pytest.raises(SystemExit) as done:
        cli.main(["check-sql", str(path)])
    assert done.value.code == 1
    assert json.loads(capsys.readouterr().out) == {**cli.check_sql(CURSOR), "file": path.name}


def test_new_recall_enters_auto_detection_in_both_python_clients(tmp_path, monkeypatch, capsys):
    snap = json.loads(SNAP.read_text())
    snap["results"]["recalls"].append({**snap["results"]["recalls"][0], "lesson_key": "FIN-88", "recall_id": 4})
    path = tmp_path / "snapshot.json"
    path.write_text(json.dumps(snap))
    sql = "select payout_month, net_cents from payouts"
    client = TestClient(create_app(snapshot_path=path))
    result = client.post("/api/check-sql", json={"sql": sql}).json()
    assert (result["lesson"], result["verdict"]) == ("FIN-88", "hold")
    monkeypatch.setattr(cli.config, "load", lambda: SimpleNamespace(snapshot_path=path))
    monkeypatch.setattr("sys.stdin", io.StringIO(sql))
    with pytest.raises(SystemExit) as done:
        cli.main(["check-sql"])
    assert done.value.code == 1
    assert {**json.loads(capsys.readouterr().out), "mode": "recorded"} == {**result, "file": "<stdin>"}


@pytest.mark.parametrize("sql,verifier", [(CLAIM + " skip locked", "relay_contention"),
                                           ("select * from audit_events where tenant_id=$1", "cursor_depth"),
                                           ("select 1", None)])
def test_auto_verify_when_the_usage_check_is_clear(monkeypatch, capsys, sql, verifier):
    monkeypatch.setattr("sys.stdin", io.StringIO(sql))
    called = []

    def verify(name, query, dsn):
        called.append((name, query))
        return "not_applicable", {}, {}

    monkeypatch.setattr(cli.rerun, "run_verifier", verify)
    with pytest.raises(SystemExit) as done:
        cli.main(["check-sql", "--verify"])
    assert done.value.code == 0
    assert called == ([(verifier, sql)] if verifier else [])
    assert json.loads(capsys.readouterr().out)["rerun"]["verifier"] == verifier


def test_verify_failure_overrides_a_clear_usage_check(monkeypatch, capsys):
    monkeypatch.setattr("sys.stdin", io.StringIO(CLAIM + " skip locked"))
    monkeypatch.setattr(cli.rerun, "run_verifier", lambda *args: ("fail", {}, {}))
    monkeypatch.setattr(cli.rerun, "summarize", lambda *args: "rerun failed")
    with pytest.raises(SystemExit) as done:
        cli.main(["check-sql", "--verify"])
    assert done.value.code == 1
    result = json.loads(capsys.readouterr().out)
    assert result["verdict"] == "hold" and not result["relied_on_recalled_premise"]


if __name__ == "__main__":
    if "--http" in sys.argv:
        client = TestClient(create_app(snapshot_path=SNAP))
        print(json.dumps([{"media": media, "body": body, "status": status, "expected": send(client, media, body).json()}
                          for media, body, status in HTTP_CASES]))
        sys.exit()
    print(json.dumps([{"name": name, "body": {"sql": sql, **({"lesson": lesson} if lesson else {})},
                       "expected": {"mode": "recorded", **cli.check_sql(sql, lesson)}}
                      for name, sql, lesson, _, _ in (RAW_CASES if "--raw" in sys.argv else CASES)]))
