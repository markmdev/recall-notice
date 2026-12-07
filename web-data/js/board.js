import { esc, num, pct, plural, score3, shortHash, toolName, utc, utcClock } from "./fmt.js";
import { bestLineage, firstHold, hashChain, lessonRead, outcomeSplit, recallNo, recallsAround, relayCollision, scanDepth, tallyOf, verificationFor } from "./model.js";
import { collisionSVG, scanSVG } from "./viz.js";

export const ICON = {
  check: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.6"/></svg>`,
  arrow: `<svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 8l6-6M3.5 2H8v4.5"/></svg>`,
  warn: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M8 1.5l6.5 12h-13zM8 6.5v3.2M8 11.6v.4"/></svg>`,
  reset: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 8a5 5 0 1 0 1.6-3.7M3 2.5V5h2.5"/></svg>`,
  play: `<svg width="11" height="12" viewBox="0 0 11 12" fill="currentColor" aria-hidden="true"><path d="M0 0l11 6-11 6z"/></svg>`,
  agent: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2.5" y="4" width="11" height="9" rx="1.5"/><path d="M8 1.5V4M5.5 8.5h.01M10.5 8.5h.01"/></svg>`,
};

export const COPY = {
  "HOOK-58": { tab: () => "Relays now compete", headline: () => "relays now compete." },
  "PAGE-9": {
    tab: (ctx) => (ctx.scan ? `Cursor scans ${num(ctx.scan.candidate.rows)} rows` : "Cursor no longer bounded"),
    headline: (ctx) => (ctx.scan ? `a 500-row page now scans ${num(ctx.scan.candidate.rows)} rows.` : "the cursor no longer stops."),
  },
};

export function recallTab(recall, ctx) {
  const copy = COPY[recall.lesson_key];
  return copy ? copy.tab(ctx) : recall.reason;
}

const reasonText = (r) => r.reason.replace(/^v\d+ amendment:\s*/i, "");

const falseHolds = (part) => part.rows.filter((r) => r.old_verdict === "approve" && r.new_verdict === "hold" && r.outcome !== "fail").length;

export function arrivedAfter(ctx, card) {
  return recallsAround(ctx.chain, card.decided_at).before;
}

export function tallyBlock(ctx, t) {
  const { recall } = ctx;
  const late = ctx.part.arrivals[0] ? arrivedAfter(ctx, ctx.part.arrivals[0].card) : null;
  const terms = [
    `${num(t.hold)} recall ${t.hold === 1 ? "hold" : "holds"}`,
    t.pending ? `${num(t.pending)} still to arrive${late ? ` (decided after ${recallNo(late.recall_id)})` : ""}` : "",
    `${num(t.kept)} ended approved`,
    t.submit ? `${num(t.submit)} held at submission` : "",
  ].filter(Boolean);
  return `<div class="tally" data-total="${t.total}">
      <div class="h"><b data-count="hold">${t.hold}</b><span>on hold</span></div>
      ${t.pending ? `<div class="p"><b data-count="pending">${t.pending}</b><span>to arrive</span></div>` : ""}
      <div class="g"><b data-count="kept">${t.kept}</b><span>ended approved</span></div>
      ${t.submit ? `<div class="at"><b data-count="submit">${t.submit}</b><span>held at submit</span></div>` : ""}
      <div><b data-count="false">${falseHolds(ctx.part)}</b><span>false holds</span></div>
    </div>
    <p class="sum" data-sum>${terms.join(" + ")} = <b>${num(t.total)}</b> decisions in the ${recallNo(recall.recall_id)} sweep.</p>`;
}

