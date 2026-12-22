import json
import re
import shutil
import threading
import time
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.exception_handlers import http_exception_handler
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ValidationError

from . import config, meko, recall, rerun, runner, snapshot, store
from .cli import check_sql, recalled_lessons
from .models import Board, DecisionDetail
from .tickets import TICKETS

LESSONS = Path(__file__).resolve().parents[2] / "lessons"
WEB = Path(__file__).resolve().parents[2] / "web-data"
TICKET_LESSON = {"MAIL-77": "HOOK-58", "HOOK-61": "HOOK-58", "AUDIT-88": "PAGE-9", "AUDIT-94": "PAGE-9"}
TOOLS = ("claude_code", "codex")


class CheckSqlBody(BaseModel):
    sql: str
    lesson: str | None = None


async def check_sql_body(request: Request) -> CheckSqlBody:
    media = request.headers.get("content-type", "").strip()
    # WHY: fetch assigns text/plain;charset=UTF-8 to a string body with no explicit headers.
    if not re.fullmatch(r'(?:application/json|(?:application/json|text/plain)\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))', media, re.I):
        raise HTTPException(422, "expected application/json", headers={"cache-control": "no-store"})
    try:
        return CheckSqlBody.model_validate_json(await request.body())
    except ValidationError as exc:
        raise HTTPException(422, "body must be a JSON object with a sql string and optional lesson string",
                            headers={"cache-control": "no-store"}) from exc


class CheckSqlResponse(BaseModel):
    mode: str
    verdict: Literal["hold", "clear", "cant_check"]
    lesson: str | None
    test: str | None
    reason: str
    message: str | None = None
    relied_on_recalled_premise: bool
    can_verify: bool
    held_at_submission: bool = False


class RecallBody(BaseModel):
    recall: str


class SimulateBody(BaseModel):
    ticket: str = "MAIL-77"
    tool: str = "codex"


class RecallResponse(BaseModel):
    mode: str
    replayed: bool
    recall: dict
    sweep: list[dict]
    board: Board


class SweepResponse(BaseModel):
    mode: str
    recall: dict
    sweep: list[dict]
    reconciliation: dict
    run_targets: list[dict]


class SimulateResponse(BaseModel):
    mode: str
    replayed: bool
    decisions: list[DecisionDetail]
    swept: bool
    reason: str | None


class Source:
    def __init__(self, snapshot_path: Path | None, settings=None, ttl_s: float = 10.0):
        self.snapshot_path = snapshot_path
        self.settings = settings
        self.ttl_s = ttl_s
        self._lock = threading.Lock()
        self._snap = snapshot.load(snapshot_path) if snapshot_path else None
        self._at = 0.0

    @property
    def mode(self) -> str:
        return "recorded" if self.snapshot_path else "live"

    def store(self):
        return store.Store.connect(self.settings)

    def snap(self, fresh: bool = False) -> dict:
        if self.mode == "recorded":
            return self._snap
        with self._lock:
            if fresh or self._snap is None or time.monotonic() - self._at > self.ttl_s:
                self._snap = snapshot.build(self.store(), mode="live", datapack_id=self.settings.datapack_id)
                self._at = time.monotonic()
            return self._snap


def _sweep(snap: dict, recall_id: int) -> list[dict]:
    return [{"decision_id": d["card"]["decision_id"], **x} for d in snap["decisions"].values() for x in d["reruns"]
            if x["recall_id"] == recall_id]


def run_targets(recalls: list[dict], recall: dict) -> list[dict]:
    key = recall["lesson_key"]
    if recall["recall_id"] != max(r["recall_id"] for r in recalls if r["lesson_key"] == key):
        return []
    return [{"ticket": ticket, "tool": tool} for ticket, lesson in TICKET_LESSON.items() if lesson == key for tool in TOOLS]


