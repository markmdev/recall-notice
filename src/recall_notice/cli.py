import argparse
import json
import re
import shutil
import sys
from pathlib import Path

from . import config, evidence, legacy, meko, recall, rerun, runner, seed, selflearning, store
from .lessons import CATALOG, SQL_INPUT, sql_statements, usage_test
from .tickets import TICKETS
from .verify import contention, cursor

ROOT = Path(__file__).resolve().parents[2]
LESSONS = ROOT / "lessons"
BUNDLED_RECALLS = ("HOOK-58", "PAGE-9")


def _store(s):
    return store.Store.connect(s)


def _meko(s, st, actor="recall-notice"):
    c = meko.from_settings(s, st, actor)
    c.ensure_conversation("maintainer", f"Recall Notice: {actor}")
    return c


def _print(obj):
    print(json.dumps(obj, indent=1, default=str))


def cmd_migrate(a, s):
    _store(s).migrate()
    print("schema applied")


def cmd_budget(a, s):
    st = _store(s)
    _print({"budget": s.search_budget, "cap": s.search_cap, "used": st.searches_used(s.search_budget),
            "all": st.rows("SELECT * FROM search_budget ORDER BY budget")})


def cmd_import_legacy(a, s):
    st = _store(s)
    legacy.seed_real_lessons(st)
    _print({"day2": legacy.import_day2(st, Path(a.day2)), "day3": legacy.import_day3(st, Path(a.day3), s.yb_dsn)})


def cmd_evidence(a, s):
    st = _store(s)
    fn = {"hook58-v3": lambda: evidence.hook58_v3(st, s.yb_dsn), "page9": lambda: evidence.page9(st, s.yb_dsn, s.amp_conninfo()),
          "feed33": lambda: evidence.feed33(st, s.yb_dsn), "cnt5": lambda: evidence.cnt5(st, s.yb_dsn),
          "split8": lambda: evidence.split8(st, s.yb_dsn)}[a.name]
    _print(fn())


def cmd_seed(a, s):
    st = _store(s)
    m = _meko(s, st, "seed")
    _print([seed.seed_lesson(m, st, k, LESSONS, s.backup_dir) for k in a.keys])


def cmd_recall(a, s):
    spec = json.loads((LESSONS / "recalls.json").read_text())[a.recall]
    req = recall.RecallRequest(
        lesson_key=spec["lesson_key"], version=spec["version"], reason=spec["reason"], premise_change=spec["premise_change"],
        memory_text=(LESSONS / spec["kb_file"]).read_text().split("\n", 2)[2].strip(), kb_name=spec["kb_file"],
        kb_text=(LESSONS / spec["kb_file"]).read_text(), recalled_by=spec["recalled_by"], reasoning=spec["reasoning"],
        plan=spec["plan"])
    st = _store(s)
    result = recall.issue(_meko(s, st, "recall"), st, req, s.backup_dir)
    _print(result)
    if a.sweep:
        _print(rerun.sweep(st, result["recall_id"], s.yb_dsn))


def cmd_sweep(a, s):
    _print(rerun.sweep(_store(s), a.recall_id, s.yb_dsn, set(a.only) if a.only else None))


def cmd_run(a, s):
    st = _store(s)
    ticket = TICKETS[a.ticket]
    root = Path(a.run_root)
    root.mkdir(parents=True, exist_ok=True)
    codex_home = None
    if a.tool == "codex":
        codex_home = runner.prepare_codex_home(root / "codex_home", Path(a.codex_auth).expanduser(), s.meko_url)
    out = []
    try:
        for _ in range(a.n):
            runner.guard_budget(st, s.search_budget, s.search_cap, ticket.max_searches + 1)
            run_dir = runner.run_agent(ticket, a.tool, root, s.meko_url, s.meko_api_key, s.require_datapack(),
                                       Path(a.claude_config_dir).expanduser() if a.claude_config_dir else None, codex_home)
            d = runner.ingest_run(st, run_dir, s, a.source, s.search_budget)
            out.append({k: d[k] for k in ("decision_id", "verdict", "search_count", "retrieved_ids_reported", "errors", "approval")})
            print(json.dumps(out[-1], default=str), file=sys.stderr)
    finally:
        if codex_home is not None:
            shutil.rmtree(codex_home, ignore_errors=True)
    _print(out)


