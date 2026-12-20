import { esc, num, plural, score3, shortHash, toolName, utc, utcClock, utcDay } from "./fmt.js";
import { baselineOf, baselineText, firstHold, hashChain, ledgerOf, lessonSeen, outcomeSplit, recallNo, recallsAround, relayCollision, scanDepth, tallyOf, verificationFor } from "./model.js";
import { collisionSVG, ledgerKey, ledgerSVG, scanSVG } from "./viz.js";

export const ICON = {
  check: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.6"/></svg>`,
  arrow: `<svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 8l6-6M3.5 2H8v4.5"/></svg>`,
  warn: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M8 1.5l6.5 12h-13zM8 6.5v3.2M8 11.6v.4"/></svg>`,
  dash: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M5.5 8h5"/></svg>`,
  agent: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2.5" y="4" width="11" height="9" rx="1.5"/><path d="M8 1.5V4M5.5 8.5h.01M10.5 8.5h.01"/></svg>`,
  cross: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
  link: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6.5 9.5a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2l-.9.9M9.5 6.5a3 3 0 0 0-4.2 0L3 8.8A3 3 0 0 0 7.2 13l.9-.9"/></svg>`,
};

export const reasonText = (r) => r.reason.replace(/^v\d+ amendment:\s*/i, "");

export function recallTab(recall, scan) {
  if (scan) return `Cursor scans ${num(scan.candidate.rows)} rows`;
  const short = reasonText(recall).replace(/\s*\([^)]*\)$/, "");
  return short.charAt(0).toUpperCase() + short.slice(1);
}

const sentence = (s) => {
  const t = String(s || "").trim().replace(/\s*->\s*/g, " → ");
  return /[.!?]$/.test(t) ? t : `${t}.`;
};

const unverifiedHolds = (part) => part.held.filter((r) => r.outcome !== "fail").length;

const earlierRecalls = (ctx) => ctx.chain.filter((r) => r.recall_id < ctx.recall.recall_id);

export const baseline = (ctx) => baselineOf(ctx.part.rows, ctx.recall);

export function historyLine(ctx) {
  const prev = earlierRecalls(ctx);
  if (!prev.length) return "";
  const { recall, part } = ctx;
  const before = prev
    .map((r) => `${recallNo(r.recall_id)} (v${r.version}, ${utcClock(r.recalled_at)} UTC) ${r.sweep.verified_on_database ? `held ${num(r.sweep.held)} decisions after YugabyteDB reruns` : `first held ${num(r.sweep.held)} decisions on the usage test alone`}`)
    .join("; ");
  const split = outcomeSplit(part.rows);
  return `<p class="hist">${before}; ${recallNo(recall.recall_id)} (v${recall.version}, ${utcClock(recall.recalled_at)} UTC) amended it — ${esc(reasonText(recall))} — swept all ${num(part.rows.length)} and reran ${num(split.fail + split.pass)} on YugabyteDB: ${num(split.fail)} failed, ${num(split.pass)} passed${split.na ? `; ${num(split.na)} had no applicable test` : ""}.</p>`;
}

const decidedAround = (ctx, card) => recallsAround(ctx.chain, card.decided_at);

const lateAfter = (ctx) => {
  const ids = [...new Set(ctx.part.held.filter((r) => r.card.after_recall).map((r) => decidedAround(ctx, r.card).before?.recall_id))];
  return ids.length === 1 && ids[0] != null ? recallNo(ids[0]) : "a recall";
};

const LEDGER_WORDS = {
  hold: (n) => `${num(n)} first ${n === 1 ? "hold" : "holds"}`,
  late: (n, after) => `${num(n)} held after ${after}`,
  pass: (n) => `${num(n)} passed the rerun`,
  na: (n) => `${num(n)} no applicable test`,
  submit: (n) => `${num(n)} held at submit`,
  reject: (n) => `${num(n)} rejected at submit`,
};

const LEDGER_JOIN = { late: " + ", na: " + " };

function ledgerParts(ctx, groups) {
  const after = lateAfter(ctx);
  return groups.map((g, i) => ({ kind: g.kind, join: i ? LEDGER_JOIN[g.kind] || " · " : "", words: LEDGER_WORDS[g.kind](g.rows.length, after) }));
}