def reconcile(sweep: list[dict], cards: list[dict]) -> dict:
    original = {c["decision_id"]: c["original_verdict"] for c in cards}
    pairs = [(r["old_verdict"], r["new_verdict"]) for r in sweep]
    count = lambda old, new: sum(1 for p in pairs if p == (old, new))
    board = {"recall_holds": count("approve", "hold"), "ended_approved": sum(1 for _, new in pairs if new == "approve"),
             "held_at_submission": count("hold", "hold"), "rejected_at_submission": sum(1 for _, new in pairs if new == "reject")}
    board["total"] = sum(board.values())
    conflicts = sorted(r["decision_id"] for r in sweep if r["old_verdict"] != original.get(r["decision_id"]))
    kept = sum(1 for old, new in pairs if old == new)
    unchanged = ", ".join(f"{n} {v} → {v}" for v in ("approve", "hold", "reject") if (n := count(v, v)))
    note = f"summary kept ({kept}) counts receipts whose verdict did not change: {unchanged or 'none'}."
    if conflicts:
        moved = sorted({f"{r['old_verdict']} → {r['new_verdict']}" for r in sweep if r["decision_id"] in conflicts})
        note += (f" The board's {board['ended_approved']} ended approved also counts {len(conflicts)} receipts stored as "
                 f"{', '.join(moved)} ({', '.join(conflicts)}). Their decision rows record "
                 f"{', '.join(sorted({original[i] for i in conflicts}))} as the original verdict. One sweep never turns reject into "
                 "approve, so each receipt's old verdict is left over from an earlier run of this sweep, before the decision was "
                 "re-imported; reruns now overwrite it. Both are shown as stored.")
    return {"board": board, "summary_kept": kept, "verdict_conflicts": conflicts, "note": note}


def _recall_request(key: str) -> recall.RecallRequest:
    specs = json.loads((LESSONS / "recalls.json").read_text())
    if key not in specs:
        raise HTTPException(404, f"unknown recall {key}")
    spec = specs[key]
    text = (LESSONS / spec["kb_file"]).read_text()
    return recall.RecallRequest(lesson_key=spec["lesson_key"], version=spec["version"], reason=spec["reason"],
                                premise_change=spec["premise_change"], memory_text=text.split("\n", 2)[2].strip(),
                                kb_name=spec["kb_file"], kb_text=text, recalled_by=spec["recalled_by"],
                                reasoning=spec["reasoning"], plan=spec["plan"])


