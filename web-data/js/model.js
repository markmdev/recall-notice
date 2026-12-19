import { parseTime, pct } from "./fmt.js";

const byTime = (key) => (a, b) => (parseTime(key(a))?.getTime() ?? 0) - (parseTime(key(b))?.getTime() ?? 0) || String(a.decision_id ?? "").localeCompare(String(b.decision_id ?? ""));

export const recallKey = (r) => `${r.lesson_key}@${r.version}`;

export function latestRecalls(results) {
  const latest = new Map();
  for (const r of results.recalls) {
    const cur = latest.get(r.lesson_key);
    if (!cur || r.recall_id > cur.recall_id) latest.set(r.lesson_key, r);
  }
  return [...latest.values()].filter((r) => r.sweep.verified_on_database).sort((a, b) => a.recall_id - b.recall_id);
}

export const recallChain = (results, lessonKey) =>
  results.recalls.filter((r) => r.lesson_key === lessonKey).sort((a, b) => a.recall_id - b.recall_id);

export function hashChain(chain) {
  if (!chain.length) return [];
  return [chain[0].memory_hash_before, ...chain.map((r) => r.memory_hash_after)].filter(Boolean);
}

export const lessonOf = (results, key) => results.lessons.find((l) => l.lesson_key === key);

export const precisionOf = (results, recallId) => results.precision.find((p) => p.recall_id === recallId);

export function partition(board, sweep) {
  const cards = new Map(board.cards.map((c) => [c.decision_id, c]));
  const rows = sweep.map((s) => ({ ...s, card: cards.get(s.decision_id) })).filter((r) => r.card);
  const flipped = rows.filter((r) => r.old_verdict === "approve" && r.new_verdict === "hold");
  const late = rows.filter((r) => r.card.after_recall);
  const lateHolds = flipped.filter((r) => r.card.after_recall);
  const targetRows = lateHolds.length ? lateHolds : late;
  const targets = [];
  for (const r of targetRows) {
    if (!targets.some((t) => t.ticket === r.card.ticket && t.tool === r.card.tool)) targets.push({ ticket: r.card.ticket, tool: r.card.tool });
  }
  const isArrival = (r) => r.card.after_recall && targets.some((t) => t.ticket === r.card.ticket && t.tool === r.card.tool);
  const sortCard = byTime((r) => r.card.decided_at);
  return {
    rows,
    held: flipped.filter((r) => !r.card.after_recall).sort(sortCard),
    arrivals: rows.filter(isArrival).sort(sortCard),
    spared: rows
      .filter((r) => r.new_verdict === "approve" && !isArrival(r))
      .sort((a, b) => a.card.ticket.localeCompare(b.card.ticket) || sortCard(a, b)),
    heldAtApproval: rows.filter((r) => r.old_verdict === "hold" && r.new_verdict === "hold" && !isArrival(r)),
    targets,
  };
}

export function receiptFor(detail, recallId) {
  return detail.reruns.find((r) => r.recall_id === recallId) || null;
}

export function verificationFor(detail, recallId) {
  const receipt = receiptFor(detail, recallId);
  if (receipt?.verification_id != null) {
    const v = detail.verifications.find((x) => x.verification_id === receipt.verification_id);
    if (v) return v;
  }
  return detail.verifications.filter((v) => v.recall_id === recallId).at(-1) || null;
}

const bestRanked = (rows) => rows.sort((a, b) => a.rank - b.rank || (b.score ?? 0) - (a.score ?? 0))[0] || null;

export function lessonSeen(detail, { lesson, chain }) {
  const rows = detail.lineage.filter((l) => l.lesson_key === lesson.lesson_key);
  const memory = bestRanked(rows.filter((l) => l.item_kind === "memory" && l.item_id === lesson.meko_memory_id));
  const hash = memory?.memory_hash ?? null;
  const version = versionOfHash(chain, hash);
  return {
    memory,
    kb: bestRanked(rows.filter((l) => l.item_kind === "kb_chunk")),
    hash,
    version,
    corrected: version != null && version >= chain[0].version,
    searches: new Set(detail.lineage.map((l) => l.search_seq)).size,
  };
}

export function relayCollision(v) {
  if (!v || !v.metrics?.relays) return null;
  const tables = Object.values(v.metrics.tables || {});
  const relays = v.metrics.relays.map((r) => ({
    name: r.name,
    batches: r.batches,
    rows: r.rows_sent,
    perBatch: r.batches ? r.rows_sent / r.batches : null,
    claimMs: r.claim_ms_max,
    overBudget: r.claims_over_budget || 0,
    turnedAway: r.lease_busy_skips || 0,
    lease: r.lease_class,
  }));
  return {
    relays,
    sent: tables.reduce((s, t) => s + (t.rows_sent || 0), 0),
    dup: tables.reduce((s, t) => s + (t.duplicate_sends || 0), 0),
    distinct: tables.reduce((s, t) => s + (t.distinct_rows_sent || 0), 0),
    rate: tables.length === 1 ? tables[0].distinct_rows_per_s : null,
    lost: tables.reduce((s, t) => s + (t.rows_lost_behind_checkpoint || 0), 0),
    wallS: v.metrics.wall_s ?? null,
    turnedAway: relays.reduce((s, r) => s + r.turnedAway, 0),
    budgetMs: v.params?.claim_budget_ms ?? null,
    lease: v.params?.lease_class ?? null,
    otherLease: v.params?.cross_relay_other_class ?? null,
    maxClaimMs: Math.max(...relays.map((r) => r.claimMs || 0)),
  };
}

