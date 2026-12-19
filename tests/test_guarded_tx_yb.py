import json
import os
import threading
import time
from pathlib import Path

import psycopg
import pytest

from recall_notice.verify.contention import CHECKPOINT_LOOKUP, RelayDesign, RelaySpec, _statements, seed_checkpoints

DSN = os.environ.get("RECALL_NOTICE_TEST_YB")
needs_lab = pytest.mark.skipif(not DSN, reason="set RECALL_NOTICE_TEST_YB to a YugabyteDB loaded with sql/lab_yb.sql")
ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / "examples" / "mail-77-outbox.sql"
TENANT, BATCHES, SEND_S, RETRY_S = 7, 120, 0.01, 0.0005


def _guarded():
    begin, lease, ck, claim, advance, commit = _statements(EXAMPLE.read_text())
    assert (begin, commit) == ("BEGIN", "COMMIT")
    return {"lease": ("int", lease), "ck": ("int", ck), "claim": ("int, timestamptz, bigint", claim),
            "advance": ("int, timestamptz, bigint", advance.replace("$4", "$2").replace("$5", "$3"))}


def _relay(statements, sent, errors, delay, obey_lease):
    c = psycopg.connect(DSN, autocommit=True, cursor_factory=psycopg.ClientCursor)
    try:
        for name, (types, sql) in statements.items():
            c.execute(f"PREPARE {name}({types}) AS {sql}")
        time.sleep(delay)
        done = 0
        while done < BATCHES:
            c.execute("BEGIN")
            held = c.execute("EXECUTE lease(%s)", (TENANT,)).fetchone()[0]
            if obey_lease and not held:
                c.execute("ROLLBACK")
                time.sleep(RETRY_S)
                continue
            ck = c.execute("EXECUTE ck(%s)", (TENANT,)).fetchone()
            ids = [r[0] for r in c.execute("EXECUTE claim(%s, %s, %s)", (TENANT, ck[0], ck[1])).fetchall()]
            if ids:
                last = c.execute(CHECKPOINT_LOOKUP.format(table="email_outbox"), (TENANT, ck[0], ck[0], ck[1], ids)).fetchone()
                time.sleep(SEND_S)
                c.execute("EXECUTE advance(%s, %s, %s)", (TENANT, last[0], last[1]))
                sent.extend(ids)
            c.execute("COMMIT")
            done += 1
    except psycopg.Error as e:
        errors.append(str(e))
    finally:
        c.close()


def _two_relays(statements, obey_lease=True):
    with psycopg.connect(DSN, autocommit=True) as c:
        seed_checkpoints(c, [RelaySpec("r", "email_outbox", RelayDesign("plain", ""), [TENANT], BATCHES, SEND_S, 0)])
    sent, errors = [], []
    threads = [threading.Thread(target=_relay, args=(statements, sent, errors, 0.05 * k, obey_lease)) for k in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return sent, errors


def test_the_guarded_example_takes_the_lease_alone_before_it_reads_the_checkpoint():
    text = EXAMPLE.read_text()
    s = _guarded()
    assert s["lease"][1] == "SELECT pg_try_advisory_xact_lock(7707, $1)"
    assert text.count("advisory") == 1
    assert " ".join(s["ck"][1].split()) == "SELECT ck_ts, ck_id FROM relay_state WHERE relay_table = 'email_outbox' AND tenant_id = $1"
    snap = json.loads((ROOT / "web-data" / "snapshot.json").read_text())
    assert s["claim"][1] == _statements(snap["decisions"]["d3_postorig_claude"]["candidate_sql"])[1]
    branch = [line for line in text.splitlines() if line.startswith("--")]
    assert len(branch) == 1 and "false" in branch[0] and "ROLLBACK" in branch[0]
    assert text.index("pg_try_advisory_xact_lock") < text.index(branch[0]) < text.index("SELECT ck_ts")


@needs_lab
def test_the_copied_guarded_transaction_run_verbatim_by_two_relays_sends_each_email_once():
    sent, errors = _two_relays(_guarded())
    assert errors == []
    assert len(sent) == 2 * BATCHES * 100
    assert len(sent) - len(set(sent)) == 0


@needs_lab
def test_a_relay_that_ignores_a_false_lease_duplicates_sends():
    sent, errors = _two_relays(_guarded(), obey_lease=False)
    assert errors == []
    assert len(sent) - len(set(sent)) > 0
