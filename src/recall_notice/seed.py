import base64
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

from .lessons import CATALOG
from .meko import MekoClient, MekoError, upload_kb_document
from .recall import find_kb_document_id

SEEDED = {
    "PAGE-9": ("lesson-PAGE-9-audit-export-cursor.md", "audit maintainer", "row-value cursor on single-node AMP"),
    "FEED-33": ("lesson-FEED-33-offset-pages.md", "feeds maintainer", "OFFSET 50000 vs keyset at the same depth"),
    "CNT-5": ("lesson-CNT-5-hot-counter.md", "billing maintainer", "4 writers x 150 increments"),
    "SPLIT-8": ("lesson-SPLIT-8-presplit.md", "platform maintainer", "CREATE TABLE with and without SPLIT INTO 8 TABLETS"),
}


def evidence_verification(store, key: str) -> dict:
    scenario = f"{key} lesson evidence: {SEEDED[key][2]}"
    rows = store.rows("SELECT * FROM verifications WHERE decision_id IS NULL AND scenario = %s "
                      "ORDER BY verification_id DESC LIMIT 1", (scenario,))
    if not rows:
        raise LookupError(f"no '{scenario}' measurement in the ledger: run `recall-notice evidence` for {key} first")
    return rows[0]


def _ok(r, what: str):
    if r.is_error or r.status != 200:
        raise MekoError(f"{what}: HTTP {r.status} {r.text[:200]}")
    return r.json()


def seed_lesson(meko: MekoClient, store, key: str, lessons_dir: Path, backup_dir: Path) -> dict:
    existing = store.lesson(key)
    if existing is not None:
        return {"lesson_key": key, "skipped": "already seeded", "meko_memory_id": str(existing["meko_memory_id"])}
    spec = CATALOG[key]
    fname, approver, _ = SEEDED[key]
    text = (lessons_dir / fname).read_text()
    body = text.split("\n", 2)[2].strip()
    agent = f"claude_code:{spec.team}"
    ver = evidence_verification(store, key)
    verification_id = ver["verification_id"]

    conv = _ok(meko.call("conversation_create", {"agent_id": agent, "title": f"{key}: {spec.title}"}, with_conversation=False),
               "conversation_create")["id"]
    evidence = json.dumps({"lesson": key, "verification_id": verification_id, "scenario": ver["scenario"],
                           "engine": ver["engine"], "engine_version": ver["engine_version"], "params": ver["params"],
                           "metrics": ver["metrics"], "outcome": ver["outcome"], "ran_at": str(ver["ran_at"])},
                          indent=1, default=str).encode()
    art_name = f"{key}-evidence.json"
    art = _ok(meko.call("artifact_put", {"filename": art_name, "content_base64": base64.b64encode(evidence).decode(),
                                         "content_type": "application/json", "agent_id": agent, "conversation_id": conv}),
              "artifact_put")
    sha = art.get("content_hash") or art.get("sha256") or hashlib.sha256(evidence).hexdigest()
    meta = {"lesson": key, "team": spec.team, "source_artifact": art_name, "source_artifact_sha256": sha,
            "source_artifact_id": art.get("id") or art.get("artifact_id"), "amp_verification_id": verification_id,
            "provenance": "seeded_measurement"}
    mem = meko.write("memory_add", {"text": body, "agent_id": agent, "metadata": json.dumps(meta), "conversation_id": conv}).json()
    memory_id = mem["results"][0]["id"]
    got = _ok(meko.call("memory_get_by_id", {"memory_id": memory_id}), "memory_get_by_id")
    msg = meko.write("conversation_add_message", {
        "conversation_id": conv, "agent_id": agent, "input": f"Record lesson {key}: {spec.title}", "output": body,
        "reasoning": f"Measured on the lab (AMP verification {verification_id}) before writing the rule.",
        "plan": ["Run the measurement on the lab", "Store the evidence as an artifact", "Save the rule as a memory and a knowledge-base page"],
        "metadata": json.dumps({"lesson": key, "memory_id": memory_id})}).json()
    kb = upload_kb_document(meko, fname, text, backup_dir, agent)
    doc_id = find_kb_document_id(meko, text.split("\n", 1)[0].lstrip("# ").strip())
    now = datetime.now(timezone.utc).isoformat()
    store.upsert_lesson({
        "lesson_key": key, "meko_memory_id": memory_id, "memory_hash": got.get("hash"), "kb_document_key": kb.document_key,
        "artifact_id": meta["source_artifact_id"], "artifact_sha256": sha, "author_agent": agent, "approved_by": approver,
        "approved_at": now, "premise": spec.premise, "status": "active", "created_at": now, "title": spec.title,
        "team": spec.team, "version": 1, "provenance": "seeded_measurement", "kb_document_id": doc_id,
        "kb_chunks": kb.chunks_processed, "trace_conversation_id": conv, "usage_test": spec.usage.name,
        "verifier": spec.verifier, "evidence": {"amp_verification_id": verification_id, "trace_message_id": msg.get("message_id")}})
    return {"lesson_key": key, "meko_memory_id": memory_id, "hash": got.get("hash"), "artifact_sha256": sha,
            "trace_conversation_id": conv, "trace_message_id": msg.get("message_id"), "kb_document_key": kb.document_key,
            "kb_chunks": kb.chunks_processed, "kb_document_id": doc_id}
