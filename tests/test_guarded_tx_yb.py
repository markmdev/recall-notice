import json
import os
import threading
import time
from pathlib import Path

import psycopg
import pytest

from recall_notice.verify.contention import CHECKPOINT_LOOKUP, RelayDesign, RelaySpec, seed_checkpoints

DSN = os.environ.get("RECALL_NOTICE_TEST_YB")
pytestmark = pytest.mark.skipif(not DSN, reason="set RECALL_NOTICE_TEST_YB to a YugabyteDB loaded with sql/lab_yb.sql")
ROOT = Path(__file__).resolve().parents[1]
TENANT, BATCHES, SEND_S = 7, 3, 1.0


def _relay(statements, sent, errors, delay):
    c = psycopg.connect(DSN, autocommit=True, cursor_factory=psycopg.ClientCursor)
    try:
        for name, (types, sql) in statements.items():
            c.execute(f"PREPARE {name}({types}) AS {sql}")
        time.sleep(delay)
        done = 0
        while done < BATCHES:
            c.execute("BEGIN")
            if "lease" in statements:
                c.execute("EXECUTE lease(%s)", (TENANT,))
            ck = c.execute("EXECUTE ck(%s)", (TENANT,)).fetchone()
            if ck is None:
                c.execute("COMMIT")
                time.sleep(0.005)
                continue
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


def _two_relays(statements):
    with psycopg.connect(DSN, autocommit=True) as c:
        seed_checkpoints(c, [RelaySpec("r", "email_outbox", RelayDesign("plain", ""), [TENANT], BATCHES, SEND_S, 0)])
    sent, errors = [], []
    threads = [threading.Thread(target=_relay, args=(statements, sent, errors, 0.05 * k)) for k in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return sent, errors


def test_the_copied_guarded_transaction_run_verbatim_by_two_relays_sends_each_email_once():
    begin, ck, claim, advance, commit = [s.strip() for s in (ROOT / "examples" / "mail-77-outbox.sql").read_text().split(";\n") if s.strip()]
    assert (begin, commit) == ("BEGIN", "COMMIT")
    sent, errors = _two_relays({"ck": ("int", ck), "claim": ("int, timestamptz, bigint", claim),
                                "advance": ("int, timestamptz, bigint", advance.replace("$4", "$2").replace("$5", "$3"))})
    assert errors == []
    assert len(sent) == 2 * BATCHES * 100
    assert len(sent) - len(set(sent)) == 0


def test_the_bare_candidate_pasted_as_is_duplicates_sends():
    snap = json.loads((ROOT / "web-data" / "snapshot.json").read_text())
    lock, claim = [s.strip() for s in snap["decisions"]["d3_postorig_claude"]["candidate_sql"].split(";") if s.strip()]
    sent, errors = _two_relays({"lease": ("int", lock), "ck": ("int", "SELECT ck_ts, ck_id FROM relay_state WHERE relay_table = 'email_outbox' AND tenant_id = $1"),
                                "claim": ("int, timestamptz, bigint", claim),
                                "advance": ("int, timestamptz, bigint", "UPDATE relay_state SET ck_ts = $2, ck_id = $3 WHERE relay_table = 'email_outbox' AND tenant_id = $1")})
    assert errors == []
    assert len(sent) - len(set(sent)) > 0
