import os

import psycopg
import pytest
from psycopg.rows import dict_row

from recall_notice.store import Store

DSN = os.environ.get("RECALL_NOTICE_TEST_PG")
pytestmark = pytest.mark.skipif(not DSN, reason="set RECALL_NOTICE_TEST_PG to a disposable Postgres DSN")


@pytest.fixture
def st():
    conn = psycopg.connect(DSN, autocommit=True, row_factory=dict_row)
    conn.execute("DROP SCHEMA IF EXISTS recall CASCADE")
    s = Store.__new__(Store)
    s.c = conn
    s.migrate()
    yield s
    conn.execute("DROP SCHEMA IF EXISTS recall CASCADE")
    conn.close()


def _decision(verdict):
    return {"decision_id": "d1", "ticket": "MAIL-77", "tool": "codex", "agent_id": "codex:mail", "meko_conversation_id": None,
            "decided_at": "2026-12-07T12:19:59Z", "candidate_sql": "SELECT 1", "verdict": verdict, "pr_url": None,
            "memory_hash_seen": {}, "runner_session_id": "s1", "source": "test", "model": None, "answer_excerpt": None,
            "retrieved_ids_reported": [], "search_count": 0, "budget": "test", "wall_s": None, "prompt_sha256": None}


def test_a_rerun_after_reimport_records_the_current_original_verdict(st):
    st.upsert_lesson({"lesson_key": "HOOK-58", "meko_memory_id": "ee971ced-eac1-4985-aa33-c6844c9790af",
                      "author_agent": "claude_code:webhooks", "premise": "p", "status": "active",
                      "created_at": "2026-12-02T00:00:00Z", "version": 1, "provenance": "agent_session", "evidence": {}})
    st.insert_decision(_decision("reject"), [])
    rid = st.insert_recall({"lesson_key": "HOOK-58", "reason": "r", "premise_change": "p", "corrected_memory_hash": "h",
                            "replacement_kb_document_key": None, "version": 3, "memory_hash_before": "g", "kb_document_id": None,
                            "kb_chunks": 1, "superseded_kb_document_id": None, "trace_message_id": None, "recalled_by": "m"})
    st.record_rerun(rid, "d1", False, {}, "reject", "reject", None, False, "HOOK-58")
    st.insert_decision(_decision("approve"), [])
    st.record_rerun(rid, "d1", False, {}, "approve", "approve", None, False, "HOOK-58")
    row = st.rows("SELECT old_verdict, new_verdict FROM reruns WHERE decision_id = 'd1'")[0]
    assert (row["old_verdict"], row["new_verdict"]) == ("approve", "approve")