function notice(ctx, tally) {
  const { recall, chain, lesson, precision, part } = ctx;
  const hashes = hashChain(chain);
  const first = chain[0];
  const copy = COPY[recall.lesson_key];
  const headline = copy ? copy.headline(ctx) : esc(reasonText(recall));
  const chainHtml = hashes
    .map((h, i) => {
      const cls = i === 0 ? "seen" : i === hashes.length - 1 ? "now later" : "seen later";
      return `${i ? `<span class="arr later">→</span>` : ""}<code class="${cls}">${shortHash(h)}</code>`;
    })
    .join("");
  return `
  <section class="notice" aria-live="polite">
    <div class="band">
      <div class="row"><span>Team lesson ${esc(recall.lesson_key)} · in force</span><span class="opt">written by ${esc(lesson.author_agent)}</span></div>
      <div class="row red"><span><b>Recall notice</b>&nbsp; No. ${String(recall.recall_id).padStart(3, "0")}</span><span>Issued ${utc(recall.recalled_at, { year: true })}<span class="opt"> · by ${esc(recall.recalled_by || "maintainer")}</span></span></div>
    </div>
    <div class="nbody">
      <div class="nleft">
        <div class="swap">
          <div class="pre">
            <h1>${esc(recall.lesson_key)}: <span class="lt">${esc(lesson.title)}.</span></h1>
            <p class="sub">${esc(lesson.premise)} <b>${num(precision?.decisions_retrieved ?? part.rows.length)}</b> agent decisions read it from Meko.</p>
          </div>
          <div class="post">
            <h1>${esc(recall.lesson_key)} recalled: <em>${headline}</em></h1>
            <p class="sub">${esc(first.reason)}. <s>${esc(lesson.premise)}</s> These were already approved.</p>
          </div>
        </div>
        <div class="swap">
          <div class="pre"><button class="issue" data-act="issue">${ICON.warn}Issue recall: ${esc(recall.lesson_key)} v${recall.version}</button></div>
          <div class="post">
            <div class="tallybox">${tallyBlock(ctx, tally)}</div>
            <p class="note">A hold needs a failing YugabyteDB rerun. The usage test flagged ${num(recall.sweep.relied)} as built on the premise. Holding everything that retrieved it: ${pct(precision?.retrieval_precision)} precision. <a href="/results" data-nav="/results">See the receipts</a></p>
          </div>
        </div>
      </div>
      <dl class="fields">
        <dt>Lesson</dt><dd><b>${esc(recall.lesson_key)}</b><span class="status pre">In force</span><span class="status post">Recalled</span> ${esc(lesson.title)}</dd>
        <dt>Memory</dt><dd><code>${shortHash(lesson.meko_memory_id)}</code> <small>one id, hash</small> <span class="chain">${chainHtml}</span></dd>
        <dt class="pre-only">Written by</dt><dd class="pre-only"><code>${esc(lesson.author_agent)}</code> <small>approved by ${esc(lesson.approved_by || "—")}</small></dd>
        ${chain.length > 1 ? `<dt class="post-only">Amended</dt><dd class="post-only">v${recall.version} · ${utcClock(recall.recalled_at)} UTC · ${esc(reasonText(recall))}</dd>` : ""}
        <dt class="post-only">Knowledge</dt><dd class="post-only">doc <code>${shortHash(recall.kb_document_id)}</code> <small>${plural(recall.kb_chunks ?? 0, "chunk")}${recall.superseded_kb_document_id ? ` · replaced <code>${shortHash(recall.superseded_kb_document_id)}</code>` : ""}</small></dd>
        <dt class="post-only">Trace</dt><dd class="post-only">message <code>${shortHash(recall.trace_message_id)}</code> <small>appended to conversation <code>${shortHash(lesson.trace_conversation_id)}</code></small></dd>
        <dt>Evidence</dt><dd>artifact <code>${shortHash(lesson.artifact_sha256)}</code> <small>sha-256 of the measurement behind the lesson</small></dd>
      </dl>
    </div>
  </section>`;
}

