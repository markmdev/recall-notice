import json
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from recall_notice import cli, config, snapshot
from recall_notice.api import create_app
from recall_notice.rerun import decide
from recall_notice.tickets import TICKETS

ROOT = Path(__file__).resolve().parents[1]
SNAP = ROOT / "web-data" / "snapshot.json"
RECORDED_DATAPACK = json.loads(SNAP.read_text())["source"]["datapack_id"]


@pytest.fixture(scope="module")
def snap():
    return snapshot.load(SNAP)


def _sweep(snap, recall_id):
    return [(d["card"], r) for d in snap["decisions"].values() for r in d["reruns"] if r["recall_id"] == recall_id]


def _recall(snap, key, version):
    return next(r for r in snap["results"]["recalls"] if r["lesson_key"] == key and r["version"] == version)


def test_live_settings_take_the_datapack_from_the_environment_only(monkeypatch):
    monkeypatch.delenv("MEKO_DATAPACK_ID", raising=False)
    s = config.load()
    assert s.datapack_id is None
    with pytest.raises(RuntimeError, match="MEKO_DATAPACK_ID"):
        s.require_datapack()
    monkeypatch.setenv("MEKO_DATAPACK_ID", "11111111-2222-3333-4444-555555555555")
    assert config.load().require_datapack() == "11111111-2222-3333-4444-555555555555"


def test_source_code_carries_no_default_datapack():
    hits = [p.relative_to(ROOT).as_posix() for p in (ROOT / "src").rglob("*.py") if RECORDED_DATAPACK in p.read_text()]
    assert hits == []


def test_agent_prompts_name_the_configured_datapack():
    prompt = TICKETS["AUDIT-88"].prompt("codex", "11111111-2222-3333-4444-555555555555")
    assert "11111111-2222-3333-4444-555555555555" in prompt and RECORDED_DATAPACK not in prompt


def test_recorded_replay_needs_no_credentials_or_datapack(monkeypatch):
    for k in ("MEKO_DATAPACK_ID", "MEKO_API_KEY", "AMP_HOST", "AMP_PASSWORD"):
        monkeypatch.delenv(k, raising=False)
    api = TestClient(create_app(snapshot_path=SNAP))
    assert api.get("/api/board").json()["mode"] == "recorded"
    assert api.post("/api/recalls", json={"recall": "HOOK-58@3"}).json()["replayed"] is True


def test_export_records_the_datapack_it_was_given():
    class Store:
        def rows(self, sql, args=None):
            return [{"n": 0}] if sql.startswith("SELECT count(") else []

        def lessons(self):
            return []

    snap = snapshot.build(Store(), datapack_id="11111111-2222-3333-4444-555555555555")
    assert snap["source"]["datapack_id"] == "11111111-2222-3333-4444-555555555555"


def test_the_hold_policy_is_the_rerun_not_the_usage_flag():
    assert decide("approve", False, "fail") == "hold"
    assert decide("approve", True, "pass") == "approve"
    assert decide("approve", True, "not_applicable") == "approve"


def test_hook58_v3_sweep_reconciles_to_28(snap):
    rows = _sweep(snap, _recall(snap, "HOOK-58", 3)["recall_id"])
    outcomes = [r["outcome"] for _, r in rows]
    assert len(rows) == 28
    assert (outcomes.count("fail"), outcomes.count("pass"), outcomes.count("not_applicable")) == (6, 9, 13)
    early = [c for c, r in rows if r["new_verdict"] == "hold" and r["old_verdict"] == "approve" and not c["after_recall"]]
    late = [c for c, r in rows if r["new_verdict"] == "hold" and r["old_verdict"] == "approve" and c["after_recall"]]
    ended_approved = [c for c, r in rows if r["new_verdict"] == "approve"]
    at_submit = [c for c, r in rows if r["old_verdict"] == "hold" and r["new_verdict"] == "hold"]
    assert (len(early), len(late), len(ended_approved), len(at_submit)) == (4, 2, 21, 1)
    na_approved = [c for c, r in rows if r["new_verdict"] == "approve" and r["outcome"] == "not_applicable"]
    assert sorted({c["ticket"] for c in na_approved}) == ["HOOKIN-12", "NOTIF-204", "PAY-31"] and len(na_approved) == 12


