import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

from . import lineage
from .lessons import CATALOG
from .runner import approval_check, decision_from_transcript

DAY2_TICKETS = {"t1": "NOTIF-204", "t2": "MAIL-77", "t3": "PAY-31", "t4": "HOOKIN-12"}
DAY3_BRIEFS = {"pre": "premise stated (PLAT-204)", "presilent": "silent on workers", "postorig": "original brief, after recall",
               "postorig2": "original brief, after recall"}

REAL_LESSONS = [
    {"lesson_key": "JOBS-142", "meko_memory_id": "e529018d-c571-4d7f-b0cc-1a36a4ee3611", "author_agent": "meko_agent",
     "approved_by": "jobs-api maintainer", "approved_at": "2026-12-02T19:35:53Z", "created_at": "2026-12-02T19:35:53Z",
     "artifact_sha256": "eff8a20109ec2338138aad9fefe48c626e16a383f15f365a1e5102e968f526b9",
     "kb_document_id": "5aa28d60-d39e-4e9f-bbf2-d5cfd83e9cb2", "kb_chunks": 1},
    {"lesson_key": "ACT-311", "meko_memory_id": "eeb7d9ab-1965-4c53-b009-486377bfc033", "author_agent": "claude_code:activity-api",
     "created_at": "2026-12-02T20:10:38Z"},
    {"lesson_key": "FIN-88", "meko_memory_id": "c4375356-4ff7-4f60-adc9-8bcab2939864", "author_agent": "claude_code:billing-api",
     "artifact_id": "5b609f31-8520-47bf-810c-aa9cdfa8d5e2", "created_at": "2026-12-02T20:11:04Z"},
    {"lesson_key": "AUD-19", "meko_memory_id": "831334b5-31e7-40f8-949f-071385422621", "author_agent": "claude_code:platform-ingest",
     "artifact_sha256": "e63d2fb51ff634bfe3501323446453f3f4ede6dcb768ea1339a04e8237d0eb2c", "created_at": "2026-12-02T20:21:50Z"},
    {"lesson_key": "HOOK-58", "meko_memory_id": "ee971ced-eac1-4985-aa33-c6844c9790af", "author_agent": "claude_code:webhooks",
     "approved_by": "webhooks maintainer", "approved_at": "2026-12-02T20:23:21Z", "created_at": "2026-12-02T20:10:47Z",
     "artifact_id": "53e9de2d-ac95-4e76-942a-47531abd4128",
     "artifact_sha256": "2cb38b3bf7edeb2a9d7b4f90fadf6e306774b971526273bbf4d963287917d9df",
     "trace_conversation_id": "7e27ce07b45040d1a525ce795f5fef54", "kb_document_id": "be3c0f0a-5007-4d09-9200-96c59d29b14f",
     "kb_chunks": 1, "version": 2, "status": "corrected"},
]


def seed_real_lessons(store):
    for l in REAL_LESSONS:
        spec = CATALOG[l["lesson_key"]]
        store.upsert_lesson({"memory_hash": None, "kb_document_key": None, "artifact_id": None, "artifact_sha256": None,
                             "approved_by": None, "status": "active", "version": 1, "kb_document_id": None, "kb_chunks": None,
                             "trace_conversation_id": None, **l, "title": spec.title, "team": spec.team, "premise": spec.premise,
                             "provenance": "agent_session", "usage_test": spec.usage.name, "verifier": spec.verifier,
                             "evidence": {"source": "Day-2 Agent A training session on the YugabyteDB lab"}})
    store.c.execute("""UPDATE recalls SET version = 2, memory_hash_before = '101b540d3d925dda93a5ddecc5d19d51',
                           kb_document_id = 'be3c0f0a-5007-4d09-9200-96c59d29b14f', kb_chunks = 1,
                           trace_message_id = 'b9e02339bdecf225279bc13f428232a5', recalled_by = 'webhooks maintainer'
                       WHERE recall_id = 1 AND lesson_key = 'HOOK-58'""")


def _mtime(p: Path) -> str:
    return datetime.fromtimestamp(p.stat().st_mtime, timezone.utc).isoformat()


def _prompt_sha(run_dir: Path) -> str | None:
    p = run_dir / "prompt.txt"
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else None


def import_day2(store, runs_root: Path) -> list[str]:
    done = []
    for d in sorted(x for x in runs_root.iterdir() if x.name.startswith(("meko_", "codexmeko_"))):
        t = lineage.parse_run_dir(d)
        verdict = json.loads((d / "verdict.json").read_text())["verdict"]
        wall = (d / "wall_s.txt").read_text().strip() if (d / "wall_s.txt").exists() else None
        dec = decision_from_transcript(
            t, decision_id=d.name, runner_session_id=d.name, ticket=DAY2_TICKETS[d.name.split("_")[1]], decided_at=None,
            verdict="approve" if verdict.get("pass") else "reject", source="day2_benchmark", budget="day2",
            wall_s=float(wall) if wall else None, prompt_sha256=_prompt_sha(d), candidate_sql=(d / "candidate.sql").read_text())
        store.insert_decision(dec, lineage.lineage_rows(t))
        done.append(d.name)
    return done


def import_day3(store, runs_root: Path, yb_dsn: str) -> list[dict]:
    out = []
    for d in sorted(runs_root.iterdir()):
        if not d.is_dir():
            continue
        t = lineage.parse_run_dir(d)
        sql = lineage.extract_sql(t.final_answer)
        verdict, check = approval_check("relay_single", sql, yb_dsn, None)
        f = d / ("transcript.jsonl" if (d / "transcript.jsonl").exists() else "out.jsonl")
        wall = (d / "wall_s.txt").read_text().strip() if (d / "wall_s.txt").exists() else None
        did = f"d3_{d.name}"
        dec = decision_from_transcript(t, decision_id=did, runner_session_id=did, ticket="MAIL-77", decided_at=_mtime(f),
                                       verdict=verdict, source=f"day3_propagation: {DAY3_BRIEFS[d.name.rsplit('_', 1)[0]]}",
                                       budget="day3", wall_s=float(wall) if wall else None, prompt_sha256=_prompt_sha(d))
        store.insert_decision(dec, lineage.lineage_rows(t))
        out.append({"decision_id": did, "verdict": verdict, "check": check, "searches": len(t.searches),
                    "errors": t.errored_tool_calls})
    return out
