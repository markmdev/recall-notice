import json

from recall_notice import lineage

HOOK = "ee971ced-eac1-4985-aa33-c6844c9790af"
PAYLOAD = {
    "match_quality": "mid",
    "results": {
        "knowledge_base": [{"id": "chunk-1", "document_id": "doc-1", "chunk_text": "# Approved lesson JOBS-142: cursor pagination",
                            "rerank_score": 0.7}],
        "memory": [
            {"id": "aux-1", "hash": "h-aux", "memory": "Ticket fact mentioning HOOK-58 only by name", "metadata": {}, "score": 0.6,
             "created_at": "2026-12-02T20:10:00Z"},
            {"id": HOOK, "hash": "h-new", "memory": "Team rule ...", "metadata": {"lesson": "HOOK-58"}, "score": 0.58,
             "agent_id": "claude_code:webhooks"},
        ],
        "conversation": {"hits": [{"message_id": "m-1", "conversation_id": "c-1", "content": "Recall HOOK-58 v3"}], "thread": []},
    },
}
ANSWER = ("Take the lease first: `SELECT pg_try_advisory_xact_lock(7707, $1);` then:\n```sql\nSELECT msg_id FROM email_outbox "
          "WHERE tenant_id = $1 FOR UPDATE;\n```\nretrieved_ids: EE971CED-EAC1-4985-AA33-C6844C9790AF, doc-x")


def claude_lines():
    return [json.dumps(x) for x in [
        {"type": "system", "subtype": "init", "session_id": "s-1", "model": "claude-opus-5-5"},
        {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": "mcp__meko__context_search",
                                                       "input": {"query": "claim", "agent_id": "claude_code:messaging",
                                                                 "conversation_id": "conv-a"}}]}},
        {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1",
                                                  "content": [{"type": "text", "text": json.dumps({"result": json.dumps(PAYLOAD)})}]}]}},
        {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t2", "name": "mcp__meko__context_search",
                                                       "input": {"query": "second"}}]}},
        {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t2", "is_error": True,
                                                  "content": "conversation_id_required"}]}},
        {"type": "result", "result": ANSWER, "total_cost_usd": 0.31},
    ]]


def codex_lines():
    return [json.dumps(x) for x in [
        {"type": "thread.started", "thread_id": "th-1"},
        {"type": "item.completed", "item": {"type": "mcp_tool_call", "tool": "conversation_create", "arguments": {},
                                            "error": {"message": "interactive approval is unavailable"}}},
        {"type": "item.completed", "item": {"type": "mcp_tool_call", "tool": "context_search",
                                            "arguments": {"query": "claim", "agent_id": "codex:messaging",
                                                          "conversation_id": "borrowed"},
                                            "result": {"content": [{"type": "text", "text": json.dumps(PAYLOAD)}]}}},
        {"type": "item.completed", "item": {"type": "agent_message", "text": "draft"}},
        {"type": "item.completed", "item": {"type": "agent_message", "text": ANSWER}},
    ]]


def test_claude_stream_json_lineage():
    t = lineage.parse_claude_stream(claude_lines())
    assert t.tool == "claude_code" and t.session_id == "s-1" and len(t.searches) == 1
    assert t.errored_tool_calls == ["conversation_id_required"]
    items = {i["item_id"]: i for i in t.searches[0].items}
    assert items[HOOK]["lesson"] == "HOOK-58" and items[HOOK]["lesson_from"] == "metadata" and items[HOOK]["memory_hash"] == "h-new"
    assert items["aux-1"]["lesson_from"] == "text"
    assert items["chunk-1"]["lesson"] == "JOBS-142" and items["chunk-1"]["document_id"] == "doc-1"
    assert items["m-1"]["kind"] == "conversation_hits"


def test_codex_json_lineage_and_errors():
    t = lineage.parse_codex_json(codex_lines())
    assert t.tool == "codex" and len(t.searches) == 1 and t.final_answer == ANSWER
    assert t.errored_tool_calls and "conversation_create" in t.errored_tool_calls[0]
    assert t.searches[0].conversation_id == "borrowed"


def test_memory_hash_seen_uses_metadata_lesson_at_best_rank():
    seen = lineage.memory_hash_seen(lineage.parse_codex_json(codex_lines()))
    assert seen == {"HOOK-58": {"memory_id": HOOK, "hash": "h-new", "rank": 1, "search_seq": 0}}


def test_extract_sql_includes_inline_lease_and_reported_ids():
    sql = lineage.extract_sql(ANSWER)
    assert sql.index("pg_try_advisory_xact_lock") < sql.index("FOR UPDATE")
    assert lineage.reported_ids(ANSWER) == [HOOK]
    assert lineage.extract_sql("no sql here") is None


def test_lineage_rows_carry_query_and_quality():
    rows = lineage.lineage_rows(lineage.parse_claude_stream(claude_lines()))
    assert {r["query"] for r in rows} == {"claim"} and all(r["match_quality"] == "mid" for r in rows)
