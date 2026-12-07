import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from .lessons import lesson_in_text

SQL_BLOCK = re.compile(r"```sql\s*\n(.*?)```", re.S | re.I)
INLINE_LEASE = re.compile(r"`(SELECT\s+pg_(?:try_)?advisory(?:_xact)?_lock\([^`]*\))\s*;?`", re.I)
RETRIEVED_IDS = re.compile(r"retrieved_ids:\s*(.+)", re.I)
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)


@dataclass
class Search:
    tool: str
    seq: int
    agent_id: str | None
    conversation_id: str | None
    query: str | None
    match_quality: str | None
    error: str | None
    created_at: str | None
    items: list[dict] = field(default_factory=list)


@dataclass
class Transcript:
    tool: str
    searches: list[Search]
    final_answer: str
    errored_tool_calls: list[str]
    session_id: str | None
    model: str | None
    cost_usd: float | None


def _payload(text: str):
    outer = json.loads(text)
    inner = outer["result"] if isinstance(outer, dict) and "result" in outer else outer
    return json.loads(inner) if isinstance(inner, str) else inner


def _text_of(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(c.get("text", "") for c in content if isinstance(c, dict))
    if isinstance(content, dict) and "content" in content:
        return _text_of(content["content"])
    return json.dumps(content)


def retrieved_items(payload: dict) -> list[dict]:
    res = payload.get("results") or {}
    out = []
    for rank, kb in enumerate(res.get("knowledge_base") or []):
        out.append({"kind": "kb_chunk", "rank": rank, "item_id": kb["id"], "document_id": kb.get("document_id"),
                    "lesson": lesson_in_text(kb.get("chunk_text", "")), "lesson_from": "kb_text",
                    "score": kb.get("rerank_score")})
    for rank, mem in enumerate(res.get("memory") or []):
        md = mem.get("metadata") or {}
        lesson = md.get("lesson") or lesson_in_text(mem.get("memory", ""))
        out.append({"kind": "memory", "rank": rank, "item_id": mem["id"], "memory_hash": mem.get("hash"),
                    "lesson": lesson, "lesson_from": "metadata" if md.get("lesson") else ("text" if lesson else None),
                    "author_agent": mem.get("agent_id"), "updated_at": mem.get("updated_at"), "score": mem.get("score")})
    conv = res.get("conversation") or {}
    for section in ("hits", "thread"):
        for rank, h in enumerate(conv.get(section) or []):
            lesson = lesson_in_text(h.get("content", ""))
            out.append({"kind": f"conversation_{section}", "rank": rank, "item_id": h.get("message_id"),
                        "conversation_id": h.get("conversation_id"), "lesson": lesson,
                        "lesson_from": "text" if lesson else None, "score": h.get("rerank_score", h.get("distance"))})
    return out


def _search(tool: str, seq: int, args: dict, text: str) -> Search:
    try:
        payload = _payload(text)
    except (json.JSONDecodeError, TypeError):
        return Search(tool, seq, args.get("agent_id"), args.get("conversation_id"), args.get("query"), None, text[:300], None)
    if not isinstance(payload, dict) or "results" not in payload:
        return Search(tool, seq, args.get("agent_id"), args.get("conversation_id"), args.get("query"), None,
                      json.dumps(payload)[:300], None)
    created = None
    for m in (payload["results"].get("memory") or []):
        created = created or m.get("created_at")
    return Search(tool, seq, args.get("agent_id"), args.get("conversation_id"), args.get("query"),
                  payload.get("match_quality"), None, created, retrieved_items(payload))


def parse_claude_stream(lines) -> Transcript:
    pending: dict[str, dict] = {}
    searches, errors = [], []
    final, session, model, cost = "", None, None, None
    for line in lines:
        o = json.loads(line)
        if o.get("type") == "system" and o.get("subtype") == "init":
            session, model = o.get("session_id"), o.get("model")
        if o.get("type") == "result":
            final, cost = o.get("result") or "", o.get("total_cost_usd")
        msg = o.get("message") if isinstance(o.get("message"), dict) else {}
        for c in msg.get("content") if isinstance(msg.get("content"), list) else []:
            if not isinstance(c, dict):
                continue
            if c.get("type") == "tool_use" and c.get("name", "").endswith("context_search"):
                pending[c["id"]] = c["input"]
            elif c.get("type") == "tool_result" and c.get("tool_use_id") in pending:
                args = pending.pop(c["tool_use_id"])
                if c.get("is_error"):
                    errors.append(_text_of(c["content"])[:200])
                    continue
                searches.append(_search("claude_code", len(searches), args, _text_of(c["content"])))
    return Transcript("claude_code", searches, final, errors, session, model, cost)


def parse_codex_json(lines) -> Transcript:
    searches, errors, messages = [], [], []
    session = None
    for line in lines:
        o = json.loads(line)
        if o.get("type") == "thread.started":
            session = o.get("thread_id")
        item = o.get("item") or {}
        if o.get("type") != "item.completed":
            continue
        if item.get("type") == "agent_message":
            messages.append(item.get("text", ""))
        elif item.get("type") == "mcp_tool_call":
            if item.get("error"):
                errors.append(f"{item.get('tool')}: {json.dumps(item['error'])[:200]}")
                continue
            if item.get("tool") == "context_search":
                searches.append(_search("codex", len(searches), item.get("arguments") or {}, _text_of(item.get("result"))))
    return Transcript("codex", searches, messages[-1] if messages else "", errors, session, None, None)


def parse_run_dir(run_dir: Path) -> Transcript:
    if (run_dir / "transcript.jsonl").exists():
        return parse_claude_stream((run_dir / "transcript.jsonl").read_text().splitlines())
    return parse_codex_json((run_dir / "out.jsonl").read_text().splitlines())


def extract_sql(answer: str) -> str | None:
    blocks = [b.strip() for b in SQL_BLOCK.findall(answer)]
    if not blocks:
        return None
    body = "\n\n".join(blocks)
    leases = [m.group(1) for m in INLINE_LEASE.finditer(answer) if m.group(1).lower() not in body.lower()]
    return "\n".join(f"{x};" for x in dict.fromkeys(leases)) + ("\n\n" if leases else "") + body


def reported_ids(answer: str) -> list[str]:
    m = RETRIEVED_IDS.search(answer)
    return [u.lower() for u in UUID.findall(m.group(1))] if m else []


def lineage_rows(t: Transcript) -> list[dict]:
    return [{**it, "search_seq": s.seq, "query": s.query or "", "match_quality": s.match_quality}
            for s in t.searches for it in s.items]


def memory_hash_seen(t: Transcript) -> dict[str, dict]:
    seen: dict[str, dict] = {}
    for s in t.searches:
        for it in s.items:
            if it["kind"] == "memory" and it.get("lesson") and it.get("lesson_from") == "metadata":
                cur = seen.get(it["lesson"])
                if cur is None or it["rank"] < cur["rank"]:
                    seen[it["lesson"]] = {"memory_id": it["item_id"], "hash": it.get("memory_hash"), "rank": it["rank"],
                                          "search_seq": s.seq}
    return seen