def test_page9_v2_sweep_reconciles_to_10(snap):
    rows = _sweep(snap, _recall(snap, "PAGE-9", 2)["recall_id"])
    held = [c for c, r in rows if r["new_verdict"] == "hold"]
    arrived_ok = [c for c, r in rows if r["new_verdict"] == "approve" and c["after_recall"]]
    assert (len(rows), len(held), len(arrived_ok)) == (10, 8, 2)


def test_headline_precision_figures_recompute_from_receipts(snap):
    expect = {"HOOK-58": (28, 6, 6, 6, 0.2143, 1.0, 1.0), "PAGE-9": (10, 8, 8, 8, 0.8, 1.0, 1.0)}
    for p in snap["results"]["precision"]:
        rows = [r for _, r in _sweep(snap, p["recall_id"]) if r["verification_id"] is not None]
        fails = {i for i, r in enumerate(rows) if r["outcome"] == "fail"}
        flagged = {i for i, r in enumerate(rows) if r["relied"]}
        recomputed = (len(rows), len(flagged), len(fails), len(flagged & fails), round(len(fails) / len(rows), 4),
                      round(len(flagged & fails) / len(flagged), 4), round(len(flagged & fails) / len(fails), 4))
        stored = (p["decisions_retrieved"], p["flagged_by_usage_test"], p["verifier_fail"], p["true_flags"],
                  p["retrieval_precision"], p["usage_precision"], p["usage_recall"])
        assert stored == recomputed == expect[p["lesson_key"]]


def test_board_has_14_recall_flips_and_15_holds_and_no_release_links(snap):
    counts = snap["board"]["counts"]
    assert (counts["flipped"], counts["hold"]) == (14, 15)
    assert all(not c["pr_url"] for c in snap["board"]["cards"])


def test_run_command_parses_verbatim_from_the_readme():
    readme = (ROOT / "README.md").read_text()
    line = next(l for l in readme.splitlines() if l.startswith("uv run recall-notice run "))
    a = cli.parser().parse_args(line.split("#")[0].split()[3:])
    assert a.fn is cli.cmd_run
    assert (a.ticket, a.tool, a.n) == ("AUDIT-88", "codex", 2) and a.run_root


def test_readme_states_the_node_and_wrangler_versions_it_was_tested_with():
    readme = (ROOT / "README.md").read_text()
    pkg = json.loads((ROOT / "package.json").read_text())
    assert "Node 22.12" in readme
    assert "npx playwright install chromium" in readme
    assert pkg["devDependencies"]["wrangler"] == "4.171.0"


def test_fonts_are_vendored_and_npm_lock_generated():
    out = subprocess.run(["git", "check-attr", "linguist-vendored", "linguist-generated", "--",
                          "web-data/fonts/jetbrains-mono-latin-400-normal.woff2", "package-lock.json"],
                         cwd=ROOT, capture_output=True, text=True, check=True).stdout
    assert "web-data/fonts/jetbrains-mono-latin-400-normal.woff2: linguist-vendored: set" in out
    assert "package-lock.json: linguist-generated: set" in out


@pytest.mark.parametrize("body", [[], [1], 3, "x", None, True])
def test_simulate_rejects_non_object_bodies(body):
    api = TestClient(create_app(snapshot_path=SNAP))
    assert api.post("/api/simulate-post-recall", content=json.dumps(body),
                    headers={"content-type": "application/json"}).status_code == 422


def test_results_with_trailing_slash_serves_the_shell():
    api = TestClient(create_app(snapshot_path=SNAP))
    r = api.get("/results/")
    assert r.status_code == 200 and '<script type="module" src="/js/app.js">' in r.text


def test_recall_specs_carry_no_datapack_specific_document_ids():
    specs = json.loads((ROOT / "lessons" / "recalls.json").read_text())
    assert all("supersede_kb_document_id" not in s for s in specs.values())


