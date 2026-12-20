import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from recall_notice import api, rerun, runner, snapshot, store
from recall_notice.tickets import TICKETS

SNAP = Path(__file__).resolve().parents[1] / "web-data" / "snapshot.json"
RECORDED_RUN = "audit-94-codex-20261207T131415-47ff"


class Settings:
    search_budget = "test"
    search_cap = 100
    meko_url = "http://127.0.0.1:1"
    meko_api_key = ""
    datapack_id = "generated"
    claude_config_dir = None
    yb_dsn = ""

    def __init__(self, root: Path):
        self.backup_dir = root / "backups"

    def require_datapack(self):
        return self.datapack_id

    def amp_conninfo(self):
        return {}


class Ledger:
    def searches_used(self, budget):
        return 0

    def latest_recall(self, lesson_key):
        return {"recall_id": 3, "lesson_key": lesson_key}


def child(monkeypatch, exit_status: int):
    def run(cmd, **kw):
        return subprocess.CompletedProcess(cmd, exit_status)

    monkeypatch.setattr(runner, "subprocess", SimpleNamespace(run=run, DEVNULL=subprocess.DEVNULL))


@pytest.fixture
def live(monkeypatch, tmp_path):
    calls = {"ingest": [], "sweep": [], "swept": []}

    def ingest(st, run_dir, settings, source, budget):
        calls["ingest"].append(run_dir)
        return {"decision_id": RECORDED_RUN}

    def sweep(st, recall_id, yb_dsn, only=None):
        calls["sweep"].append((recall_id, only))
        return calls["swept"]

    monkeypatch.setattr(store.Store, "connect", classmethod(lambda cls, settings: Ledger()))
    monkeypatch.setattr(runner, "ingest_run", ingest)
    monkeypatch.setattr(rerun, "sweep", sweep)
    monkeypatch.setattr(snapshot, "build", lambda st, mode, datapack_id: {**snapshot.load(SNAP), "mode": mode})
    client = TestClient(api.create_app(settings=Settings(tmp_path), run_root=tmp_path / "runs", web_root=None))
    return client, calls


def test_an_agent_process_that_exits_non_zero_fails_the_run_before_any_run_record_is_written(monkeypatch, tmp_path):
    child(monkeypatch, 1)
    with pytest.raises(runner.AgentRunFailed, match="claude exited with status 1"):
        runner.run_agent(TICKETS["AUDIT-94"], "claude_code", tmp_path, "http://127.0.0.1:1", "", "generated", None, None)
    assert list(tmp_path.rglob("run.json")) == []


def test_an_agent_process_that_exits_zero_leaves_a_run_record_to_ingest(monkeypatch, tmp_path):
    child(monkeypatch, 0)
    run_dir = runner.run_agent(TICKETS["AUDIT-94"], "claude_code", tmp_path, "http://127.0.0.1:1", "", "generated", None, None)
    assert (run_dir / "run.json").exists()


def test_a_live_run_whose_agent_exits_non_zero_is_an_http_error_and_ingests_nothing(monkeypatch, live):
    client, calls = live
    child(monkeypatch, 1)
    r = client.post("/api/simulate-post-recall", json={"ticket": "AUDIT-94", "tool": "claude_code"})
    assert r.status_code == 502
    assert "claude exited with status 1" in r.json()["detail"]
    assert calls["ingest"] == [] and calls["sweep"] == []


def test_a_live_run_that_never_retrieved_the_lesson_says_no_sweep_applied(monkeypatch, live):
    client, calls = live
    child(monkeypatch, 0)
    r = client.post("/api/simulate-post-recall", json={"ticket": "AUDIT-88", "tool": "claude_code"})
    body = r.json()
    assert r.status_code == 200 and calls["sweep"] == [(3, {RECORDED_RUN})]
    assert body["swept"] is False
    assert "PAGE-9" in body["reason"] and "No. 003" in body["reason"]
    assert [d["card"]["decision_id"] for d in body["decisions"]] == [RECORDED_RUN]


def test_a_live_run_that_the_recall_swept_says_so(monkeypatch, live):
    client, calls = live
    calls["swept"].append({"decision_id": RECORDED_RUN, "outcome": "pass"})
    child(monkeypatch, 0)
    body = client.post("/api/simulate-post-recall", json={"ticket": "AUDIT-94", "tool": "claude_code"}).json()
    assert body["swept"] is True and body["reason"] is None


def test_the_sweep_reconciliation_counts_a_rejection_once_and_its_total_is_every_receipt():
    sweep = [{"decision_id": "a", "old_verdict": "approve", "new_verdict": "hold"},
             {"decision_id": "b", "old_verdict": "reject", "new_verdict": "reject"},
             {"decision_id": "c", "old_verdict": "hold", "new_verdict": "hold"}]
    cards = [{"decision_id": i, "original_verdict": v} for i, v in (("a", "approve"), ("b", "reject"), ("c", "hold"))]
    board = api.reconcile(sweep, cards)["board"]
    assert board == {"recall_holds": 1, "ended_approved": 0, "held_at_submission": 1, "rejected_at_submission": 1, "total": 3}