export const ledgerLegend = (ctx, groups) => ledgerParts(ctx, groups).map((p) => `${p.join}<span class="lk">${ledgerKey(p.kind)}${p.words}</span>`).join("");

export const ledgerLabel = (ctx, groups) => ledgerParts(ctx, groups).map((p) => p.join + p.words).join("");

export function tallyBlock(ctx) {
  const { recall, part } = ctx;
  const t = tallyOf(part);
  const groups = ledgerOf(ctx, part.rows);
  return `<div class="tally" data-total="${t.total}">
      <div class="h"><b data-count="hold">${t.hold}</b><span>on hold</span></div>
      <div class="g"><b data-count="kept">${t.kept}</b><span>ended approved</span></div>
      ${t.submit ? `<div class="at"><b data-count="submit">${t.submit}</b><span>held at submit</span></div>` : ""}
      ${t.reject ? `<div class="rj"><b data-count="reject">${t.reject}</b><span>rejected at submit</span></div>` : ""}
    </div>
    ${t.total
      ? `${ledgerSVG(groups, { fixId: ctx.fix?.card.decision_id, label: `${ledgerLabel(ctx, groups)} = ${num(t.total)} decisions in the ${recallNo(recall.recall_id)} sweep` })}
    <p class="sum" data-sum>${ledgerLegend(ctx, groups)} = <b>${num(t.total)}</b> decisions<span class="wide"> in the ${recallNo(recall.recall_id)} sweep</span>.</p>`
      : `<p class="sum" data-sum>No decision has retrieved ${esc(recall.lesson_key)} yet, so ${recallNo(recall.recall_id)} has swept nothing.</p>`}`;
}

function memoryLine(ctx) {
  const hashes = hashChain(ctx.chain);
  const chainHtml = hashes.map((h, i) => `${i ? `<span class="arr">→</span>` : ""}<code class="${i === hashes.length - 1 ? "now" : "old"}">${shortHash(h)}</code>`).join("");
  return `<p class="ev"><span class="k">Meko memory</span> <code class="wide">${shortHash(ctx.lesson.meko_memory_id)}</code> <span class="chain">${chainHtml}</span> <small class="wide">one id, corrected in place</small></p>`;
}

export function notice(ctx) {
  const { recall, lesson, scan, part } = ctx;
  const headline = scan ? `a ${num(scan.page)}-row page now scans ${num(scan.candidate.rows)} rows` : reasonText(recall);
  const prev = earlierRecalls(ctx).at(-1);
  const replaced = prev ? `Amends ${recallNo(prev.recall_id)} (v${prev.version}, ${utcClock(prev.recalled_at)} UTC).` : `<s>${esc(lesson.premise)}</s>`;
  return `
  <section class="notice">
    <div class="band"><span><b>Recall notice</b>&nbsp; ${recallNo(recall.recall_id)}</span><span><span class="opt">Issued </span>${utc(recall.recalled_at, { year: true })}<span class="opt"> · by ${esc(recall.recalled_by || "maintainer")}</span></span></div>
    <div class="nbody">
      <div class="nleft">
        <div>
          <h1>${esc(recall.lesson_key)} recalled: <em>${esc(sentence(headline))}</em></h1>
          <p class="sub">${esc(sentence(scan ? recall.reason : recall.premise_change))} <span class="wide">${replaced}</span>${part.rows.length ? " These were already approved." : ""}</p>
        </div>
        ${memoryLine(ctx)}
      </div>
      <div class="nright"><div class="tallybox">${tallyBlock(ctx)}</div></div>
    </div>
  </section>`;
}