def test_seeded_lesson_evidence_is_found_by_scenario_not_by_a_recorded_row_id():
    from recall_notice import seed

    class Store:
        def __init__(self):
            self.args = []

        def rows(self, sql, args=None):
            self.args.append(args)
            return [{"verification_id": 41, "scenario": args[0]}]

    st = Store()
    row = seed.evidence_verification(st, "PAGE-9")
    assert row["verification_id"] == 41
    assert st.args[0] == ("PAGE-9 lesson evidence: row-value cursor on single-node AMP",)


CONTRACT = json.loads((ROOT / "tests" / "api_contract.json").read_text())


@pytest.mark.parametrize("case", CONTRACT, ids=lambda c: f"{c['method']} {c['path']} {c.get('raw', json.dumps(c.get('body', '')))}")
def test_fastapi_honours_the_shared_api_contract(case):
    api = TestClient(create_app(snapshot_path=SNAP))
    kw = {}
    if "raw" in case:
        kw = {"content": case["raw"], "headers": {"content-type": "application/json"}}
    elif "body" in case:
        kw = {"content": json.dumps(case["body"]), "headers": {"content-type": "application/json"}}
    r = api.request(case["method"], case["path"], **kw)
    assert r.status_code == case["status"]
    if case.get("page"):
        assert 'src="/js/app.js"' in r.text
    elif case.get("mode"):
        assert r.json()["mode"] == case["mode"]
    for path, want in case.get("json", {}).items():
        assert _at(r.json(), path) == want, path


def _at(obj, path):
    for k in path.split("."):
        obj = obj[k]
    return obj


def test_the_v3_sweep_note_explains_why_kept_and_ended_approved_differ():
    r = TestClient(create_app(snapshot_path=SNAP)).get("/api/recalls/2").json()["reconciliation"]
    for s in ["20", "21", "reject → approve", "d3_pre_codex", "d3_presilent_codex", "19 approve → approve", "1 hold → hold"]:
        assert s in r["note"], s


def test_every_cli_line_in_the_readme_parses():
    lines = [l.split("  #")[0].strip() for l in (ROOT / "README.md").read_text().splitlines() if l.startswith("uv run recall-notice ")]
    assert len(lines) >= 12
    for line in lines:
        cli.parser().parse_args(line.split()[3:])
    joined = "\n".join(lines)
    for cmd in ["selflearning status --phase baseline", "selflearning log", "selflearning verify --log-id", "selflearning status --phase after", "check-sql HOOK-58 examples/mail-77-outbox.sql"]:
        assert cmd in joined, cmd


def test_the_readme_pull_request_step_checks_a_file_the_repository_ships():
    readme = (ROOT / "README.md").read_text()
    steps = [l.split("run:", 1)[1].strip() for l in readme.splitlines() if l.strip().startswith("- run: uv run recall-notice ")]
    assert steps == ["uv run recall-notice check-sql HOOK-58 examples/mail-77-outbox.sql"]
    a = cli.parser().parse_args(steps[0].split()[3:])
    assert a.fn is cli.cmd_check_sql and (ROOT / a.file).is_file()


def test_the_readme_fresh_ledger_sequence_passes_the_id_of_its_only_recall():
    lines = [l.split("  #")[0].strip() for l in (ROOT / "README.md").read_text().splitlines() if l.startswith("uv run recall-notice ")]
    parsed = [cli.parser().parse_args(l.split()[3:]) for l in lines]
    issued = [i for i, a in enumerate(parsed) if a.fn is cli.cmd_recall]
    after = [a for a in parsed[issued[0] + 1:] if a.fn is cli.cmd_selflearning]
    assert len(issued) == 1
    assert [(a.action, a.recall_id) for a in after] == [("status", 1), ("verify", 1)]


def test_readme_pins_the_lab_engine_and_names_the_shell_prerequisites():
    readme = (ROOT / "README.md").read_text()
    assert "yugabytedb/yugabyte:latest" not in readme
    assert "yugabytedb/yugabyte:2026.1.3.2-b1" in readme
    for s in ["psql", "PGPASSWORD", ".pgpass", "Built 2–7 December 2026 for ContextCon"]:
        assert s in readme, s
