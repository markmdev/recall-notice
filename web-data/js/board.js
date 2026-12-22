import { COMPARE_LABEL, esc, num, plural, score3, shortHash, toolName, utc, utcClock, utcDay } from "./fmt.js";
import { OUTCOME, baselineOf, baselineText, boardPath, evidenceFor, firstHold, hashChain, ledgerOf, lessonSeen, outcomeSplit, recallNo, recallsAround, relayCollision, scanDepth, verificationFor } from "./model.js";

export { renderCheck, bindCheck } from "./check.js";

export const ICON = {
  check: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.6"/></svg>`,
  arrow: `<svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 8l6-6M3.5 2H8v4.5"/></svg>`,
  warn: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M8 1.5l6.5 12h-13zM8 6.5v3.2M8 11.6v.4"/></svg>`,
  dash: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M5.5 8h5"/></svg>`,
  agent: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2.5" y="4" width="11" height="9" rx="1.5"/><path d="M8 1.5V4M5.5 8.5h.01M10.5 8.5h.01"/></svg>`,
  cross: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
  link: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6.5 9.5a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2l-.9.9M9.5 6.5a3 3 0 0 0-4.2 0L3 8.8A3 3 0 0 0 7.2 13l.9-.9"/></svg>`,
  chevron: `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 1.8 6.8 5 3.5 8.2"/></svg>`,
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

const decidedAround = (ctx, card) => recallsAround(ctx.chain, card.decided_at);

export function sweepCounts(recall) {
  const s = recall.sweep;
  const passed = s.verified_on_database ? s.retrieved - s.verifier_fail - s.not_applicable : 0;
  return { hold: s.held, passed, untested: s.retrieved - s.held - passed };
}

const COUNT_WORDS = ["hold", "passed", "untested"];

const newestFirst = (recalls) => [...recalls].sort((a, b) => b.recall_id - a.recall_id);

const recallTitle = (ctx, recall) => recallTab(recall, evidenceFor(ctx.results, recall.lesson_key).scan);

function railItem(ctx, recall) {
  const title = recallTitle(ctx, recall);
  const no = recallNo(recall.recall_id);
  const [prefix, serial] = no.split(" ");
  const n = sweepCounts(recall);
  const label = `${no}, ${recall.lesson_key}, ${title}: ${COUNT_WORDS.map((w) => `${num(n[w])} ${w}`).join(", ")}`;
  return `<li><button type="button" class="rx-item" data-recall="${recall.recall_id}"${recall === ctx.recall ? ' aria-current="true"' : ""} aria-label="${esc(label)}" title="${esc(`${no} · ${recall.lesson_key} · ${title}`)}">
      <span class="rx-name"><b>${esc(recall.lesson_key)}</b> · ${esc(title)}</span>
      <span class="rx-meta"><span class="rx-no"><span>${prefix} </span>${serial}</span><time datetime="${esc(recall.recalled_at)}">${utcDay(recall.recalled_at)} ${utcClock(recall.recalled_at)} UTC</time></span>
      <span class="rx-counts">${COUNT_WORDS.map((w) => `<span class="${w}${n[w] ? "" : " zero"}"><i class="rx-dot ${w}"></i><b>${num(n[w])}</b><span> ${w}</span></span>`).join("")}</span>
    </button></li>`;
}

function rail(ctx) {
  const recalls = newestFirst(ctx.recalls);
  const options = recalls
    .map((r) => `<option value="${r.recall_id}"${r === ctx.recall ? " selected" : ""}>${esc(`${recallNo(r.recall_id)} · ${r.lesson_key} · ${recallTitle(ctx, r)}`)}</option>`)
    .join("");
  return `<nav class="rx-side" aria-label="Recalls">
    <label class="rx-pick"><span>Recall</span><select>${options}</select></label>
    <ul class="rx-list">${recalls.map((r) => railItem(ctx, r)).join("")}</ul>
  </nav>`;
}

function head(ctx) {
  const { recall, scan, part } = ctx;
  const headline = scan ? `a ${num(scan.page)}-row page now scans ${num(scan.candidate.rows)} rows` : reasonText(recall);
  const prev = earlierRecalls(ctx).at(-1);
  const amends = prev ? ` Amends ${recallNo(prev.recall_id)} (v${prev.version}, ${utcClock(prev.recalled_at)} UTC).` : "";
  return `<header class="rx-head">
      <h3>${esc(recall.lesson_key)} recalled: ${esc(sentence(headline))}</h3>
      <p class="rx-total" data-total="${part.rows.length}"><b>${num(part.rows.length)}</b> ${part.rows.length === 1 ? "decision" : "decisions"} swept</p>
      <p class="rx-sub">${esc(sentence(scan ? recall.reason : recall.premise_change))}${amends}</p>
    </header>`;
}

function fixLine(ctx) {
  const f = ctx.fix;
  if (!f) return "";
  const c = relayCollision(f.verification);
  if (c) return `Lease ${esc(c.lease)} (busy-skip tx) · <b>0 duplicates</b>`;
  const s = scanDepth(f.verification);
  if (s) return `Bounded seek · <b>${num(s.candidate.rows)} rows, ${plural(s.candidate.requests, "request")}</b>`;
  return "";
}

function fixBar(ctx) {
  const line = fixLine(ctx);
  const ticket = ctx.part.held[0]?.card.ticket;
  if (!line || !ticket) return "";
  const f = ctx.fix.card;
  return `<div class="rx-fix">
      <span class="rx-fix-k">${ICON.check}Tested fix</span>
      <span class="rx-fix-t"><span>${line}</span><small>${toolName(f.tool)} on ${esc(f.ticket)}, ${lessonSeen(ctx.fix.detail, ctx).corrected ? "after reading the corrected lesson" : "decided after the recall"}</small></span>
      <a class="btn rx-compare" href="${esc(boardPath(ctx.recalls, { recall: ctx.recall, hold: ticket }))}" data-hold="${esc(ticket)}">${COMPARE_LABEL}${ICON.arrow}</a>
    </div>`;
}

function heldSplit(ctx) {
  const { part, chain } = ctx;
  const late = part.held.filter((r) => r.card.after_recall).length;
  const first = `${recallNo(chain[0].recall_id)}<span class="wide"> (${utcDay(chain[0].recalled_at)} · ${utcClock(chain[0].recalled_at)} UTC)</span>`;
  if (!late) return `all decided before ${first}.`;
  const early = part.held.length - late;
  return `${early ? `${num(early)} decided before ${first}, ` : ""}<b>${num(late)} after ${early ? "it" : first} corrected the lesson.</b>`;
}

function submitLegend(ctx, row) {
  const { before, after } = decidedAround(ctx, row.card);
  if (!before) return "before any recall";
  return `after ${recallNo(before.recall_id)} (v${before.version})${after ? ` and before ${recallNo(after.recall_id)} (v${after.version})` : ""}`;
}

const sharedLegend = (ctx, rows) => {
  const said = [...new Set(rows.map((r) => submitLegend(ctx, r)))];
  return said.length === 1 ? said[0] : "";
};

const heldBy = (ctx, rows) => `${plural(rows.length, "approved decision")} from ${[...new Set(rows.map((r) => toolName(r.card.tool)))].join(" and ")} built on ${ctx.recall.lesson_key}`;

const GROUPS = [
  { id: "hold", kinds: ["hold", "late"], name: "Hold", word: "Hold", says: () => "on hold", note: heldSplit, list: heldBy },
  { id: "pass", kinds: ["pass"], name: "Passed the rerun", word: "Passed", says: () => "ended approved, passed the YugabyteDB rerun", note: () => "ended approved" },
  { id: "na", kinds: ["na"], name: "No applicable test", word: "Untested", says: () => "ended approved, no applicable test", note: () => "ended approved, nothing rerun" },
  { id: "submit", kinds: ["submit"], name: "Held at submission", word: "Held", says: (ctx, row) => `held at submission, ${submitLegend(ctx, row)}`, note: sharedLegend },
  { id: "reject", kinds: ["reject"], name: "Rejected at submission", word: "Rejected", says: () => "rejected at submission", note: () => "before any sweep" },
];

export function decisionGroups(ctx) {
  const ledger = ledgerOf(ctx, ctx.part.rows);
  return GROUPS.map((g) => ({ ...g, rows: ledger.filter((l) => g.kinds.includes(l.kind)).flatMap((l) => l.rows) })).filter((g) => g.rows.length);
}

function readCell(seen) {
  const { memory, kb, hash, version, corrected } = seen;
  if (memory) return `<span class="rx-v${corrected ? " cur" : ""}">${version == null ? "—" : `v${version}`}</span><span class="rx-h">${shortHash(hash)}</span><span class="rx-r">rank ${memory.rank}</span>`;
  if (kb) return `<span class="rx-v">kb</span><span class="rx-h">${shortHash(kb.item_id)}</span><span class="rx-r">rank ${kb.rank}</span>`;
  return `<span class="rx-v">—</span>`;
}

function testCell(ctx, group, row, detail) {
  if (row.outcome === "not_applicable") return `<span class="rx-none">${group.id === "hold" ? "Usage test only" : OUTCOME.not_applicable}</span>`;
  const v = verificationFor(detail, ctx.recall.recall_id);
  const collision = relayCollision(v);
  if (collision) return `<b>${num(collision.dup)} of ${num(collision.sent)}</b> sends duplicated`;
  const scan = scanDepth(v);
  if (scan) return `<b>${num(scan.candidate.rows)}</b> rows scanned`;
  return esc(OUTCOME[row.outcome]);
}

function rowLabel(ctx, group, row, seen) {
  const { card } = row;
  const who = `${card.ticket}, ${toolName(card.tool)}`;
  const via = !seen.memory && seen.kb ? `, matched through a knowledge chunk, rerank ${score3(seen.kb.score)}` : "";
  if (group.id === "hold") {
    const { before, after } = decidedAround(ctx, card);
    return `${who}, on hold, decided ${utc(card.decided_at, { seconds: true })}, ${before ? "after" : "before"} recall ${recallNo((before || after).recall_id)}${via}: open trace`;
  }
  return `${who}, ${group.says(ctx, row)}${card.after_recall && group.id !== "submit" ? ", decided after a recall" : ""}${via}: open trace`;
}

function decisionRow(ctx, group, row) {
  const { card } = row;
  const detail = ctx.details.get(row.decision_id);
  const seen = lessonSeen(detail, ctx);
  const fix = row.decision_id === ctx.fix?.card.decision_id;
  const flag = group.id === "hold" && seen.corrected ? `<span class="rx-flag">read the fix</span>` : fix ? `<span class="rx-flag fix">tested fix</span>` : "";
  return `<li><a class="rx-row" href="${esc(boardPath(ctx.recalls, { recall: ctx.recall, open: row.decision_id }))}" data-card="${esc(row.decision_id)}"${card.after_recall ? " data-after" : ""}${fix ? " data-fix" : ""} aria-label="${esc(rowLabel(ctx, group, row, seen))}">
        <span class="rx-c st"><i class="rx-dot ${group.id}"></i>${group.word}</span>
        <span class="rx-c tk" title="${esc(card.ticket)}">${esc(card.ticket)}</span>
        <span class="rx-c ag">${esc(toolName(card.tool))}</span>
        <time class="rx-c at" datetime="${esc(card.decided_at)}">${utcDay(card.decided_at)} ${utcClock(card.decided_at, true)}</time>
        <span class="rx-c rd">${readCell(seen)}</span>
        <span class="rx-c fl">${flag}</span>
        <span class="rx-c db">${testCell(ctx, group, row, detail)}</span>
      </a></li>`;
}

function decisionGroup(ctx, group) {
  const note = group.note(ctx, group.rows);
  return `<details class="rx-group" data-group="${group.id}"${group.id === "hold" ? " open" : ""}>
      <summary>${ICON.chevron}<span class="rx-gname">${group.name} · <b data-count="${group.id}">${num(group.rows.length)}</b></span>${note ? `<span class="rx-gnote">${note}</span>` : ""}</summary>
      <ul${group.list ? ` aria-label="${esc(group.list(ctx, group.rows))}"` : ""}>${group.rows.map((r) => decisionRow(ctx, group, r)).join("")}</ul>
    </details>`;
}

function decisions(ctx) {
  const { recall, part } = ctx;
  if (!part.rows.length) return `<p class="rx-empty">No decision has retrieved ${esc(recall.lesson_key)} yet, so ${recallNo(recall.recall_id)} has swept nothing.</p>`;
  return `<div class="rx-table">
      <div class="rx-cols" aria-hidden="true"><span>Status</span><span>Ticket</span><span>Agent</span><span class="at">Decided (UTC)</span><span class="rd">Lesson read</span><span>Database test</span></div>
      ${part.held.length ? "" : `<p class="rx-empty">No approved decision is on hold for ${esc(recall.lesson_key)}.</p>`}
      ${decisionGroups(ctx).map((g) => decisionGroup(ctx, g)).join("")}
    </div>`;
}

function historyLine(ctx) {
  const prev = earlierRecalls(ctx);
  if (!prev.length) return "";
  const { recall, part } = ctx;
  const before = prev
    .map((r) => `${recallNo(r.recall_id)} (v${r.version}, ${utcClock(r.recalled_at)} UTC) ${r.sweep.verified_on_database ? `held ${num(r.sweep.held)} decisions after YugabyteDB reruns` : `first held ${num(r.sweep.held)} decisions on the usage test alone`}`)
    .join("; ");
  const split = outcomeSplit(part.rows);
  return `<p class="rx-hist">${before}; ${recallNo(recall.recall_id)} (v${recall.version}, ${utcClock(recall.recalled_at)} UTC) amended it — ${esc(reasonText(recall))} — swept all ${num(part.rows.length)} and reran ${num(split.fail + split.pass)} on YugabyteDB: ${num(split.fail)} failed, ${num(split.pass)} passed${split.na ? `; ${num(split.na)} had no applicable test` : ""}.</p>`;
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

function record(ctx) {
  const { recall, chain, lesson, part } = ctx;
  const n = unverifiedHolds(part);
  const hashes = hashChain(chain);
  const note = part.rows.length
    ? `${heldNote(ctx)}. A hold needs a failing YugabyteDB rerun: <b data-count="unverified">${n}</b> unverified holds, ${n ? "recall holds without a failing YugabyteDB rerun" : "every recall hold failed a YugabyteDB rerun"}. The usage test flagged ${num(recall.sweep.relied)} as built on the premise. Holding everything that retrieved it: ${baselineText(baselineOf(part.rows, recall))} precision.`
    : `No decision in the ledger retrieved ${esc(recall.lesson_key)}, so recall ${recallNo(recall.recall_id)} (v${recall.version}) reran nothing. A decision joins this sweep once an agent run retrieves the lesson.`;
  return `<details class="rx-rec"><summary>${ICON.chevron}<span>Recall record</span><small>How the sweep adds up, and where the lesson is stored</small></summary>
      <div class="rx-recbody">
        <div>
          ${historyLine(ctx)}
          <p class="rx-note">${note} <a href="/results" data-nav>See the receipts</a></p>
        </div>
        <dl class="rx-fields">
          <dt>Issued</dt><dd>${recallNo(recall.recall_id)} · ${utc(recall.recalled_at, { year: true })} <small>by ${esc(recall.recalled_by || "maintainer")}</small></dd>
          <dt>Lesson</dt><dd><b>${esc(recall.lesson_key)}</b> <span class="rx-status">recalled</span> · ${esc(lesson.title)}</dd>
          <dt>Written by</dt><dd><code>${esc(lesson.author_agent)}</code> <small>approved by ${esc(lesson.approved_by || "—")}</small></dd>
          ${chain.length > 1 ? `<dt>Amended</dt><dd>v${recall.version} · ${utcClock(recall.recalled_at)} UTC · ${esc(reasonText(recall))}</dd>` : ""}
          <dt>Meko memory</dt><dd><code>${shortHash(lesson.meko_memory_id)}</code> <span class="rx-chain">${hashes.map((h, i) => `${i ? `<span>→</span>` : ""}<code${i === hashes.length - 1 ? ' class="now"' : ""}>${shortHash(h)}</code>`).join("")}</span> <small>one id, corrected in place</small></dd>
          <dt>Knowledge</dt><dd>doc <code>${shortHash(recall.kb_document_id)}</code> <small>${plural(recall.kb_chunks ?? 0, "chunk")}${recall.superseded_kb_document_id ? ` · replaced <code>${shortHash(recall.superseded_kb_document_id)}</code>` : ""}</small></dd>
          <dt>Trace</dt><dd>message <code>${shortHash(recall.trace_message_id)}</code> <small>appended to conversation <code>${shortHash(lesson.trace_conversation_id)}</code></small></dd>
          <dt>Evidence</dt><dd>artifact <code>${shortHash(lesson.artifact_sha256)}</code> <small>sha-256 of the measurement behind the lesson</small></dd>
        </dl>
      </div></details>`;
}

export function renderRecalls(ctx) {
  const verified = ctx.recalls.filter((r) => r.sweep.verified_on_database).length;
  return `<section class="wrap rx" aria-labelledby="rx-title">
    <header class="rx-top"><h2 id="rx-title">Recalls</h2><p>${verified === ctx.recalls.length ? num(verified) : `${num(verified)} of ${num(ctx.recalls.length)}`} verified on YugabyteDB</p></header>
    <div class="rx-frame">
      ${rail(ctx)}
      <div class="rx-main">
        ${head(ctx)}
        ${fixBar(ctx)}
        ${decisions(ctx)}
        ${record(ctx)}
      </div>
    </div>
  </section>`;
}

const plainClick = (e) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

function markOpenRow(frame, pane) {
  const shown = !pane.hidden && pane.dataset.kind === "receipt" ? pane.dataset.shown : null;
  for (const row of frame.querySelectorAll(".rx-row[aria-current]")) {
    if (row.dataset.card !== shown) row.removeAttribute("aria-current");
  }
  if (shown == null) return;
  const row = frame.querySelector(`.rx-row[data-card="${CSS.escape(shown)}"]`);
  if (!row) return;
  row.setAttribute("aria-current", "true");
  row.closest("details").open = true;
}

function followPane(frame) {
  const pane = document.getElementById("pane");
  const watcher = new MutationObserver(() => {
    if (frame.isConnected) markOpenRow(frame, pane);
    else watcher.disconnect();
  });
  watcher.observe(pane, { attributes: true, attributeFilter: ["hidden", "data-shown", "data-kind"] });
  markOpenRow(frame, pane);
}

export function bindRecalls(root, ctx) {
  const frame = root.querySelector(".rx");
  const select = async (id, again) => {
    await ctx.selectRecall(Number(id));
    root.querySelector(again)?.focus({ preventScroll: true });
  };
  frame.addEventListener("click", (e) => {
    if (e.defaultPrevented || !plainClick(e)) return;
    const recall = e.target.closest("[data-recall]");
    const hold = e.target.closest("[data-hold]");
    const card = e.target.closest("[data-card]");
    if (!recall && !hold && !card) return;
    e.preventDefault();
    if (recall) select(recall.dataset.recall, `.rx-item[data-recall="${recall.dataset.recall}"]`);
    else if (hold) ctx.openCompare(hold.dataset.hold, hold);
    else ctx.openCard(card.dataset.card, card);
  });
  frame.addEventListener("keydown", (e) => {
    const row = e.target.closest(".rx-row, .rx-compare");
    if (!row || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === " ") {
      e.preventDefault();
      row.click();
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && row.matches(".rx-row")) {
      const rows = [...frame.querySelectorAll("details[open] .rx-row")];
      const next = rows[rows.indexOf(row) + (e.key === "ArrowDown" ? 1 : -1)];
      if (!next) return;
      e.preventDefault();
      next.focus();
    }
  });
  frame.querySelector(".rx-pick select").addEventListener("change", (e) => select(e.target.value, ".rx-pick select"));
  followPane(frame);
}