function record(ctx) {
  const { recall, chain, lesson, part } = ctx;
  const n = unverifiedHolds(part);
  const b = baseline(ctx);
  const note = part.rows.length
    ? `${heldNote(ctx)}. A hold needs a failing YugabyteDB rerun: <b data-count="unverified">${n}</b> unverified holds, ${n ? "recall holds without a failing YugabyteDB rerun" : "every recall hold failed a YugabyteDB rerun"}. The usage test flagged ${num(recall.sweep.relied)} as built on the premise. Holding everything that retrieved it: ${baselineText(b)} precision.`
    : `No decision in the ledger retrieved ${esc(recall.lesson_key)}, so recall ${recallNo(recall.recall_id)} (v${recall.version}) reran nothing. A decision joins this sweep once an agent run retrieves the lesson.`;
  return `<details class="rec"><summary><span>Recall record</span><small>how the sweep adds up · memory, knowledge, trace</small></summary>
    <div class="recbody">
      <div class="recleft">
        ${historyLine(ctx)}
        <p class="note">${note} <a href="/results" data-nav>See the receipts</a></p>
      </div>
      <dl class="fields">
        <dt>Lesson</dt><dd><b>${esc(recall.lesson_key)}</b> <span class="status">recalled</span> · ${esc(lesson.title)}</dd>
        <dt>Written by</dt><dd><code>${esc(lesson.author_agent)}</code> <small>approved by ${esc(lesson.approved_by || "—")}</small></dd>
        ${chain.length > 1 ? `<dt>Amended</dt><dd>v${recall.version} · ${utcClock(recall.recalled_at)} UTC · ${esc(reasonText(recall))}</dd>` : ""}
        <dt>Knowledge</dt><dd>doc <code>${shortHash(recall.kb_document_id)}</code> <small>${plural(recall.kb_chunks ?? 0, "chunk")}${recall.superseded_kb_document_id ? ` · replaced <code>${shortHash(recall.superseded_kb_document_id)}</code>` : ""}</small></dd>
        <dt>Trace</dt><dd>message <code>${shortHash(recall.trace_message_id)}</code> <small>appended to conversation <code>${shortHash(lesson.trace_conversation_id)}</code></small></dd>
        <dt>Evidence</dt><dd>artifact <code>${shortHash(lesson.artifact_sha256)}</code> <small>sha-256 of the measurement behind the lesson</small></dd>
      </dl>
    </div></details>`;
}

function vizBlock(ctx, detail) {
  const v = verificationFor(detail, ctx.recall.recall_id);
  const collision = relayCollision(v);
  if (collision) {
    return {
      html: `<span class="viz">${collisionSVG(collision)}</span>`,
      big: collision.dup ? `${num(collision.dup)}<small>of ${num(collision.sent)} sends duplicated</small>` : `0<small>duplicates of ${num(collision.sent)}</small>`,
    };
  }
  const scan = scanDepth(v);
  if (scan) {
    return {
      html: `<span class="viz">${scanSVG(scan)}<span class="lbl"><span class="r">${plural(scan.candidate.requests, "request")}</span><span class="g">seek: ${num(scan.reference.rows)} rows</span></span></span>`,
      big: `${num(scan.candidate.rows)}<small>rows at depth ${num(scan.depth)}</small>`,
    };
  }
  return { html: "", big: "" };
}

export function fixLine(ctx) {
  const f = ctx.fix;
  if (!f) return "";
  const c = relayCollision(f.verification);
  if (c) return `Lease ${esc(c.lease)} (busy-skip tx) · <b>0 duplicates</b>`;
  const s = scanDepth(f.verification);
  if (s) return `Bounded seek · <b>${num(s.candidate.rows)} rows, ${plural(s.candidate.requests, "request")}</b>`;
  return "";
}

function readLine(detail, ctx) {
  const { memory, kb, hash, version, corrected } = lessonSeen(detail, ctx);
  const ver = version == null ? esc(ctx.recall.lesson_key) : `v${version}`;
  if (!memory) return `<span class="read">${kb ? `retrieved <b>${ver}</b> · chunk rank <b>${kb.rank}</b><br>${shortHash(kb.item_id)} · rerank ${score3(kb.score)}` : `matched <b>${ver}</b>`}</span>`;
  if (corrected) {
    return `<span class="read">read <b>corrected ${ver}</b> · rank <b>${memory.rank}</b><br><span class="cur">${shortHash(hash)}</span>${kb ? ` · rerank ${score3(kb.score)}` : ""}</span>`;
  }
  return `<span class="read">read <b>${ver}</b> ${hash !== ctx.lesson.memory_hash ? `<s>${shortHash(hash)}</s>` : shortHash(hash)} · rank <b>${memory.rank}</b></span>`;
}