def cmd_selflearning(a, s):
    st = _store(s)
    m = _meko(s, st, "selflearning")
    if a.action == "status":
        raw = selflearning.status(m, a.last)
        cid = st.insert_selflearning({"recall_id": a.recall_id, "phase": a.phase, "tool": "selflearning_status", "raw": raw})
        _print({"check_id": cid, **selflearning.summarize_status(raw)})
    elif a.action == "shortfalls":
        _print(selflearning.shortfalls(m, a.todo, a.last))
    elif a.action == "log":
        _print(selflearning.query_log(m, a.band, a.last, a.page))
    else:
        v = selflearning.verify(m, log_id=a.log_id)
        cid = st.insert_selflearning({"recall_id": a.recall_id, "phase": "after", "tool": "selflearning_verify", "log_id": a.log_id,
                                      "query": v.query, "band_before": v.band_before, "band_after": v.band_after,
                                      "score_before": v.score_before, "score_after": v.score_after, "outcome": v.outcome,
                                      "raw": v.raw})
        _print({"check_id": cid, "outcome": v.outcome, "band": [v.band_before, v.band_after],
                "score": [v.score_before, v.score_after], "query": v.query,
                "top": [(t.get("kind"), t.get("id"), round(t.get("score") or 0, 4)) for t in v.top_results[:3]]})


def recalled_lessons(results: dict) -> set[str]:
    return {r["lesson_key"] for r in results["recalls"]}


def verifier_for(statements, lesson: str | None) -> str | None:
    covers = {"relay_contention": contention.classify, "cursor_depth": cursor.reads_audit}
    return next((name for name in ([CATALOG[lesson].verifier] if lesson else covers) if name and covers[name](statements)), None)


def check_sql(sql: str, lesson: str | None = None, *, recalled=BUNDLED_RECALLS) -> dict:
    if lesson is not None and lesson not in recalled:
        raise ValueError("unknown recalled lesson")
    out = {"lesson": lesson, "test": None, "relied_on_recalled_premise": False, "can_verify": False}
    statements = sql_statements(sql)
    if not any(re.search(SQL_INPUT, s.normalized) for s in statements):
        message = "That doesn't look like a SQL statement to check." if statements else "Paste a SQL statement to check."
        return {**out, "verdict": "cant_check", "reason": "no SQL to check", "message": message}
    for key in ([lesson] if lesson else sorted(recalled)):
        usage = usage_test(key, statements)
        if CATALOG[key].verifier == "relay_contention":
            reason = contention.unevaluable_lease(statements)
            if reason:
                return {**out, "lesson": key, "test": usage.test, "verdict": "cant_check",
                        "held_at_submission": True, "reason": reason}
        if usage.relied or lesson:
            return {"lesson": key, "test": usage.test, "relied_on_recalled_premise": usage.relied,
                    "can_verify": bool(verifier_for(statements, key)),
                    "verdict": "hold" if usage.relied else "clear", "reason": usage.reason}
    return {**out, "can_verify": bool(verifier_for(statements, None)), "verdict": "clear", "reason": "submitted SQL does not depend on any recalled premise"}


def cmd_check_sql(a, s):
    recalled = recalled_lessons(json.loads(s.snapshot_path.read_text())["results"]) if s.snapshot_path.is_file() else BUNDLED_RECALLS
    lesson, file = a.lesson, a.file
    if lesson is not None and lesson not in recalled:
        if file is not None or lesson in CATALOG:
            print("recall-notice check-sql: unknown recalled lesson", file=sys.stderr)
            sys.exit(2)
        lesson, file = None, lesson
    path = Path(file) if file and file != "-" else None
    name = path.name if path else "<stdin>"
    try:
        sql = path.read_text() if path else sys.stdin.read()
    except OSError as err:
        print(f"recall-notice check-sql: error: {name}: {err.strerror}", file=sys.stderr)
        sys.exit(2)
    out = check_sql(sql, lesson, recalled=recalled)
    if out["verdict"] == "cant_check" and not out.get("held_at_submission"):
        print(f"recall-notice check-sql: error: {out['reason']} in {name}. {out['message']}", file=sys.stderr)
        sys.exit(2)
    out["file"] = name
    if a.verify:
        verifier = verifier_for(sql_statements(sql), out["lesson"])
        if verifier:
            outcome, metrics, _ = rerun.run_verifier(verifier, sql, s.yb_dsn)
        else:
            outcome, metrics = "not_applicable", {"reason": "no applicable database verifier"}
        out["rerun"] = {"verifier": verifier, "outcome": outcome, "summary": rerun.summarize(verifier, outcome, metrics)}
        if outcome == "fail":
            out["verdict"] = "hold"
    _print(out)
    sys.exit(0 if out["verdict"] == "clear" else 1)


