import json

import pytest

from recall_notice.meko import KbNotIndexed
from recall_notice.recall import RecallInvariantError, RecallRequest, issue
from fakes import client, tool_ok

MEM = "ee971ced-eac1-4985-aa33-c6844c9790af"


class FakeStore:
    def __init__(self):
        self.recalls = []
        self.lesson_updates = []

    def lesson(self, key):
        return {"lesson_key": key, "meko_memory_id": MEM, "author_agent": "claude_code:webhooks",
                "trace_conversation_id": "trace-1", "kb_document_id": "old-doc"}

    def insert_recall(self, r):
        self.recalls.append(r)
        return len(self.recalls)

    def set_lesson_after_recall(self, *a):
        self.lesson_updates.append(a)


def req(**kw):
    base = dict(lesson_key="HOOK-58", version=3, reason="r", premise_change="p", memory_text="new text", kb_name="v3.md",
                kb_text="# Lesson v3\n\nbody\n", recalled_by="maintainer", reasoning="why", plan=["a", "b"])
    base.update(kw)
    return RecallRequest(**base)


def meko_handler(hashes, chunks=1, order=None):
    state = {"get": 0}

    def h(body):
        name = body["params"]["name"]
        if order is not None:
            order.append(name)
        if name == "memory_get_by_id":
            hsh = hashes[min(state["get"], len(hashes) - 1)]
            state["get"] += 1
            return 200, tool_ok({"id": MEM, "hash": hsh, "updated_at": "2026-12-07T13:00:05Z"})
        if name == "conversation_add_message":
            return 200, tool_ok({"status": "accepted", "message_id": "msg-9"})
        if name == "knowledgebase_upload_document":
            return 200, tool_ok({"key": "k/v3.md", "url": "u", "fields": {}, "already_uploaded": True})
        if name == "knowledgebase_document_status":
            return 200, tool_ok({"state": "completed", "chunks_processed": chunks})
        if name == "knowledgebase_search":
            return 200, tool_ok({"results": [{"chunk_text": "Section: Lesson v3 body", "document_id": "new-doc"}]})
        if name == "knowledgebase_delete_document":
            return 200, tool_ok({"chunks_deleted": 1, "s3_deleted": True})
        return 200, tool_ok({"message": "ok"})
    return h


def test_successful_recall_runs_four_steps_in_order(tmp_path):
    order = []
    c, _ = client(meko_handler(["h-old", "h-new"], order=order))
    st = FakeStore()
    out = issue(c, st, req(), tmp_path)
    assert out["hash_before"] == "h-old" and out["hash_after"] == "h-new" and out["memory_id"] == MEM
    assert out["kb_document_id"] == "new-doc" and out["superseded_kb_document_id"] == "old-doc"
    main = [n for n in order if n in ("memory_update", "conversation_add_message", "knowledgebase_upload_document",
                                      "knowledgebase_delete_document")]
    assert main == ["memory_update", "conversation_add_message", "knowledgebase_upload_document", "knowledgebase_delete_document"]
    assert st.recalls[0]["corrected_memory_hash"] == "h-new" and st.recalls[0]["kb_chunks"] == 1
    assert [s["step"] for s in out["steps"]][-1] == "amp_recall"


def test_unchanged_hash_aborts_before_kb_and_ledger(tmp_path):
    order = []
    c, _ = client(meko_handler(["same", "same"], order=order))
    st = FakeStore()
    with pytest.raises(RecallInvariantError):
        issue(c, st, req(), tmp_path)
    assert "knowledgebase_upload_document" not in order and st.recalls == []


def test_zero_chunks_is_never_recorded_as_a_recall(tmp_path):
    order = []
    c, _ = client(meko_handler(["h-old", "h-new"], chunks=0, order=order))
    st = FakeStore()
    with pytest.raises(KbNotIndexed):
        issue(c, st, req(), tmp_path)
    assert st.recalls == [] and "knowledgebase_delete_document" not in order


def test_kb_text_without_heading_is_refused_before_any_write(tmp_path):
    order = []
    c, _ = client(meko_handler(["h-old", "h-new"], order=order))
    with pytest.raises(ValueError):
        issue(c, FakeStore(), req(kb_text="no heading"), tmp_path)
    assert order == []


def test_trace_message_carries_recall_metadata(tmp_path):
    bodies = []
    h = meko_handler(["h-old", "h-new"])
    c, _ = client(lambda b: (bodies.append(b), h(b))[1])
    issue(c, FakeStore(), req(), tmp_path)
    msg = next(b["params"]["arguments"] for b in bodies if b["params"]["name"] == "conversation_add_message")
    assert msg["conversation_id"] == "trace-1" and json.loads(msg["metadata"])["memory_hash"] == "h-new"