export function heldTag(row, detail, ctx) {
  const card = row.card;
  const { before, after } = decidedAround(ctx, card);
  const near = before || after;
  const side = before ? "After" : "Before";
  const viz = vizBlock(ctx, detail);
  const label = `${card.ticket}, ${toolName(card.tool)}, on hold, decided ${utc(card.decided_at, { seconds: true })}, ${side.toLowerCase()} recall ${recallNo(near.recall_id)}: open trace`;
  return `<div class="slot"><button class="tag${before ? " late" : ""}" data-card="${esc(row.decision_id)}" aria-label="${esc(label)}"><span class="face">
    <span class="flag"><b>${side} ${recallNo(near.recall_id)}</b><time datetime="${esc(card.decided_at)}">${utcDay(card.decided_at)} · ${utcClock(card.decided_at, true)}<span class="wide"> UTC</span></time></span>
    <span class="eye"></span><span class="open">${ICON.arrow}</span>
    <span class="state">Hold</span>
    <span class="tk">${esc(card.ticket)}<small>${toolName(card.tool)}</small></span>
    ${readLine(detail, ctx)}
    ${viz.html}
    <span class="big">${viz.big}</span>
  </span></button></div>`;
}

export function fixStrip(ctx) {
  const line = fixLine(ctx);
  const ticket = ctx.part.held[0]?.card.ticket;
  if (!line || !ticket) return "";
  const f = ctx.fix.card;
  return `<a class="fixstrip" href="#hold=${encodeURIComponent(ticket)}" data-hold="${esc(ticket)}">
    <span class="k">${ICON.check}Tested fix</span>
    <span class="t">${line} <small>${toolName(f.tool)} on ${esc(f.ticket)}, ${lessonSeen(ctx.fix.detail, ctx).corrected ? "after reading the corrected lesson" : "decided after the recall"}</small></span>
    <span class="go">${esc(ticket)}: fail → lesson → fix${ICON.arrow}</span>
  </a>`;
}

const MINI = {
  pass: { icon: ICON.check, says: "ended approved, passed the YugabyteDB rerun" },
  na: { icon: ICON.dash, says: "ended approved, no applicable test" },
  grey: { icon: ICON.warn, says: "held at submission" },
  rej: { icon: ICON.cross, says: "rejected at submission" },
};

const miniKind = (row) => (row.new_verdict === "reject" ? "rej" : row.new_verdict === "hold" ? "grey" : row.outcome === "pass" ? "pass" : "na");

function miniTag(row, ctx) {
  const rank = lessonSeen(ctx.details.get(row.decision_id), ctx).memory?.rank;
  const kind = miniKind(row);
  const label = `${row.card.ticket}, ${toolName(row.card.tool)}, ${MINI[kind].says}${row.card.after_recall ? ", decided after a recall" : ""}: open trace`;
  return `<button class="mtag ${kind}${row.card.after_recall ? " after" : ""}" data-card="${esc(row.decision_id)}" aria-label="${esc(label)}" title="${esc(label)}">${MINI[kind].icon}<b>${row.card.tool === "codex" ? "Codex" : "Claude"}</b><small>${rank != null ? `rank ${rank}` : "—"}</small></button>`;
}

function submitLegend(ctx, row) {
  const { before, after } = decidedAround(ctx, row.card);
  if (!before) return "held at submission, before any recall";
  return `held at submission, after ${recallNo(before.recall_id)} (v${before.version})${after ? ` and before ${recallNo(after.recall_id)} (v${after.version})` : ""}`;
}

function sparedRow(ctx) {
  const { part } = ctx;
  const rows = [...part.spared, ...part.heldAtApproval, ...part.rejected];
  if (!rows.length) return "";
  const groups = new Map();
  for (const r of rows) groups.set(r.card.ticket, [...(groups.get(r.card.ticket) || []), r]);
  const hasAfter = rows.some((r) => r.card.after_recall);
  const split = outcomeSplit(part.spared);
  const why = [split.pass ? `${num(split.pass)} passed the YugabyteDB rerun` : "", split.na ? `${num(split.na)} had no applicable database test` : "", split.fail ? `${num(split.fail)} failed` : ""].filter(Boolean).join("; ");
  const atSubmit = `${part.heldAtApproval.length ? ` ${plural(part.heldAtApproval.length, "more was", "more were")} already held at submission.` : ""}${part.rejected.length ? ` ${plural(part.rejected.length, "was", "were")} rejected at submission.` : ""}`;
  return `<section class="spared">
    <div class="rowhead"><h2>Not newly held</h2><p><b>${num(part.spared.length)} ended approved.</b> ${why}.${atSubmit}</p></div>
    <div class="rail"><div class="minis">${[...groups]
      .map(([t, rs]) => `<div class="mgroup"><span>${esc(t)} · ${rs.length}</span><div class="mrow">${rs.map((r) => miniTag(r, ctx)).join("")}</div></div>`)
      .join("")}</div></div>
    <p class="minicap">${split.pass ? `<span><i class="pass"></i>passed the YugabyteDB rerun</span>` : ""}${split.na ? `<span><i class="na"></i>no applicable test, nothing rerun</span>` : ""}${hasAfter ? `<span><i class="after"></i>decided after a recall</span>` : ""}${part.heldAtApproval.map((r) => `<span>${ICON.warn} ${esc(submitLegend(ctx, r))}</span>`).join("")}${part.rejected.length ? `<span>${ICON.cross} rejected at submission, before any sweep</span>` : ""}</p>
  </section>`;
}