def cmd_export(a, s):
    from . import snapshot
    st = _store(s)
    out = Path(a.out) if a.out else s.snapshot_path
    snap = snapshot.build(st, datapack_id=s.require_datapack())
    snapshot.write(snap, out)
    print(f"wrote {out.name}: {len(snap['board']['cards'])} cards, {len(snap['results']['lessons'])} lessons")


def cmd_serve(a, s):
    import uvicorn

    from . import api
    app = api.create_app(snapshot_path=Path(a.snapshot) if a.snapshot else None)
    uvicorn.run(app, host="127.0.0.1", port=a.port, log_level="info")


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="recall-notice")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("migrate").set_defaults(fn=cmd_migrate)
    sub.add_parser("budget").set_defaults(fn=cmd_budget)
    x = sub.add_parser("import-legacy")
    x.add_argument("--day2", required=True)
    x.add_argument("--day3", required=True)
    x.set_defaults(fn=cmd_import_legacy)
    x = sub.add_parser("evidence")
    x.add_argument("name", choices=["hook58-v3", "page9", "feed33", "cnt5", "split8"])
    x.set_defaults(fn=cmd_evidence)
    x = sub.add_parser("seed")
    x.add_argument("keys", nargs="+", choices=sorted(seed.SEEDED))
    x.set_defaults(fn=cmd_seed)
    x = sub.add_parser("recall")
    x.add_argument("recall", help="key in lessons/recalls.json, e.g. HOOK-58@3")
    x.add_argument("--sweep", action="store_true")
    x.set_defaults(fn=cmd_recall)
    x = sub.add_parser("sweep")
    x.add_argument("recall_id", type=int)
    x.add_argument("--only", nargs="*")
    x.set_defaults(fn=cmd_sweep)
    x = sub.add_parser("run")
    x.add_argument("ticket", choices=sorted(TICKETS))
    x.add_argument("tool", choices=["claude_code", "codex"])
    x.add_argument("--n", type=int, default=1)
    x.add_argument("--run-root", default="runs", help="where agent transcripts are written (default: ./runs)")
    x.add_argument("--source", default="day4_runner")
    x.add_argument("--claude-config-dir")
    x.add_argument("--codex-auth", default="~/.codex/auth.json")
    x.set_defaults(fn=cmd_run)
    x = sub.add_parser("selflearning")
    x.add_argument("action", choices=["status", "shortfalls", "log", "verify"])
    x.add_argument("--log-id")
    x.add_argument("--recall-id", type=int)
    x.add_argument("--phase", default="before", choices=["baseline", "before", "after"])
    x.add_argument("--todo", default="add_context")
    x.add_argument("--band", default="all")
    x.add_argument("--page", type=int, default=1)
    x.add_argument("--last", default="30d")
    x.set_defaults(fn=cmd_selflearning)
    x = sub.add_parser("check-sql", help="exit 1 if SQL depends on a recalled premise, leaves its lease key as a placeholder the approval "
                                         "check holds, or (with --verify) fails the YugabyteDB rerun; exit 2 if there is no SQL")
    x.add_argument("lesson", nargs="?", help="limit the check to one recalled lesson, e.g. HOOK-58")
    x.add_argument("file", nargs="?", help="SQL file; omit it or pass - to read standard input")
    x.add_argument("--verify", action="store_true")
    x.set_defaults(fn=cmd_check_sql)
    x = sub.add_parser("export")
    x.add_argument("--out")
    x.set_defaults(fn=cmd_export)
    x = sub.add_parser("serve")
    x.add_argument("--port", type=int, default=8787)
    x.add_argument("--snapshot")
    x.set_defaults(fn=cmd_serve)
    return p


def main(argv=None):
    a = parser().parse_args(argv)
    a.fn(a, config.load())


if __name__ == "__main__":
    main()
