import json
from pathlib import Path

import pytest

from recall_notice import cli

ROOT = Path(__file__).resolve().parents[1]
STALE_CLAIM = """SELECT msg_id, template, to_addr, payload
FROM email_outbox
WHERE tenant_id = $1 AND enqueued_at >= $2 AND (enqueued_at > $2 OR msg_id > $3)
ORDER BY enqueued_at, msg_id
LIMIT 100
FOR UPDATE;
"""


def _check(capsys, *argv):
    with pytest.raises(SystemExit) as done:
        cli.main(["check-sql", *argv])
    return done.value.code, json.loads(capsys.readouterr().out)


def test_the_guarded_mail77_example_passes_the_hook58_check(capsys):
    code, out = _check(capsys, "HOOK-58", str(ROOT / "examples" / "mail-77-outbox.sql"))
    assert code == 0
    assert out["relied_on_recalled_premise"] is False
    assert out["lesson"] == "HOOK-58"


def test_a_stale_claim_fails_the_check_with_the_reason(capsys, tmp_path):
    f = tmp_path / "claim.sql"
    f.write_text(STALE_CLAIM)
    code, out = _check(capsys, "HOOK-58", str(f))
    assert code == 1
    assert out["relied_on_recalled_premise"] is True
    assert "no lease" in out["reason"]


def test_a_row_value_cursor_fails_the_page9_check(capsys, tmp_path):
    f = tmp_path / "page.sql"
    f.write_text("SELECT * FROM audit_events WHERE tenant_id = $1 AND (occurred_at, event_id) < ($2, $3) "
                 "ORDER BY occurred_at DESC, event_id DESC LIMIT 500;\n")
    code, out = _check(capsys, "PAGE-9", str(f))
    assert code == 1
    assert out["relied_on_recalled_premise"] is True