function vizBlock(ctx, detail, { baseline = false } = {}) {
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
    const before = baseline && ctx.scan ? { candidate: ctx.scan.candidate, reference: scan.candidate } : scan;
    return {
      html: `<span class="viz">${scanSVG(before)}<span class="lbl"><span class="r">${baseline ? "before: " : ""}${plural(before.candidate.requests, "request")}</span><span class="g">${baseline ? "now" : "seek"}: ${num(before.reference.rows)} rows</span></span></span>`,
      big: `${num(scan.candidate.rows)}<small>rows at depth ${num(scan.depth)}</small>`,
    };
  }
  return { html: "", big: "" };
}

export function fixLine(ctx) {
  const f = ctx.fix;
  if (!f) return "";
  const c = relayCollision(f.verification);
  if (c) return `Lease ${esc(c.lease)} · <b>0 duplicates</b>`;
  const s = scanDepth(f.verification);
  if (s) return `Bounded seek · <b>${num(s.candidate.rows)} rows, ${plural(s.candidate.requests, "request")}</b>`;
  return "";
}

function readLine(card, detail, key, current, late) {
  const r = lessonRead(card, key);
  const lin = bestLineage(detail, key);
  const rank = r?.best_rank ?? lin.memory?.rank;
  const hash = shortHash(r?.memory_hash || lin.memory?.memory_hash);
  if (late || r?.read_corrected) {
    return `<span class="read">read <b>corrected</b> · rank <b>${rank}</b><br>hash <span class="cur">${hash}</span>${lin.kb ? ` · rerank ${score3(lin.kb.score)}` : ""}</span>`;
  }
  return `<span class="read">read ${esc(key)} · rank <b>${rank}</b><br>hash ${hash}${current && current !== r?.memory_hash ? ` · now ${shortHash(current)}` : ""}</span>`;
}

const arrivalFlag = (ctx, card, cls = "") => {
  const r = arrivedAfter(ctx, card);
  return `<span class="flag${cls}">${r ? `After ${recallNo(r.recall_id)} · v${r.version}` : "Arrived after the recall"}</span>`;
};

function holdFace(row, detail, ctx, { late = false } = {}) {
  const card = row.card;
  const viz = vizBlock(ctx, detail);
  const fix = fixLine(ctx);
  return `<span class="face hd">${late ? arrivalFlag(ctx, card) : ""}<span class="eye"></span>
    <span class="open"><span>Trace</span>${ICON.arrow}</span>
    <span class="state">Hold</span>
    <span class="tk">${esc(card.ticket)}</span>
    <span class="who"><b>${toolName(card.tool)}</b> · ${utc(card.decided_at)}</span>
    ${readLine(card, detail, ctx.recall.lesson_key, ctx.lesson.memory_hash, late)}
    ${viz.html}
    <span class="big">${viz.big}</span>
    ${fix ? `<span class="stub"><span class="k">${ICON.check}Tested fix</span><p>${fix}</p></span>` : ""}
  </span>`;
}

function okFace(row, detail, ctx) {
  const card = row.card;
  return `<span class="face ok"><span class="eye"></span><span class="open"><span>Trace</span>${ICON.arrow}</span>
    <span class="state">Approved</span>
    <span class="tk">${esc(card.ticket)}</span>
    <span class="who"><b>${toolName(card.tool)}</b> · ${utc(card.decided_at)}</span>
    ${readLine(card, detail, ctx.recall.lesson_key, null, false)}
    <span class="rule"></span>
    <span class="okbody">Built on ${esc(ctx.recall.lesson_key)} and passed the approval check. Approved on the release board.</span>
    <span class="okfoot">Lesson approved by ${esc(ctx.lesson.approved_by || "its maintainer")}.<br>${esc(ctx.recall.lesson_key)} still in force.</span>
  </span>`;
}