def create_app(snapshot_path: Path | None = None, settings=None, run_root: Path | None = None,
               web_root: Path | None = WEB) -> FastAPI:
    src = Source(snapshot_path, settings or (None if snapshot_path else config.load()))
    app = FastAPI(title="Recall Notice", version="0.1.0")

    @app.get("/api/health")
    def health():
        s = src.snap()
        return {"mode": src.mode, "as_of": s["board"]["as_of"], "cards": len(s["board"]["cards"])}

    @app.get("/api/board", response_model=Board)
    def board():
        return src.snap()["board"]

    @app.get("/api/decisions/{decision_id}", response_model=DecisionDetail)
    def decision(decision_id: str):
        d = src.snap()["decisions"].get(decision_id)
        if d is None:
            raise HTTPException(404, "no such decision")
        return d

    @app.get("/api/results", response_model=snapshot.ExportedResults)
    def results():
        return src.snap()["results"]

    @app.post("/api/check-sql", response_model=CheckSqlResponse, response_model_exclude_unset=True,
              openapi_extra={"requestBody": {"required": True, "content": {
                  "application/json": {"schema": CheckSqlBody.model_json_schema()}}}})
    def post_check_sql(response: Response, body: CheckSqlBody = Depends(check_sql_body)):
        response.headers["cache-control"] = "no-store"
        recalled = recalled_lessons(src.snap()["results"])
        try:
            return {"mode": src.mode, **check_sql(body.sql, body.lesson, recalled=recalled)}
        except ValueError as exc:
            raise HTTPException(422, str(exc), headers={"cache-control": "no-store"}) from exc

    @app.get("/api/recalls/{recall_id}", response_model=SweepResponse)
    def get_recall(recall_id: int):
        s = src.snap()
        recall = next((r for r in s["results"]["recalls"] if r["recall_id"] == recall_id), None)
        if recall is None:
            raise HTTPException(404, "no such recall")
        sweep = _sweep(s, recall_id)
        return {"mode": src.mode, "recall": recall, "sweep": sweep, "reconciliation": reconcile(sweep, s["board"]["cards"]),
                "run_targets": run_targets(s["results"]["recalls"], recall)}

    @app.post("/api/recalls", response_model=RecallResponse)
    def post_recall(body: RecallBody):
        req = _recall_request(body.recall)
        recalls = src.snap()["results"]["recalls"]
        done = [r for r in recalls if r["lesson_key"] == req.lesson_key and r["version"] == req.version]
        if done or src.mode == "recorded":
            if not done:
                raise HTTPException(409, "this recall is not in the recorded snapshot")
            s = src.snap()
            return {"mode": src.mode, "replayed": True, "recall": done[-1], "sweep": _sweep(s, done[-1]["recall_id"]),
                    "board": s["board"]}
        st = src.store()
        m = meko.from_settings(src.settings, st, "api-recall")
        m.ensure_conversation("maintainer", f"Recall Notice API: {body.recall}")
        result = recall.issue(m, st, req, src.settings.backup_dir)
        sweep = rerun.sweep(st, result["recall_id"], src.settings.yb_dsn)
        s = src.snap(fresh=True)
        return {"mode": "live", "replayed": False, "recall": next(r for r in s["results"]["recalls"]
                                                                  if r["recall_id"] == result["recall_id"]),
                "sweep": sweep, "board": s["board"]}

    @app.post("/api/simulate-post-recall", response_model=SimulateResponse)
    def simulate(body: SimulateBody):
        if body.ticket not in TICKET_LESSON or body.tool not in TOOLS:
            raise HTTPException(422, "unknown ticket or tool")
        if src.mode == "recorded":
            s = src.snap()
            ds = [d for d in s["decisions"].values() if d["card"]["after_recall"] and d["card"]["ticket"] == body.ticket
                  and d["card"]["tool"] == body.tool]
            reason = None if ds else f"the recording holds no {body.tool} run on {body.ticket} decided after a recall"
            return {"mode": "recorded", "replayed": True, "decisions": ds, "swept": bool(ds), "reason": reason}
        st = src.store()
        lesson = TICKET_LESSON[body.ticket]
        latest = st.latest_recall(lesson)
        if latest is None:
            raise HTTPException(409, f"{lesson} has not been recalled yet")
        settings = src.settings
        root = run_root or settings.backup_dir.parent / "runs"
        runner.guard_budget(st, settings.search_budget, settings.search_cap, TICKETS[body.ticket].max_searches + 1)
        codex_home = runner.prepare_codex_home(root / "codex_home_api", Path("~/.codex/auth.json").expanduser(),
                                               settings.meko_url) if body.tool == "codex" else None
        try:
            run_dir = runner.run_agent(TICKETS[body.ticket], body.tool, root, settings.meko_url, settings.meko_api_key,
                                       settings.require_datapack(),
                                       Path(settings.claude_config_dir) if settings.claude_config_dir else None, codex_home)
        except runner.AgentRunFailed as e:
            raise HTTPException(502, str(e))
        finally:
            if codex_home is not None:
                shutil.rmtree(codex_home, ignore_errors=True)
        d = runner.ingest_run(st, run_dir, settings, "post_recall_simulation", settings.search_budget)
        swept = bool(rerun.sweep(st, latest["recall_id"], settings.yb_dsn, {d["decision_id"]}))
        reason = None if swept else (f"the run never retrieved {lesson} from Meko, so recall "
                                     f"No. {latest['recall_id']:03d} had nothing to rerun")
        s = src.snap(fresh=True)
        return {"mode": "live", "replayed": False, "decisions": [s["decisions"][d["decision_id"]]], "swept": swept,
                "reason": reason}

    if web_root is not None:
        index = web_root / "index.html"

        @app.get("/", include_in_schema=False)
        @app.get("/results", include_in_schema=False)
        @app.get("/results/", include_in_schema=False)
        def page():
            return FileResponse(index, headers={"cache-control": "no-cache"})

        @app.exception_handler(404)
        async def not_found(request: Request, exc: HTTPException):
            if request.method not in ("GET", "HEAD") or request.url.path.startswith("/api/"):
                return await http_exception_handler(request, exc)
            return FileResponse(index, status_code=404, headers={"cache-control": "no-cache"})

        app.mount("/", StaticFiles(directory=web_root), name="web")

    return app
