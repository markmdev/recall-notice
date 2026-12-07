import json
from pathlib import Path

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

SCHEMA_SQL = Path(__file__).resolve().parents[2] / "sql" / "schema.sql"


class Store:
    def __init__(self, conn: psycopg.Connection):
        self.c = conn
        self.c.execute("SET search_path = recall")

    @classmethod
    def connect(cls, settings) -> "Store":
        return cls(psycopg.connect(**settings.amp_conninfo(), autocommit=True, row_factory=dict_row))

    def migrate(self, sql_path: Path = SCHEMA_SQL):
        self.c.execute(sql_path.read_text())
        self.c.execute("SET search_path = recall")

    def searches_used(self, budget: str) -> int:
        row = self.c.execute("SELECT searches_used FROM search_budget WHERE budget = %s", (budget,)).fetchone()
        return int(row["searches_used"]) if row else 0

    def record_call(self, tool, status, ms, is_error, counts_search, budget, actor):
        self.c.execute(
            "INSERT INTO meko_calls (tool, http_status, ms, is_error, counts_search, budget, actor) VALUES (%s,%s,%s,%s,%s,%s,%s)",
            (tool, status, ms, is_error, counts_search, budget, actor))

    def upsert_lesson(self, l: dict):
        cols = ["lesson_key", "meko_memory_id", "memory_hash", "kb_document_key", "artifact_id", "artifact_sha256",
                "author_agent", "approved_by", "premise", "status", "created_at", "title", "team", "version",
                "provenance", "kb_document_id", "kb_chunks", "trace_conversation_id", "usage_test", "verifier", "evidence"]
        vals = [Jsonb(l[c]) if c == "evidence" else l.get(c) for c in cols]
        upd = ", ".join(f"{c} = coalesce(EXCLUDED.{c}, lessons.{c})" for c in cols[1:])
        self.c.execute(f"INSERT INTO lessons ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(cols))}) "
                       f"ON CONFLICT (lesson_key) DO UPDATE SET {upd}", vals)
        if l.get("approved_by") and l.get("approved_at"):
            self.c.execute("INSERT INTO approvals VALUES (%s,%s,%s) ON CONFLICT DO NOTHING",
                           (l["lesson_key"], l["approved_by"], l["approved_at"]))

    def lesson(self, key: str) -> dict | None:
        return self.c.execute("SELECT * FROM lessons WHERE lesson_key = %s", (key,)).fetchone()

    def lessons(self) -> list[dict]:
        return self.c.execute("SELECT * FROM lessons ORDER BY created_at, lesson_key").fetchall()

    def decision_exists(self, runner_session_id: str) -> bool:
        return self.c.execute("SELECT 1 FROM decisions WHERE runner_session_id = %s", (runner_session_id,)).fetchone() is not None

    def insert_decision(self, d: dict, lineage_rows: list[dict]):
        with self.c.transaction():
            self.c.execute(
                """INSERT INTO decisions (decision_id, ticket, tool, agent_id, meko_conversation_id, decided_at, candidate_sql,
                       verdict, original_verdict, pr_url, memory_hash_seen, runner_session_id, source, model, answer_excerpt,
                       retrieved_ids_reported, search_count, budget, wall_s, prompt_sha256)
                   VALUES (%(decision_id)s, %(ticket)s, %(tool)s, %(agent_id)s, %(meko_conversation_id)s, %(decided_at)s,
                       %(candidate_sql)s, %(verdict)s, %(verdict)s, %(pr_url)s, %(memory_hash_seen)s, %(runner_session_id)s,
                       %(source)s, %(model)s, %(answer_excerpt)s, %(retrieved_ids_reported)s, %(search_count)s, %(budget)s,
                       %(wall_s)s, %(prompt_sha256)s)
                   ON CONFLICT (decision_id) DO UPDATE SET pr_url = EXCLUDED.pr_url,
                       original_verdict = EXCLUDED.original_verdict, verdict = EXCLUDED.verdict, memory_hash_seen = EXCLUDED.memory_hash_seen,
                       source = EXCLUDED.source, model = coalesce(EXCLUDED.model, decisions.model),
                       answer_excerpt = coalesce(EXCLUDED.answer_excerpt, decisions.answer_excerpt),
                       retrieved_ids_reported = EXCLUDED.retrieved_ids_reported, search_count = EXCLUDED.search_count,
                       wall_s = coalesce(EXCLUDED.wall_s, decisions.wall_s), prompt_sha256 = EXCLUDED.prompt_sha256,
                       candidate_sql = EXCLUDED.candidate_sql""",
                {**d, "memory_hash_seen": Jsonb(d.get("memory_hash_seen") or {})})
            self.c.execute("DELETE FROM lineage WHERE decision_id = %s AND used IS NULL", (d["decision_id"],))
            for r in lineage_rows:
                self.c.execute(
                    """INSERT INTO lineage (decision_id, search_seq, query, match_quality, item_kind, item_id, kb_document_id,
                           meko_conversation_id, lesson_key, lesson_from, rank, score, memory_hash)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
                    (d["decision_id"], r["search_seq"], r["query"], r.get("match_quality"), r["kind"], r["item_id"],
                     r.get("document_id"), r.get("conversation_id"), r.get("lesson"), r.get("lesson_from"), r["rank"],
                     r.get("score"), r.get("memory_hash")))

    def decisions_retrieving(self, lesson_key: str, memory_id: str | None) -> list[dict]:
        return self.c.execute(
            """SELECT d.*, min(l.rank) FILTER (WHERE l.lesson_key = %(k)s) AS best_rank,
                      array_agg(DISTINCT l.item_kind) FILTER (WHERE l.lesson_key = %(k)s) AS kinds,
                      array_agg(DISTINCT l.memory_hash) FILTER (WHERE l.item_id = %(m)s) AS hashes_seen,
                      bool_or(l.lesson_from = 'text') FILTER (WHERE l.lesson_key = %(k)s) AS via_text
               FROM decisions d JOIN lineage l USING (decision_id)
               WHERE l.lesson_key = %(k)s OR l.item_id = %(m)s
               GROUP BY d.decision_id ORDER BY d.decided_at NULLS LAST, d.decision_id""",
            {"k": lesson_key, "m": memory_id}).fetchall()

    def insert_recall(self, r: dict) -> int:
        row = self.c.execute(
            """INSERT INTO recalls (lesson_key, reason, premise_change, corrected_memory_hash, replacement_kb_document_key,
                   version, memory_hash_before, kb_document_id, kb_chunks, superseded_kb_document_id, trace_message_id,
                   recalled_by, steps)
               VALUES (%(lesson_key)s, %(reason)s, %(premise_change)s, %(corrected_memory_hash)s, %(replacement_kb_document_key)s,
                   %(version)s, %(memory_hash_before)s, %(kb_document_id)s, %(kb_chunks)s, %(superseded_kb_document_id)s,
                   %(trace_message_id)s, %(recalled_by)s, %(steps)s) RETURNING recall_id""",
            {**r, "steps": Jsonb(r.get("steps") or [])}).fetchone()
        return row["recall_id"]

    def recall(self, recall_id: int) -> dict | None:
        return self.c.execute("SELECT * FROM recalls WHERE recall_id = %s", (recall_id,)).fetchone()

    def latest_recall(self, lesson_key: str) -> dict | None:
        return self.c.execute("SELECT * FROM recalls WHERE lesson_key = %s ORDER BY recall_id DESC LIMIT 1", (lesson_key,)).fetchone()

    def set_lesson_after_recall(self, key: str, memory_hash: str, version: int, kb_key: str, kb_doc_id: str | None, kb_chunks: int):
        self.c.execute(
            """UPDATE lessons SET memory_hash = %s, version = %s, kb_document_key = %s, kb_document_id = %s, kb_chunks = %s,
                   status = 'corrected' WHERE lesson_key = %s""", (memory_hash, version, kb_key, kb_doc_id, kb_chunks, key))

    def insert_verification(self, v: dict) -> int:
        row = self.c.execute(
            """INSERT INTO verifications (recall_id, decision_id, verifier, scenario, engine, engine_version, params, metrics, outcome)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING verification_id""",
            (v.get("recall_id"), v.get("decision_id"), v["verifier"], v["scenario"], v["engine"], v.get("engine_version"),
             Jsonb(v.get("params") or {}), Jsonb(v["metrics"]), v["outcome"])).fetchone()
        return row["verification_id"]

    def record_rerun(self, recall_id: int, decision_id: str, used: bool, evidence: dict, old: str, new: str,
                     verification_id: int | None, read_corrected: bool, lesson_key: str):
        with self.c.transaction():
            self.c.execute(
                """INSERT INTO reruns (recall_id, decision_id, used_lesson, evidence, old_verdict, new_verdict, verification_id, read_corrected)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
                   ON CONFLICT (recall_id, decision_id) DO UPDATE SET used_lesson = EXCLUDED.used_lesson, evidence = EXCLUDED.evidence,
                       old_verdict = EXCLUDED.old_verdict, new_verdict = EXCLUDED.new_verdict, verification_id = EXCLUDED.verification_id,
                       read_corrected = EXCLUDED.read_corrected, rerun_at = now()""",
                (recall_id, decision_id, used, Jsonb(evidence), old, new, verification_id, read_corrected))
            self.c.execute("UPDATE lineage SET used = %s WHERE decision_id = %s AND lesson_key = %s", (used, decision_id, lesson_key))
            self.c.execute(
                """UPDATE decisions d SET verdict = CASE
                       WHEN d.original_verdict = 'reject' THEN 'reject'
                       WHEN EXISTS (SELECT 1 FROM (SELECT DISTINCT ON (rc.lesson_key) r.new_verdict
                                                   FROM reruns r JOIN recalls rc USING (recall_id)
                                                   WHERE r.decision_id = d.decision_id
                                                   ORDER BY rc.lesson_key, r.recall_id DESC) latest
                                    WHERE latest.new_verdict = 'hold') THEN 'hold'
                       ELSE d.original_verdict END
                   WHERE d.decision_id = %s""", (decision_id,))

    def insert_selflearning(self, s: dict) -> int:
        row = self.c.execute(
            """INSERT INTO selflearning_checks (recall_id, phase, tool, log_id, query, band_before, band_after, score_before,
                   score_after, outcome, raw) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING check_id""",
            (s.get("recall_id"), s["phase"], s["tool"], s.get("log_id"), s.get("query"), s.get("band_before"),
             s.get("band_after"), s.get("score_before"), s.get("score_after"), s.get("outcome"), Jsonb(s["raw"]))).fetchone()
        return row["check_id"]

    def rows(self, sql: str, params=None) -> list[dict]:
        return self.c.execute(sql, params).fetchall()


def to_json(rows) -> str:
    return json.dumps(rows, default=str)