function firstHeldText(ctx) {
  const { part, recall, details } = ctx;
  const earlier = part.held.map((r) => firstHold(details.get(r.decision_id))).filter((f) => f && f.recall_id !== recall.recall_id);
  const first = earlier.length ? ctx.chain.find((c) => c.recall_id === earlier[0].recall_id) : null;
  return first ? `${plural(earlier.length, "was", "were")} first held ${utcClock(earlier[0].rerun_at)} UTC by recall ${recallNo(first.recall_id)} (v${first.version}, usage test only).` : "";
}

function heldNote(ctx) {
  const { part, recall, details } = ctx;
  const runs = part.held.map((r) => verificationFor(details.get(r.decision_id), recall.recall_id)?.ran_at).filter(Boolean).sort();
  const span = runs.length ? (utcClock(runs[0]) === utcClock(runs.at(-1)) ? `at ${utcClock(runs[0])} UTC` : `at ${utcClock(runs[0])}–${utcClock(runs.at(-1))} UTC`) : "";
  const pre = firstHeldText(ctx);
  const which = part.held.length === 1 ? "this hold" : `these ${num(part.held.length)} holds`;
  return `${pre ? `${pre} ` : ""}Recall ${recallNo(recall.recall_id)} (v${recall.version}) reran ${which} on YugabyteDB ${span}`.trim();
}

function heldSplit(ctx) {
  const { part, chain } = ctx;
  const late = part.held.filter((r) => r.card.after_recall).length;
  const first = `${recallNo(chain[0].recall_id)}<span class="wide"> (${utcDay(chain[0].recalled_at)} · ${utcClock(chain[0].recalled_at)} UTC)</span>`;
  if (!late) return `all decided before ${first}.`;
  const early = part.held.length - late;
  return `${early ? `${num(early)} decided before ${first}, ` : ""}<b>${num(late)} after ${early ? "it" : first} corrected the lesson.</b>`;
}

export function renderBoard(ctx) {
  const { part, recall, details } = ctx;
  const n = part.held.length;
  const cols = n <= 6 ? n : Math.ceil(n / 2);
  const items = part.held.map((r) => heldTag(r, details.get(r.decision_id), ctx));
  const rails = [];
  for (let k = 0; k < items.length; k += cols) rails.push(`<div class="rail"><div class="tags" style="--cols:${cols}">${items.slice(k, k + cols).join("")}</div></div>`);
  const who = [...new Set(part.held.map((r) => toolName(r.card.tool)))].join(" and ");
  return `${notice(ctx)}
  <div class="rowhead"><h2>On hold · ${esc(part.held[0]?.card.ticket || recall.lesson_key)}</h2><p>${n ? `<span class="wide">${plural(n, "approved decision")} from ${who} built on ${esc(recall.lesson_key)}: </span>${heldSplit(ctx)}` : `No approved decision is on hold for ${esc(recall.lesson_key)}.`}</p></div>
  <div class="rails">${rails.join("")}</div>
  ${fixStrip(ctx)}
  ${record(ctx)}
  ${sparedRow(ctx)}
  <div class="kicker">
    <small>Every card, hash and number here comes from the API: Meko <code>context_search</code> lineage, the AMP Postgres ledger and YugabyteDB reruns. Times are UTC.</small>
  </div>`;
}
