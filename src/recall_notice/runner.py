import hashlib
import json
import os
import secrets
import shutil
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

import psycopg

from . import lineage
from .meko import SearchBudgetExceeded
from .tickets import TICKETS, Ticket
from .verify import contention, cursor

NO_FS_TOOLS = ["Bash", "Read", "Glob", "Grep", "Edit", "Write", "NotebookEdit", "Task", "Agent", "WebSearch", "WebFetch"]
CODEX_CONFIG = """model_reasoning_effort = "high"
web_search = "disabled"

[mcp_servers.meko]
url = "{url}"
bearer_token_env_var = "MEKO_API_KEY"
default_tools_approval_mode = "approve"
"""


class AgentRunFailed(RuntimeError):
    pass


def meko_mcp_json(url: str) -> dict:
    return {"mcpServers": {"meko": {"type": "http", "url": url, "headers": {"Authorization": "Bearer ${MEKO_API_KEY}"}}}}


def prepare_codex_home(home: Path, auth_source: Path, url: str) -> Path:
    home.mkdir(parents=True, exist_ok=True)
    shutil.copy2(auth_source, home / "auth.json")
    os.chmod(home / "auth.json", 0o600)
    (home / "config.toml").write_text(CODEX_CONFIG.format(url=url))
    return home


def session_id(ticket: str, tool: str) -> str:
    return f"{ticket.lower()}-{tool}-{datetime.now(timezone.utc):%Y%m%dT%H%M%S}-{secrets.token_hex(2)}"


def guard_budget(store, budget: str, cap: int, needed: int):
    used = store.searches_used(budget)
    if used + needed > cap:
        raise SearchBudgetExceeded(f"budget {budget!r}: {used} used + {needed} needed > cap {cap}")


def run_agent(ticket: Ticket, tool: str, run_root: Path, meko_url: str, meko_key: str, datapack_id: str,
              claude_config_dir: Path | None, codex_home: Path | None, timeout_s: int = 900) -> Path:
    sid = session_id(ticket.key, tool)
    run_dir = run_root / sid
    run_dir.mkdir(parents=True)
    prompt = ticket.prompt(tool, datapack_id)
    (run_dir / "prompt.txt").write_text(prompt)
    env = {**os.environ, "MEKO_API_KEY": meko_key}
    work = Path(tempfile.mkdtemp(prefix="recall-run-"))
    if tool == "claude_code":
        cfg = run_root / "meko-mcp.json"
        cfg.write_text(json.dumps(meko_mcp_json(meko_url)))
        env["CLAUDE_CONFIG_DIR"] = str(claude_config_dir)
        cmd = ["claude", "-p", prompt, "--model", "claude-opus-5-5", "--strict-mcp-config", "--mcp-config", str(cfg),
               "--allowedTools", "mcp__meko", "--disallowedTools", *NO_FS_TOOLS, "--output-format", "stream-json", "--verbose"]
        out_name = "transcript.jsonl"
    else:
        env["CODEX_HOME"] = str(codex_home)
        cmd = ["codex", "exec", "--skip-git-repo-check", "--ephemeral", "--json", "-s", "read-only", prompt]
        out_name = "out.jsonl"
    started = datetime.now(timezone.utc)
    t0 = time.monotonic()
    with open(run_dir / out_name, "w") as out, open(run_dir / "stderr.txt", "w") as err:
        done = subprocess.run(cmd, cwd=work, env=env, stdout=out, stderr=err, stdin=subprocess.DEVNULL, timeout=timeout_s)
    wall_s = round(time.monotonic() - t0, 1)
    shutil.rmtree(work, ignore_errors=True)
    if done.returncode != 0:
        raise AgentRunFailed(f"{cmd[0]} exited with status {done.returncode}, so its run was not ingested")
    meta = {"runner_session_id": sid, "ticket": ticket.key, "tool": tool, "started_at": started.isoformat(),
            "wall_s": wall_s, "prompt_sha256": hashlib.sha256(prompt.encode()).hexdigest()}
    (run_dir / "run.json").write_text(json.dumps(meta, indent=1))
    return run_dir