function arrivalOkFace(row, detail, ctx) {
  const card = row.card;
  const viz = vizBlock(ctx, detail, { baseline: true });
  return `<span class="face ok">${arrivalFlag(ctx, card, " g")}<span class="eye"></span><span class="open"><span>Trace</span>${ICON.arrow}</span>
    <span class="state">Approved</span>
    <span class="tk">${esc(card.ticket)}</span>
    <span class="who"><b>${toolName(card.tool)}</b> · ${utc(card.decided_at)}</span>
    ${readLine(card, detail, ctx.recall.lesson_key, null, true)}
    ${viz.html}
    <span class="big">${viz.big}</span>
    <span class="okfoot" style="margin-top:6px">Passed the same rerun on YugabyteDB.</span>
  </span>`;
}

const ariaFor = (row, verdict) => `${row.card.ticket}, ${toolName(row.card.tool)}, ${verdict}: open trace`;

export function heldTag(row, detail, ctx, i) {
  return `<div class="slot"><button class="tag flip" style="--i:${i}" data-card="${esc(row.decision_id)}" aria-label="${esc(ariaFor(row, "on hold"))}">
    <span class="tin">${okFace(row, detail, ctx)}${holdFace(row, detail, ctx)}</span></button></div>`;
}

export function arrivalTag(row, detail, ctx) {
  const held = row.new_verdict === "hold";
  const r = arrivedAfter(ctx, row.card);
  const after = r ? `decided after recall ${recallNo(r.recall_id)}` : "arrived after the recall";
  return `<button class="tag arrive" data-card="${esc(row.decision_id)}" aria-label="${esc(ariaFor(row, held ? `${after}, on hold` : `${after}, approved`))}"><span class="tin">${held ? holdFace(row, detail, ctx, { late: true }) : arrivalOkFace(row, detail, ctx)}</span></button>`;
}

function ghost(ctx, target) {
  const r = arrivedAfter(ctx, target.card);
  return `<div class="slot" data-arrival="${esc(target.decision_id)}"><div class="ghost"><span class="dot"></span><span class="cond">To arrive</span><p>${toolName(target.card.tool)} on ${esc(target.card.ticket)}${r ? `, decided after ${recallNo(r.recall_id)} (v${r.version}, ${utcClock(r.recalled_at)}&nbsp;UTC)` : ""}. In this sweep; Simulate brings it&nbsp;in.</p></div></div>`;
}

function miniTag(row, key) {
  const r = lessonRead(row.card, key);
  const grey = row.new_verdict !== "approve";
  const cls = ["mtag", row.card.after_recall ? "after" : "", grey ? "grey" : ""].join(" ");
  const label = `${row.card.ticket}, ${toolName(row.card.tool)}, ${grey ? "held at submission" : "ended approved"}: open trace`;
  return `<button class="${cls}" data-card="${esc(row.decision_id)}" aria-label="${esc(label)}" title="${esc(label)}">${grey ? ICON.warn : ICON.check}<b>${row.card.tool === "codex" ? "Codex" : "Claude"}</b><small>${r?.best_rank != null ? `rank ${r.best_rank}` : "—"}</small></button>`;
}

function submitLegend(ctx, row) {
  const { before, after } = recallsAround(ctx.chain, row.card.decided_at);
  if (!before) return "held at submission, before any recall";
  return `held at submission, after ${recallNo(before.recall_id)} (v${before.version})${after ? ` and before ${recallNo(after.recall_id)} (v${after.version})` : ""}`;
}