export function scanDepth(v) {
  if (!v || !v.metrics) return null;
  const depths = Object.keys(v.metrics)
    .filter((k) => /^depth_\d+$/.test(k))
    .sort((a, b) => Number(b.slice(6)) - Number(a.slice(6)));
  if (!depths.length) return null;
  const m = v.metrics[depths[0]];
  if (m.offset && m.keyset) return null;
  const side = (x) => x && { rows: x.rows_scanned, requests: x.read_requests ?? null, ms: x.execution_ms, returned: x.returned ?? null };
  return { depth: Number(depths[0].slice(6)), pass: m.pass, candidate: side(m.candidate), reference: side(m.reference), page: v.params?.page ?? null };
}

export function evidenceFor(results, lessonKey) {
  const ev = results.lesson_evidence.filter((v) => v.scenario.startsWith(`${lessonKey} `));
  const failing = ev.find((v) => v.outcome === "fail");
  return { collision: failing ? relayCollision(failing) : null, scan: failing ? scanDepth(failing) : null };
}

export const recallNo = (id) => `No. ${String(id).padStart(3, "0")}`;

export const recallName = (r) => `${recallNo(r.recall_id)} · ${r.lesson_key} v${r.version}`;

const at = (iso) => parseTime(iso)?.getTime() ?? 0;

export function recallsAround(chain, iso) {
  const t = at(iso);
  return { before: chain.filter((r) => at(r.recalled_at) < t).at(-1) || null, after: chain.find((r) => at(r.recalled_at) > t) || null };
}

export function firstHold(detail) {
  return detail.reruns.filter((r) => r.old_verdict === "approve" && r.new_verdict === "hold").sort((a, b) => a.recall_id - b.recall_id)[0] || null;
}

export function tallyOf(part, arrived) {
  const late = arrived || [];
  const lateHold = late.filter((r) => r.new_verdict === "hold").length;
  const t = {
    hold: part.held.length + lateHold,
    pending: arrived ? 0 : part.arrivals.length,
    kept: part.spared.length + late.length - lateHold,
    submit: part.heldAtApproval.length,
  };
  return { ...t, total: t.hold + t.pending + t.kept + t.submit };
}

export const OUTCOME = {
  fail: "Failed the YugabyteDB rerun",
  pass: "Passed the YugabyteDB rerun",
  not_applicable: "No applicable test",
};

export function versionOfHash(chain, hash) {
  const i = hashChain(chain).indexOf(hash);
  return i < 0 ? null : chain[0].version - 1 + i;
}

const LEDGER_ORDER = ["hold", "late", "pending", "pass", "na", "submit"];

export function ledgerOf(ctx, rows, arrived) {
  const waiting = new Set(arrived ? [] : ctx.part.arrivals.map((r) => r.decision_id));
  const fixId = ctx.fix?.card.decision_id;
  const kind = (r) => {
    if (waiting.has(r.decision_id)) return "pending";
    if (r.old_verdict === "approve" && r.new_verdict === "hold") return r.card.after_recall ? "late" : "hold";
    if (r.new_verdict !== "approve") return "submit";
    return r.outcome === "pass" ? "pass" : "na";
  };
  const sort = byTime((r) => r.card.decided_at);
  return LEDGER_ORDER.map((k) => ({ kind: k, rows: rows.filter((r) => kind(r) === k).sort((a, b) => (b.decision_id === fixId) - (a.decision_id === fixId) || sort(a, b)) })).filter((g) => g.rows.length);
}

export function comparisonOf(ctx, ticket) {
  const { part, recall, details, fix } = ctx;
  const failing = part.held.find((r) => r.card.ticket === ticket);
  if (!failing || !fix) return null;
  const detail = details.get(failing.decision_id);
  const tickets = [...new Set([ticket, fix.card.ticket])];
  return {
    ticket,
    tickets,
    failing: { row: failing, card: failing.card, detail, receipt: receiptFor(detail, recall.recall_id), verification: verificationFor(detail, recall.recall_id) },
    spared: { ...fix, receipt: receiptFor(fix.detail, recall.recall_id) },
    rows: part.rows.filter((r) => tickets.includes(r.card.ticket)),
  };
}

export function outcomeSplit(rows) {
  const n = (o) => rows.filter((r) => r.outcome === o).length;
  return { fail: n("fail"), pass: n("pass"), na: n("not_applicable") };
}

