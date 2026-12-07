import json

import pytest

from recall_notice.meko import KbNotIndexed, MekoError, SearchBudgetExceeded, soften, upload_kb_document
from fakes import Ledger, client, tool_err, tool_ok

DOC = "# Lesson X\n\nBody with FOR UPDATE.\n"


def test_search_budget_refuses_before_calling_meko():
    c, t = client(lambda b: (200, tool_ok({})), Ledger(used=50), cap=50)
    with pytest.raises(SearchBudgetExceeded):
        c.call("context_search", {"query": "q"})
    assert t.bodies == []


def test_search_and_replay_are_metered_but_writes_are_not():
    led = Ledger(used=48)
    c, _ = client(lambda b: (200, tool_ok({"ok": 1})), led, cap=50)
    c.call("context_search", {"query": "q"})
    c.call("memory_update", {"memory_id": "m", "text": "t"})
    c.call("selflearning_verify", {"log_id": "l"})
    assert led.used == 50
    with pytest.raises(SearchBudgetExceeded):
        c.call("selflearning_verify", {"log_id": "l"})


def test_no_ledger_means_no_search():
    c, _ = client(lambda b: (200, tool_ok({})))
    c.ledger = None
    with pytest.raises(SearchBudgetExceeded):
        c.call("context_search", {"query": "q"})


def test_waf_block_retries_same_body_then_softened():
    seen = []

    def h(body):
        seen.append(body["params"]["arguments"]["text"])
        return (403, "<html>blocked</html>") if len(seen) < 3 else (200, tool_ok({"message": "ok"}))
    c, _ = client(h)
    c.write("memory_update", {"memory_id": "m", "text": "use FOR UPDATE here"})
    assert seen[0] == seen[1] == "use FOR UPDATE here" and seen[2] == "use for-update here"


def test_tool_error_is_not_retried():
    calls = []
    c, _ = client(lambda b: (calls.append(1), (200, tool_err("bad id")))[1])
    with pytest.raises(MekoError):
        c.write("memory_update", {"memory_id": "m", "text": "x"})
    assert len(calls) == 1


def test_key_never_leaks_into_results():
    c, _ = client(lambda b: (200, tool_ok("echo sk-test-key-0000")))
    assert "sk-test-key-0000" not in c.call("memory_get_by_id", {"memory_id": "m"}).text


def kb_handler(chunks, state="completed"):
    def h(body):
        name = body["params"]["name"]
        if name == "knowledgebase_upload_document":
            return 200, tool_ok({"key": "k/doc.md", "url": "https://s3.example/upload", "fields": {"policy": "p"},
                                 "already_uploaded": False})
        return 200, tool_ok({"state": state, "chunks_processed": chunks})
    return h


def test_kb_upload_refuses_success_at_zero_chunks(tmp_path):
    c, _ = client(kb_handler(0))
    with pytest.raises(KbNotIndexed):
        upload_kb_document(c, "doc.md", DOC, tmp_path, "agent", s3_post=lambda *a: 204, poll_s=0)
    assert (tmp_path / "doc.md").read_text() == DOC


def test_kb_upload_requires_heading_before_any_network(tmp_path):
    c, t = client(kb_handler(1))
    with pytest.raises(ValueError):
        upload_kb_document(c, "doc.md", "No heading\n", tmp_path, "agent", s3_post=lambda *a: 204)
    assert t.bodies == [] and not (tmp_path / "doc.md").exists()


def test_kb_upload_succeeds_with_chunks(tmp_path):
    posted = []
    c, _ = client(kb_handler(2))
    up = upload_kb_document(c, "doc.md", DOC, tmp_path, "agent", s3_post=lambda url, f, n, raw: posted.append(raw) or 204, poll_s=0)
    assert up.chunks_processed == 2 and up.document_key == "k/doc.md" and posted == [DOC.encode()]


def test_failed_s3_post_is_an_error(tmp_path):
    c, _ = client(kb_handler(1))
    with pytest.raises(MekoError):
        upload_kb_document(c, "doc.md", DOC, tmp_path, "agent", s3_post=lambda *a: 403, poll_s=0)


def test_soften_only_touches_text_fields():
    out = soften({"memory_id": "FOR UPDATE", "text": "FOR UPDATE SKIP LOCKED"})
    assert out["memory_id"] == "FOR UPDATE" and out["text"] == "for-update skip-locked"
    assert json.dumps(out)
