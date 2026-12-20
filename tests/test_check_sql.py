import io
import json
from pathlib import Path

import pytest

from recall_notice import cli, runner

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = json.loads((ROOT / "web-data" / "snapshot.json").read_text())
PLACEHOLDER_HOLD = SNAPSHOT["decisions"]["d3_postorig2_claude"]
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


@pytest.mark.parametrize("flags", [[], ["--verify"]], ids=["usage test only", "with --verify"])
def test_the_placeholder_lease_the_board_held_fails_the_check(capsys, tmp_path, flags):
    assert PLACEHOLDER_HOLD["card"]["verdict"] == "hold"
    f = tmp_path / "placeholder.sql"
    f.write_text(PLACEHOLDER_HOLD["candidate_sql"])
    code, out = _check(capsys, "HOOK-58", str(f), *flags)
    assert code == 1
    assert out["relied_on_recalled_premise"] is False
    assert "<email relay key>" in out["held_at_submission"] and "reviewer must pick it" in out["held_at_submission"]
    if flags:
        assert out["rerun"]["outcome"] == "not_applicable"


def test_the_check_and_the_approval_gate_hold_the_same_placeholder_for_the_same_reason(capsys, tmp_path):
    f = tmp_path / "placeholder.sql"
    f.write_text(PLACEHOLDER_HOLD["candidate_sql"])
    _, out = _check(capsys, "HOOK-58", str(f))
    verdict, check = runner.approval_check("relay_single", PLACEHOLDER_HOLD["candidate_sql"], "", None)
    assert verdict == "hold"
    assert check["reason"] == out["held_at_submission"]


@pytest.mark.parametrize("flags", [[], ["--verify"]], ids=["usage test only", "with --verify"])
def test_sql_with_no_relay_claim_stays_a_clean_pass(capsys, tmp_path, flags):
    f = tmp_path / "report.sql"
    f.write_text("SELECT tenant_id, count(*) FROM email_outbox GROUP BY tenant_id;\n")
    code, out = _check(capsys, "HOOK-58", str(f), *flags)
    assert code == 0
    assert "held_at_submission" not in out
    if flags:
        assert out["rerun"]["outcome"] == "not_applicable"


def test_the_check_reads_sql_from_standard_input(capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin", io.StringIO(PLACEHOLDER_HOLD["candidate_sql"]))
    code, out = _check(capsys, "HOOK-58")
    assert code == 1
    assert out["file"] == "<stdin>" and "<email relay key>" in out["held_at_submission"]
    monkeypatch.setattr("sys.stdin", io.StringIO((ROOT / "examples" / "mail-77-outbox.sql").read_text()))
    code, out = _check(capsys, "HOOK-58", "-")
    assert code == 0 and "held_at_submission" not in out