export function makeCtx({ results, board, sweep, details, recall }) {
  const part = partition(board, sweep);
  const fixRow = pickFix(part.rows, part.held[0]?.card.ticket, details);
  const fixDetail = fixRow ? details.get(fixRow.decision_id) : null;
  return {
    recall,
    chain: recallChain(results, recall.lesson_key),
    lesson: lessonOf(results, recall.lesson_key),
    precision: precisionOf(results, recall.recall_id),
    part,
    details,
    scan: evidenceFor(results, recall.lesson_key).scan,
    fix: fixDetail ? { card: fixDetail.card, detail: fixDetail, verification: verificationFor(fixDetail, recall.recall_id) } : null,
  };
}

export function pickFix(rows, heldTicket, details) {
  const passing = rows.filter((r) => r.card.after_recall && r.new_verdict === "approve" && r.outcome === "pass" && details.has(r.decision_id));
  const order = (a, b) =>
    (b.card.ticket === heldTicket) - (a.card.ticket === heldTicket) ||
    (parseTime(a.card.decided_at)?.getTime() ?? 0) - (parseTime(b.card.decided_at)?.getTime() ?? 0) ||
    a.decision_id.localeCompare(b.decision_id);
  return passing.sort(order)[0] || null;
}

export function answerNote(detail) {
  const text = detail.answer_excerpt || "";
  const prose = text.replace(/```[\s\S]*?```/g, " ").replace(/\s+/g, " ").trim();
  if (!prose) return "";
  const cut = prose.replace(/\s*retrieved_ids:.*$/i, "").trim();
  const clean = /^[a-z]/.test(cut) ? `…${cut}` : cut;
  const first = clean.match(/^(.{40,360}?[.!?])(\s|$)/);
  if (first) return first[1];
  if (clean.length <= 360) return clean;
  return `${clean.slice(0, 360).replace(/\s+\S*$/, "")}…`;
}

export function selfLearning(results) {
  const status = results.selflearning.filter((c) => c.tool === "selflearning_status").sort((a, b) => a.check_id - b.check_id);
  return {
    before: status.find((c) => c.phase === "baseline")?.summary ?? null,
    after: status.filter((c) => c.phase === "after").at(-1)?.summary ?? null,
    replays: results.selflearning.filter((c) => c.tool === "selflearning_verify").sort((a, b) => a.check_id - b.check_id),
  };
}

export function postRecallRuns(board, details, recallIds) {
  return board.cards
    .filter((c) => c.after_recall)
    .map((c) => {
      const d = details.get(c.decision_id);
      const receipt = d?.reruns.filter((r) => recallIds.includes(r.recall_id)).at(-1) ?? null;
      const v = d && receipt ? verificationFor(d, receipt.recall_id) : null;
      return { card: c, receipt, verification: v };
    })
    .sort((a, b) => a.card.ticket.localeCompare(b.card.ticket) || byTime((x) => x.card.decided_at)(a, b));
}

export function guardedClaim(sql) {
  const lease = /pg_try_advisory_xact_lock\s*\(\s*(\d+)\s*,\s*\$1\s*\)/i.exec(sql || "")?.[1];
  const claim = String(sql || "").split(";").map((s) => s.trim()).find((s) => /\bFOR\s+UPDATE\b/i.test(s) && /\bFROM\s+(email_outbox|webhook_outbox)\b/i.test(s));
  if (!lease || !claim || !/\$2\b/.test(claim) || !/\$3\b/.test(claim) || !/\bWHERE\s/i.test(claim)) return null;
  const table = /\bFROM\s+(email_outbox|webhook_outbox)\b/i.exec(claim)[1].toLowerCase();
  return `BEGIN;
SELECT pg_try_advisory_xact_lock(${lease}, $1);
-- false: ROLLBACK and skip this tenant. Run nothing below.
SELECT ck_ts, ck_id
FROM relay_state
WHERE relay_table = '${table}' AND tenant_id = $1;
${claim};
UPDATE relay_state
SET ck_ts = $4, ck_id = $5
WHERE relay_table = '${table}' AND tenant_id = $1;
COMMIT;
`;
}

export function baselineOf(rows, recall) {
  const pre = rows.filter((r) => at(r.card.decided_at) <= at(recall.recalled_at));
  const fail = (xs) => xs.filter((r) => r.outcome === "fail").length;
  return { swept: rows.length, sweptFail: fail(rows), pre: pre.length, preFail: fail(pre) };
}

export const baselineText = (b) =>
  `${pct(b.sweptFail / b.swept)} (${b.sweptFail}/${b.swept} swept; ${b.pre ? `${((b.preFail / b.pre) * 100).toFixed(1)}%` : "—"}, ${b.preFail}/${b.pre} pre-recall)`;

export function chunkVersion(results, details, lessonKey, itemId) {
  const seen = [...details.values()]
    .filter((d) => d.lineage.some((l) => l.item_id === itemId))
    .map((d) => d.card.decided_at)
    .sort((a, b) => at(a) - at(b));
  if (!seen.length) return null;
  const chain = recallChain(results, lessonKey);
  const before = chain.filter((r) => at(r.recalled_at) < at(seen[0])).at(-1);
  const version = before ? before.version : chain[0] ? chain[0].version - 1 : 1;
  const current = chain.at(-1)?.version ?? version;
  return { version, current: version === current, firstSeen: seen[0] };
}