function sparedRow(ctx) {
  const { part, recall } = ctx;
  const rows = [...part.spared, ...part.heldAtApproval];
  if (!rows.length) return "";
  const groups = new Map();
  for (const r of rows) groups.set(r.card.ticket, [...(groups.get(r.card.ticket) || []), r]);
  const hasAfter = rows.some((r) => r.card.after_recall);
  const split = outcomeSplit(part.spared);
  const why = [split.pass ? `${num(split.pass)} passed the YugabyteDB rerun` : "", split.na ? `${num(split.na)} had no applicable database test` : "", split.fail ? `${num(split.fail)} failed` : ""].filter(Boolean).join("; ");
  const atSubmit = part.heldAtApproval.length ? ` ${plural(part.heldAtApproval.length, "more was", "more were")} already held at submission.` : "";
  return `<section class="spared">
    <div class="rowhead"><h2>Read ${esc(recall.lesson_key)}, didn’t build on it</h2><p class="cleared"><span class="before-t">${plural(rows.length, "more decision")} retrieved the lesson. Open any tag for its trace.</span><span class="after-t"><b>${num(part.spared.length)} ended approved.</b> ${why}.${atSubmit}</span></p></div>
    <div class="rail"><div class="minis">${[...groups]
      .map(([t, rs]) => `<div class="mgroup"><span>${esc(t)} · ${rs.length}</span><div class="mrow">${rs.map((r) => miniTag(r, recall.lesson_key)).join("")}</div></div>`)
      .join("")}</div></div>
    <p class="minicap"><span><i></i>approved before the recall, ended approved</span>${hasAfter ? `<span><i class="after"></i>decided after a recall, ended approved</span>` : ""}${part.heldAtApproval.map((r) => `<span>${ICON.warn} ${esc(submitLegend(ctx, r))}</span>`).join("")}</p>
  </section>`;
}

function heldNote(ctx) {
  const { part, recall, details } = ctx;
  const firsts = part.held.map((r) => firstHold(details.get(r.decision_id))).filter(Boolean);
  const earlier = firsts.filter((f) => f.recall_id !== recall.recall_id);
  const runs = part.held.map((r) => verificationFor(details.get(r.decision_id), recall.recall_id)?.ran_at).filter(Boolean).sort();
  const span = runs.length ? (utcClock(runs[0]) === utcClock(runs.at(-1)) ? `at ${utcClock(runs[0])} UTC` : `at ${utcClock(runs[0])}–${utcClock(runs.at(-1))} UTC`) : "";
  const first = earlier.length ? ctx.chain.find((c) => c.recall_id === earlier[0].recall_id) : null;
  const pre = first ? `First held ${utcClock(earlier[0].rerun_at)} UTC by recall ${recallNo(first.recall_id)} (v${first.version}, usage test only). ` : "";
  return `${pre}Recall ${recallNo(recall.recall_id)} (v${recall.version}) reran each on YugabyteDB ${span}`.trim();
}

export function renderBoard(ctx, tally = tallyOf(ctx.part, null)) {
  const { part, recall, details } = ctx;
  const slots = part.held.length + part.arrivals.length;
  const cols = slots <= 6 ? slots : Math.ceil(slots / 2);
  const items = [...part.held.map((r, i) => heldTag(r, details.get(r.decision_id), ctx, i)), ...part.arrivals.map((r) => ghost(ctx, r))];
  const rails = [];
  for (let k = 0; k < items.length; k += cols) rails.push(`<div class="rail"><div class="tags" style="--cols:${cols}">${items.slice(k, k + cols).join("")}</div></div>`);
  const who = [...new Set(part.held.map((r) => toolName(r.card.tool)))].join(" and ");
  return `${notice(ctx, tally)}
  <div class="rowhead"><h2>On hold · ${esc(part.held[0]?.card.ticket || recall.lesson_key)}</h2><p>${plural(part.held.length, "approved decision")} from ${who} built on ${esc(recall.lesson_key)}. ${heldNote(ctx)}${part.arrivals.length ? `; the last ${part.arrivals.length === 1 ? "slot waits" : `${part.arrivals.length} slots wait`} for runs decided after a recall` : ""}.</p></div>
  <div class="rails">${rails.join("")}</div>
  ${sparedRow(ctx)}
  <div class="kicker">
    <p>Fixing the memory fixes tomorrow. <b>Recall Notice fixes what was already approved, and catches the agent that ignores the fix.</b></p>
    <small>Every card, hash and number here comes from the API: Meko <code>context_search</code> lineage, the AMP Postgres ledger and YugabyteDB reruns. Times are UTC.</small>
  </div>`;
}
