const NO_RECEIPTS = { verified_on_database: false, retrieved: 0, relied: 0, verifier_fail: 0, held: 0, kept: 0, not_applicable: 0 };

export function rejectedRun(snap, { like, id, decidedAt, verificationId = 9001 }) {
  const d = structuredClone(snap.decisions[like]);
  const reason = "submitted SQL does not page audit_events";
  d.card = { ...d.card, decision_id: id, decided_at: decidedAt, original_verdict: "reject", verdict: "reject", flipped_by_recall_id: null, headline: reason };
  d.candidate_sql = null;
  d.answer_excerpt = "No SQL provided.";
  d.runner_session_id = id;
  d.reruns = [{ ...d.reruns.at(-1), relied: false, usage_reason: "no SQL submitted", outcome: "not_applicable", summary: reason, old_verdict: "reject", new_verdict: "reject", verification_id: verificationId }];
  d.verifications = [{ ...d.verifications.at(-1), verification_id: verificationId, decision_id: id, params: {}, metrics: { reason }, outcome: "not_applicable" }];
  return d;
}

export const sweepRows = (detail) => detail.reruns.map((r) => ({ decision_id: detail.card.decision_id, ...r }));

export function ledgerWith(snap, detail, { without = [] } = {}) {
  const s = structuredClone(snap);
  for (const id of without) delete s.decisions[id];
  s.board.cards = s.board.cards.filter((c) => !without.includes(c.decision_id)).concat(detail.card);
  s.decisions[detail.card.decision_id] = detail;
  return s;
}

export function knowledgeOnly(detail, lessonKey) {
  const d = structuredClone(detail);
  d.lineage = d.lineage.filter((l) => l.lesson_key !== lessonKey || l.item_kind === "kb_chunk");
  d.card.lessons_read = d.card.lessons_read.map((l) => (l.lesson_key === lessonKey ? { ...l, via: "kb", memory_hash: null, read_corrected: false } : l));
  for (const r of d.reruns) r.read_corrected = false;
  return d;
}

export function freshLedger(snap, lessonKey) {
  const s = structuredClone(snap);
  const issued = s.results.recalls.filter((r) => r.lesson_key === lessonKey).at(-1);
  const recall = { ...issued, recall_id: 1, sweep: { ...NO_RECEIPTS } };
  const lesson = { ...s.results.lessons.find((l) => l.lesson_key === lessonKey), decisions_retrieving: 0 };
  const empty = Object.fromEntries(Object.keys(s.results.ledger_counts).map((k) => [k, 0]));
  return {
    recall,
    board: { ...s.board, mode: "live", cards: [], counts: Object.fromEntries(Object.keys(s.board.counts).map((k) => [k, 0])) },
    results: { ...s.results, mode: "live", precision: [], recalls: [recall], lessons: [lesson], selflearning: [], lesson_evidence: [], ledger_counts: { ...empty, lessons: 1, recalls: 1 } },
  };
}
