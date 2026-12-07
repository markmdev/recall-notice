from typing import Literal

from pydantic import BaseModel

Verdict = Literal["approve", "hold", "reject"]
Mode = Literal["live", "recorded"]


class LessonRead(BaseModel):
    lesson_key: str
    best_rank: int | None
    memory_hash: str | None
    read_corrected: bool
    via: Literal["metadata", "text", "kb", "conversation"]


class RerunReceipt(BaseModel):
    recall_id: int
    lesson_key: str
    relied: bool
    usage_reason: str
    outcome: Literal["pass", "fail", "not_applicable"]
    summary: str
    old_verdict: Verdict
    new_verdict: Verdict
    read_corrected: bool
    verification_id: int | None
    rerun_at: str


class Card(BaseModel):
    decision_id: str
    ticket: str
    tool: Literal["claude_code", "codex"]
    agent_id: str
    model: str | None
    decided_at: str | None
    source: str | None
    original_verdict: Verdict
    verdict: Verdict
    flipped_by_recall_id: int | None
    after_recall: bool
    lessons_read: list[LessonRead]
    headline: str | None
    retrieved_ids_reported: list[str]
    pr_url: str | None


class Board(BaseModel):
    mode: Mode
    as_of: str
    cards: list[Card]
    counts: dict[str, int]


class LessonOut(BaseModel):
    lesson_key: str
    title: str | None
    team: str | None
    version: int
    status: str
    provenance: str
    premise: str
    author_agent: str
    approved_by: str | None
    meko_memory_id: str
    memory_hash: str | None
    kb_document_id: str | None
    kb_chunks: int | None
    artifact_sha256: str | None
    trace_conversation_id: str | None
    decisions_retrieving: int


class SweepSummary(BaseModel):
    verified_on_database: bool
    retrieved: int
    relied: int
    verifier_fail: int
    held: int
    kept: int
    not_applicable: int


class RecallOut(BaseModel):
    recall_id: int
    lesson_key: str
    version: int | None
    reason: str
    premise_change: str
    recalled_at: str
    recalled_by: str | None
    memory_hash_before: str | None
    memory_hash_after: str | None
    kb_document_id: str | None
    kb_chunks: int | None
    superseded_kb_document_id: str | None
    trace_message_id: str | None
    steps: list[dict]
    sweep: SweepSummary


class LineageRow(BaseModel):
    search_seq: int
    query: str
    match_quality: str | None
    item_kind: str
    item_id: str
    lesson_key: str | None
    lesson_from: str | None
    rank: int
    score: float | None
    memory_hash: str | None
    used: bool | None


class Verification(BaseModel):
    verification_id: int
    recall_id: int | None
    decision_id: str | None
    verifier: str
    scenario: str
    engine: str
    engine_version: str | None
    params: dict
    metrics: dict
    outcome: str
    ran_at: str


class DecisionDetail(BaseModel):
    mode: Mode
    card: Card
    candidate_sql: str | None
    answer_excerpt: str | None
    search_count: int
    meko_conversation_id: str | None
    runner_session_id: str
    lineage: list[LineageRow]
    reruns: list[RerunReceipt]
    verifications: list[Verification]


class PrecisionRow(BaseModel):
    lesson_key: str
    recall_id: int
    decisions_retrieved: int
    flagged_by_retrieval: int
    flagged_by_usage_test: int
    verifier_fail: int
    true_flags: int
    retrieval_precision: float | None
    usage_precision: float | None
    usage_recall: float | None


class SelfLearningCheck(BaseModel):
    check_id: int
    recall_id: int | None
    phase: str
    tool: str
    log_id: str | None
    query: str | None
    band_before: str | None
    band_after: str | None
    score_before: float | None
    score_after: float | None
    outcome: str | None
    checked_at: str
    summary: dict


class Results(BaseModel):
    mode: Mode
    as_of: str
    precision: list[PrecisionRow]
    recalls: list[RecallOut]
    lessons: list[LessonOut]
    selflearning: list[SelfLearningCheck]
    lesson_evidence: list[Verification]
    meko_usage: dict
    ledger_counts: dict[str, int]


class Snapshot(BaseModel):
    schema_version: Literal[1]
    exported_at: str
    source: dict
    board: Board
    results: Results
    decisions: dict[str, DecisionDetail]
