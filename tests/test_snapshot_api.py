from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from recall_notice import snapshot
from recall_notice.api import create_app, run_targets

SNAP = Path(__file__).resolve().parents[1] / "web-data" / "snapshot.json"


@pytest.fixture(scope="module")
def snap():
    return snapshot.load(SNAP)


@pytest.fixture(scope="module")
def api():
    return TestClient(create_app(snapshot_path=SNAP))


def test_every_card_has_a_detail_and_counts_add_up(snap):
    cards = snap["board"]["cards"]
    assert {c["decision_id"] for c in cards} == set(snap["decisions"])
    counts = snap["board"]["counts"]
    assert counts["approve"] + counts["hold"] + counts["reject"] == len(cards)
    assert counts["flipped"] == sum(1 for c in cards if c["flipped_by_recall_id"] is not None)


def test_every_flip_is_backed_by_a_failed_verification(snap):
    for d in snap["decisions"].values():
        card = d["card"]
        if card["flipped_by_recall_id"] is None:
            continue
        receipt = next(r for r in d["reruns"] if r["recall_id"] == card["flipped_by_recall_id"])
        assert receipt["outcome"] == "fail" and receipt["old_verdict"] == "approve" and receipt["new_verdict"] == "hold"
        assert any(v["outcome"] == "fail" for v in d["verifications"])


def test_precision_matches_the_receipts(snap):
    for row in snap["results"]["precision"]:
        receipts = [r for d in snap["decisions"].values() for r in d["reruns"] if r["recall_id"] == row["recall_id"]]
        assert row["verifier_fail"] == sum(1 for r in receipts if r["outcome"] == "fail")
        assert row["true_flags"] <= row["flagged_by_usage_test"]


def test_snapshot_records_two_real_recalls_with_indexed_kb(snap):
    real = [r for r in snap["results"]["recalls"] if r["kb_chunks"] and r["kb_chunks"] > 0]
    assert {r["lesson_key"] for r in real} >= {"HOOK-58", "PAGE-9"}
    assert all(r["memory_hash_before"] and r["memory_hash_before"] != r["memory_hash_after"] for r in real)


def test_recorded_api_serves_board_results_and_details(api, snap):
    h = api.get("/api/health").json()
    assert h["mode"] == "recorded" and h["cards"] == len(snap["board"]["cards"])
    board = api.get("/api/board").json()
    assert board["mode"] == "recorded" and len(board["cards"]) == h["cards"]
    some = board["cards"][0]["decision_id"]
    assert api.get(f"/api/decisions/{some}").json()["card"]["decision_id"] == some
    assert api.get("/api/decisions/nope").status_code == 404
    assert api.get("/api/results").json()["precision"]


def test_recorded_recall_is_a_replay_not_a_write(api):
    r = api.post("/api/recalls", json={"recall": "PAGE-9@2"}).json()
    assert r["mode"] == "recorded" and r["replayed"] is True and r["recall"]["lesson_key"] == "PAGE-9"
    assert r["sweep"] and all(x["recall_id"] == r["recall"]["recall_id"] for x in r["sweep"])
    assert api.post("/api/recalls", json={"recall": "NOPE@1"}).status_code == 404


def test_recorded_simulation_returns_stored_post_recall_runs(api):
    r = api.post("/api/simulate-post-recall", json={"ticket": "AUDIT-94", "tool": "codex"}).json()
    assert r["replayed"] is True and r["decisions"] and all(d["card"]["after_recall"] for d in r["decisions"])
    assert api.post("/api/simulate-post-recall", json={"ticket": "X-1", "tool": "codex"}).status_code == 422


def test_run_targets_follow_the_ticket_catalog_and_only_the_latest_recall_of_a_lesson(api, snap):
    recalls = snap["results"]["recalls"]
    by_id = {r["recall_id"]: r for r in recalls}
    assert run_targets(recalls, by_id[1]) == []
    hook = run_targets(recalls, by_id[2])
    assert [(t["ticket"], t["tool"]) for t in hook] == [("MAIL-77", "claude_code"), ("MAIL-77", "codex"),
                                                         ("HOOK-61", "claude_code"), ("HOOK-61", "codex")]
    fresh = [{"recall_id": 9, "lesson_key": "PAGE-9"}]
    assert {t["ticket"] for t in run_targets(fresh, fresh[0])} == {"AUDIT-88", "AUDIT-94"}
    assert run_targets([{"recall_id": 4, "lesson_key": "CNT-5"}], {"recall_id": 4, "lesson_key": "CNT-5"}) == []
    for target in hook:
        assert api.post("/api/simulate-post-recall", json=target).status_code == 200
    assert api.get("/api/recalls/3").json()["run_targets"] == run_targets(recalls, by_id[3])


def test_board_and_results_pages_share_one_shell_and_api_routes_still_win(api):
    for path in ("/", "/results"):
        page = api.get(path)
        assert page.status_code == 200
        assert '<script type="module" src="/js/app.js">' in page.text
    assert api.get("/js/app.js").headers["content-type"].startswith("text/javascript")
    assert api.get("/api/board").json()["cards"]
    assert api.get("/nope.js").status_code == 404
