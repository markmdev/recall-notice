import json
import time
from dataclasses import dataclass, field
from pathlib import Path

from .meko import KbNotIndexed, MekoClient, MekoError, require_heading, upload_kb_document


class RecallInvariantError(MekoError):
    pass


@dataclass
class RecallRequest:
    lesson_key: str
    version: int
    reason: str
    premise_change: str
    memory_text: str
    kb_name: str
    kb_text: str
    recalled_by: str
    reasoning: str
    plan: list[str]
    steps: list[dict] = field(default_factory=list)


def _step(req: RecallRequest, name: str, **kw):
    rec = {"step": name, "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), **kw}
    req.steps.append(rec)
    return rec


def _memory(meko: MekoClient, memory_id: str) -> dict:
    r = meko.call("memory_get_by_id", {"memory_id": memory_id})
    if r.is_error:
        raise MekoError(f"memory_get_by_id: {r.text[:200]}")
    return r.json()


def find_kb_document_id(meko: MekoClient, heading: str) -> str | None:
    r = meko.call("knowledgebase_search", {"query": heading, "limit": 5})
    if r.is_error:
        return None
    data = r.json()
    hits = data.get("results") if isinstance(data, dict) else data
    for h in hits or []:
        if heading.lower()[:60] in (h.get("chunk_text") or h.get("text") or "").lower():
            return h.get("document_id")
    return None


def issue(meko: MekoClient, store, req: RecallRequest, backup_dir: Path) -> dict:
    lesson = store.lesson(req.lesson_key)
    if lesson is None:
        raise KeyError(f"unknown lesson {req.lesson_key}")
    require_heading(req.kb_text)
    memory_id = str(lesson["meko_memory_id"])
    writer = lesson["author_agent"]

    before = _memory(meko, memory_id)
    meko.write("memory_update", {"memory_id": memory_id, "text": req.memory_text, "agent_id": writer})
    after = _memory(meko, memory_id)
    if after.get("id") != memory_id:
        raise RecallInvariantError(f"memory id changed: {memory_id} -> {after.get('id')}")
    if after.get("hash") == before.get("hash"):
        raise RecallInvariantError("memory hash unchanged after memory_update")
    _step(req, "memory_update", memory_id=memory_id, hash_before=before.get("hash"), hash_after=after.get("hash"),
          updated_at=after.get("updated_at"))

    trace = lesson.get("trace_conversation_id")
    message_id = None
    if trace:
        r = meko.write("conversation_add_message", {
            "conversation_id": trace, "agent_id": writer,
            "input": f"Recall {req.lesson_key} v{req.version}: {req.reason}",
            "output": req.memory_text, "reasoning": req.reasoning, "plan": req.plan,
            "metadata": json.dumps({"recall_of": req.lesson_key, "version": req.version, "memory_id": memory_id,
                                    "memory_hash": after.get("hash"), "status": "recalled_and_corrected"})})
        message_id = r.json().get("message_id") or r.json().get("id")
        _step(req, "conversation_add_message", conversation_id=trace, message_id=message_id)
    else:
        _step(req, "conversation_add_message", skipped="lesson has no decision trace conversation")

    try:
        kb = upload_kb_document(meko, req.kb_name, req.kb_text, backup_dir, writer)
    except KbNotIndexed as e:
        _step(req, "knowledgebase_upload_document", ok=False, error=str(e))
        raise
    heading = req.kb_text.split("\n", 1)[0].lstrip("# ").strip()
    doc_id = find_kb_document_id(meko, heading)
    _step(req, "knowledgebase_upload_document", ok=True, document_key=kb.document_key, chunks_processed=kb.chunks_processed,
          seconds_to_index=kb.seconds_to_index, document_id=doc_id, backup=kb.backup_path.name)

    superseded = None
    old_doc = lesson.get("kb_document_id")
    if old_doc and str(old_doc) != str(doc_id):
        r = meko.call("knowledgebase_delete_document", {"document_id": str(old_doc)})
        superseded = str(old_doc) if not r.is_error else None
        _step(req, "knowledgebase_delete_document", document_id=str(old_doc), ok=not r.is_error, response=r.text[:200])

    recall_id = store.insert_recall({
        "lesson_key": req.lesson_key, "reason": req.reason, "premise_change": req.premise_change,
        "corrected_memory_hash": after.get("hash"), "replacement_kb_document_key": kb.document_key, "version": req.version,
        "memory_hash_before": before.get("hash"), "kb_document_id": doc_id, "kb_chunks": kb.chunks_processed,
        "superseded_kb_document_id": superseded, "trace_message_id": message_id, "recalled_by": req.recalled_by,
        "steps": req.steps})
    store.set_lesson_after_recall(req.lesson_key, after.get("hash"), req.version, kb.document_key, doc_id, kb.chunks_processed)
    _step(req, "amp_recall", recall_id=recall_id)
    return {"recall_id": recall_id, "memory_id": memory_id, "hash_before": before.get("hash"), "hash_after": after.get("hash"),
            "trace_message_id": message_id, "kb_document_key": kb.document_key, "kb_document_id": doc_id,
            "kb_chunks": kb.chunks_processed, "superseded_kb_document_id": superseded, "steps": req.steps}