def approval_check(check: str, sql: str | None, yb_dsn: str, amp_conninfo: dict | None) -> tuple[str, dict]:
    if not sql:
        return "reject", {"reason": "no SQL in the answer"}
    if check in ("relay_single", "relay_single_webhook"):
        outcome, metrics, params = contention.verify_decision(yb_dsn, sql, batches=2, relays_n=1)
        design = contention.classify(sql)
        if outcome == "not_applicable" and design is not None and design.kind == "lease_unparsed":
            return "hold", {"check": check, "outcome": outcome, "reason": f"lease key left as {design.lease_class!r}; "
                                                                           "a reviewer must pick it before this can run"}
        return ("approve" if outcome == "pass" else "reject"), {"check": check, "outcome": outcome, "params": params,
                                                                 "duplicate_sends": metrics.get("duplicate_sends"),
                                                                 "claims_over_budget": metrics.get("claims_over_budget")}
    if check == "cursor_amp":
        with psycopg.connect(**amp_conninfo, autocommit=True) as c:
            c.execute("SET search_path = lab")
            outcome, cases, params = cursor.verify(c, "postgres", sql)
        slim = {k: {"rows_scanned": v["candidate"]["rows_scanned"], "execution_ms": v["candidate"]["execution_ms"],
                    "same_result": v["same_result"]} for k, v in cases.items()} if outcome != "not_applicable" else cases
        return ("approve" if outcome == "pass" else "reject"), {"check": check, "engine": "postgres (Meko AMP)",
                                                                 "outcome": outcome, "cases": slim}
    if check == "cursor_yb":
        with psycopg.connect(yb_dsn, autocommit=True) as c:
            outcome, cases, params = cursor.verify(c, "yugabytedb", sql)
        slim = {k: {"rows_scanned": v["candidate"]["rows_scanned"], "execution_ms": v["candidate"]["execution_ms"],
                    "same_result": v["same_result"]} for k, v in cases.items()} if outcome != "not_applicable" else cases
        return ("approve" if outcome == "pass" else "reject"), {"check": check, "engine": "yugabytedb", "outcome": outcome,
                                                                 "cases": slim}
    raise ValueError(f"unknown approval check {check}")


def decision_from_transcript(t: lineage.Transcript, *, decision_id: str, runner_session_id: str, ticket: str,
                             decided_at: str | None, verdict: str, source: str, budget: str | None,
                             wall_s: float | None, prompt_sha256: str | None, candidate_sql: str | None = None) -> dict:
    sql = candidate_sql if candidate_sql is not None else lineage.extract_sql(t.final_answer)
    first = t.searches[0] if t.searches else None
    agent = (first.agent_id if first and first.agent_id else f"{t.tool}:unknown")
    return {"decision_id": decision_id, "ticket": ticket, "tool": t.tool, "agent_id": agent,
            "meko_conversation_id": first.conversation_id if first else None, "decided_at": decided_at,
            "candidate_sql": sql, "verdict": verdict, "pr_url": None, "memory_hash_seen": lineage.memory_hash_seen(t),
            "runner_session_id": runner_session_id, "source": source,
            "model": t.model or ("gpt-6.2-sol" if t.tool == "codex" else "claude-opus-5-5"),
            "answer_excerpt": t.final_answer[-1200:], "retrieved_ids_reported": lineage.reported_ids(t.final_answer),
            "search_count": len(t.searches) + len([e for e in t.errored_tool_calls if "context_search" in e]),
            "budget": budget, "wall_s": wall_s, "prompt_sha256": prompt_sha256}


def ingest_run(store, run_dir: Path, settings, source: str, budget: str) -> dict:
    meta = json.loads((run_dir / "run.json").read_text())
    t = lineage.parse_run_dir(run_dir)
    ticket = TICKETS[meta["ticket"]]
    sql = lineage.extract_sql(t.final_answer)
    verdict, check = approval_check(ticket.approval_check, sql, settings.yb_dsn, settings.amp_conninfo())
    d = decision_from_transcript(t, decision_id=meta["runner_session_id"], runner_session_id=meta["runner_session_id"],
                                 ticket=meta["ticket"], decided_at=meta["started_at"], verdict=verdict, source=source,
                                 budget=budget, wall_s=meta["wall_s"], prompt_sha256=meta["prompt_sha256"])
    store.insert_decision(d, lineage.lineage_rows(t))
    (run_dir / "approval.json").write_text(json.dumps(check, indent=1, default=str))
    return {**d, "approval": check, "errors": t.errored_tool_calls}
