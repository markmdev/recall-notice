import { esc, num, parseTime, pct, plural, prLink, score3, shortHash, toolName, utc, utcClock, utcDay } from "./fmt.js";
import { baselineOf, baselineText, firstHold, hashChain, ledgerOf, lessonSeen, outcomeSplit, recallNo, recallsAround, relayCollision, scanDepth, tallyOf, verificationFor } from "./model.js";
import { collisionSVG, ledgerKey, ledgerSVG, scanSVG } from "./viz.js";

export const ICON = {
  check: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.6"/></svg>`,
  arrow: `<svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 8l6-6M3.5 2H8v4.5"/></svg>`,
  warn: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M8 1.5l6.5 12h-13zM8 6.5v3.2M8 11.6v.4"/></svg>`,
  reset: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 8a5 5 0 1 0 1.6-3.7M3 2.5V5h2.5"/></svg>`,
  dash: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M5.5 8h5"/></svg>`,
  play: `<svg width="11" height="12" viewBox="0 0 11 12" fill="currentColor" aria-hidden="true"><path d="M0 0l11 6-11 6z"/></svg>`,
  agent: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2.5" y="4" width="11" height="9" rx="1.5"/><path d="M8 1.5V4M5.5 8.5h.01M10.5 8.5h.01"/></svg>`,
  more: `<svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="9" r="1.6"/><circle cx="9" cy="9" r="1.6"/><circle cx="14.5" cy="9" r="1.6"/></svg>`,
  cross: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
  link: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6.5 9.5a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2l-.9.9M9.5 6.5a3 3 0 0 0-4.2 0L3 8.8A3 3 0 0 0 7.2 13l.9-.9"/></svg>`,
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

const unverifiedHolds = (part) => part.rows.filter((r) => r.old_verdict === "approve" && r.new_verdict === "hold" && r.outcome !== "fail").length;

const at = (iso) => parseTime(iso)?.getTime() ?? 0;

export const decidedAfter = (recall, card) => at(card.decided_at) > at(recall.recalled_at);

const earlierRecalls = (ctx) => ctx.chain.filter((r) => r.recall_id < ctx.recall.recall_id);

export const baseline = (ctx) => baselineOf(ctx.part.rows, ctx.recall);

export function historyLine(ctx) {
  const prev = earlierRecalls(ctx);
  if (!prev.length) return "";
  const { recall, part } = ctx;
  const before = prev
    .map((r) => `${recallNo(r.recall_id)} (v${r.version}, ${utcClock(r.recalled_at)} UTC) ${r.sweep.verified_on_database ? `held ${num(r.sweep.held)} decisions after YugabyteDB reruns` : `first held ${num(r.sweep.held)} decisions on the usage test alone`}`)
    .join("; ");
  const head = `${recallNo(recall.recall_id)} (v${recall.version}, ${utcClock(recall.recalled_at)} UTC)`;
  const split = outcomeSplit(part.rows);
  const swept = num(part.rows.length);
  const tested = num(split.fail + split.pass);
  return `<p class="hist"><span class="ph-pre">${before}. Next: ${head} amends it — ${esc(reasonText(recall))} — sweeps all ${swept} and reruns ${tested} on YugabyteDB${split.na ? `; ${num(split.na)} have no applicable test` : ""}.</span><span class="ph-post">${before}; ${head} amended it — ${esc(reasonText(recall))} — swept all ${swept} and reran ${tested} on YugabyteDB: ${num(split.fail)} failed, ${num(split.pass)} passed${split.na ? `; ${num(split.na)} had no applicable test` : ""}.</span></p>`;
}

const prChip = (card) => {
  const pr = prLink(card.pr_url);
  return pr ? `<span class="prchip">${esc(pr.label)} ${ICON.arrow}</span>` : "";
};

export function arrivedAfter(ctx, card) {
  return recallsAround(ctx.chain, card.decided_at).before;
}

const LEDGER_WORDS = {
  hold: (n) => `${num(n)} first ${n === 1 ? "hold" : "holds"}`,
  late: (n, after) => `${num(n)} held after ${after}`,
  pending: (n) => `${num(n)} to arrive`,
  pass: (n) => `${num(n)} passed the rerun`,
  na: (n) => `${num(n)} no applicable test`,
  submit: (n) => `${num(n)} held at submit`,
};

const LEDGER_JOIN = { late: " + ", pending: " + ", na: " + " };

function ledgerParts(ctx, groups) {
  const late = ctx.part.arrivals[0] ? arrivedAfter(ctx, ctx.part.arrivals[0].card) : null;
  const after = late ? recallNo(late.recall_id) : "a recall";
  return groups.map((g, i) => ({ kind: g.kind, join: i ? LEDGER_JOIN[g.kind] || " · " : "", words: LEDGER_WORDS[g.kind](g.rows.length, after) }));
}

export const ledgerLegend = (ctx, groups) => ledgerParts(ctx, groups).map((p) => `${p.join}<span class="lk">${ledgerKey(p.kind)}${p.words}</span>`).join("");

export const ledgerLabel = (ctx, groups) => ledgerParts(ctx, groups).map((p) => p.join + p.words).join("");

export function tallyBlock(ctx, t) {
  const { recall, part } = ctx;
  const groups = ledgerOf(ctx, part.rows, !t.pending);
  return `<div class="tally" data-total="${t.total}">
      <div class="h"><b data-count="hold">${t.hold}</b><span>on hold</span></div>
      ${t.pending ? `<div class="p"><b data-count="pending">${t.pending}</b><span>to arrive</span></div>` : ""}
      <div class="g"><b data-count="kept">${t.kept}</b><span>ended approved</span></div>
      ${t.submit ? `<div class="at"><b data-count="submit">${t.submit}</b><span>held at submit</span></div>` : ""}
    </div>
    ${ledgerSVG(groups, { fixId: ctx.fix?.card.decision_id, label: `${ledgerLabel(ctx, groups)} = ${num(t.total)} decisions in the ${recallNo(recall.recall_id)} sweep` })}
    <p class="sum" data-sum>${ledgerLegend(ctx, groups)} = <b>${num(t.total)}</b> decisions<span class="wide"> in the ${recallNo(recall.recall_id)} sweep</span>.</p>`;
}

function memoryLine(ctx) {
  const { recall, chain, lesson } = ctx;
  const hashes = hashChain(chain);
  const inForce = Math.max(0, hashes.indexOf(recall.memory_hash_before));
  const chainHtml = hashes
    .map((h, i) => {
      const cls = i < inForce ? "old" : i === inForce ? "seen" : i === hashes.length - 1 ? "now later" : "seen later";
      return `${i ? `<span class="arr${i > inForce ? " later" : ""}">→</span>` : ""}<code class="${cls}">${shortHash(h)}</code>`;
    })
    .join("");
  return `<p class="ev"><span class="k">Meko memory</span> <code class="wide">${shortHash(lesson.meko_memory_id)}</code> <span class="chain">${chainHtml}</span> <small class="wide">one id, corrected in place</small></p>`;
}

function notice(ctx, tally) {
  const { recall, chain, lesson } = ctx;
  const first = chain[0];
  const copy = COPY[recall.lesson_key];
  const headline = copy ? copy.headline(ctx) : esc(reasonText(recall));
  const prev = earlierRecalls(ctx).at(-1);
  const b = baseline(ctx);
  const late = b.swept - b.pre;
  const readBy = `<b>${num(b.pre)}</b> agent decisions had read it by ${utcClock(recall.recalled_at)} UTC${late ? `; ${num(late)} more, decided after the recall, join its sweep` : ""}.`;
  const preSub = prev ? `<s>${esc(lesson.premise)}</s> v${prev.version} (${recallNo(prev.recall_id)}, ${utcClock(prev.recalled_at)} UTC) is in force.` : esc(lesson.premise);
  return `
  <section class="notice" aria-live="polite">
    <div class="band">
      <div class="row"><span>Team lesson ${esc(recall.lesson_key)} · in force</span><span class="opt">written by ${esc(lesson.author_agent)}</span></div>
      <div class="row red"><span><b>Recall notice</b>&nbsp; No. ${String(recall.recall_id).padStart(3, "0")}</span><span><span class="opt">Issued </span>${utc(recall.recalled_at, { year: true })}<span class="opt"> · by ${esc(recall.recalled_by || "maintainer")}</span></span></div>
    </div>
    <div class="nbody">
      <div class="nleft">
        <div class="swap">
          <div class="pre">
            <h1>${esc(recall.lesson_key)}: <span class="lt">${esc(lesson.title)}.</span></h1>
            <p class="sub">${preSub}</p>
          </div>
          <div class="post">
            <h1>${esc(recall.lesson_key)} recalled: <em>${headline}</em></h1>
            <p class="sub">${esc(first.reason)}. <s>${esc(lesson.premise)}</s> These were already approved.</p>
          </div>
        </div>
        ${memoryLine(ctx)}
      </div>
      <div class="nright swap">
        <div class="pre"><button class="issue" data-act="issue">${ICON.warn}Issue recall: ${esc(recall.lesson_key)} v${recall.version}</button><p class="readby">${readBy}</p></div>
        <div class="post"><div class="tallybox">${tallyBlock(ctx, tally)}</div></div>
      </div>
    </div>
  </section>`;
}

function record(ctx) {
  const { recall, chain, lesson, part } = ctx;
  const n = unverifiedHolds(part);
  const b = baseline(ctx);
  return `<details class="rec"><summary><span>Recall record</span><small>how the sweep adds up · memory, knowledge, trace</small></summary>
    <div class="recbody">
      <div class="recleft">
        ${historyLine(ctx)}
        <p class="note"><span class="ph-post">${heldNote(ctx)}. </span>A hold needs a failing YugabyteDB rerun: <b data-count="unverified">${n}</b> unverified holds, ${n ? "recall holds without a failing YugabyteDB rerun" : "every recall hold failed a YugabyteDB rerun"}. The usage test flagged ${num(recall.sweep.relied)} as built on the premise. Holding everything that retrieved it: ${baselineText(b)} precision. <a href="/results" data-nav="/results">See the receipts</a></p>
      </div>
      <dl class="fields">
        <dt>Lesson</dt><dd><b>${esc(recall.lesson_key)}</b> <span class="status pre">in force</span><span class="status post">recalled</span> · ${esc(lesson.title)}</dd>
        <dt>Written by</dt><dd><code>${esc(lesson.author_agent)}</code> <small>approved by ${esc(lesson.approved_by || "—")}</small></dd>
        ${chain.length > 1 ? `<dt class="post-only">Amended</dt><dd class="post-only">v${recall.version} · ${utcClock(recall.recalled_at)} UTC · ${esc(reasonText(recall))}</dd>` : ""}
        <dt class="post-only">Knowledge</dt><dd class="post-only">doc <code>${shortHash(recall.kb_document_id)}</code> <small>${plural(recall.kb_chunks ?? 0, "chunk")}${recall.superseded_kb_document_id ? ` · replaced <code>${shortHash(recall.superseded_kb_document_id)}</code>` : ""}</small></dd>
        <dt class="post-only">Trace</dt><dd class="post-only">message <code>${shortHash(recall.trace_message_id)}</code> <small>appended to conversation <code>${shortHash(lesson.trace_conversation_id)}</code></small></dd>
        <dt>Evidence</dt><dd>artifact <code>${shortHash(lesson.artifact_sha256)}</code> <small>sha-256 of the measurement behind the lesson</small></dd>
      </dl>
    </div></details>`;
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
  if (c) return `Lease ${esc(c.lease)} (busy-skip tx) · <b>0 duplicates</b>`;
  const s = scanDepth(f.verification);
  if (s) return `Bounded seek · <b>${num(s.candidate.rows)} rows, ${plural(s.candidate.requests, "request")}</b>`;
  return "";
}

function readLine(detail, ctx, { strike = false } = {}) {
  const { memory, kb, hash, version, corrected } = lessonSeen(detail, ctx);
  const ver = version == null ? esc(ctx.recall.lesson_key) : `v${version}`;
  if (corrected) {
    return `<span class="read">read <b>corrected ${ver}</b> · rank <b>${memory.rank}</b><br><span class="cur">${shortHash(hash)}</span>${kb ? ` · rerank ${score3(kb.score)}` : ""}</span>`;
  }
  return `<span class="read">read <b>${ver}</b> ${strike && hash !== ctx.lesson.memory_hash ? `<s>${shortHash(hash)}</s>` : shortHash(hash)} · rank <b>${memory?.rank}</b></span>`;
}

const whoLine = (card) => `<span class="who"><b>${toolName(card.tool)}</b> · ${utcDay(card.decided_at)} · ${utcClock(card.decided_at)}<span class="wide"> UTC</span></span>`;

const arrivalFlag = (ctx, card, cls = "") => {
  const r = arrivedAfter(ctx, card);
  return `<span class="flag${cls}">${r ? `After ${recallNo(r.recall_id)} · v${r.version}` : "Arrived after the recall"}</span>`;
};

function holdFace(row, detail, ctx, { late = false } = {}) {
  const card = row.card;
  const viz = vizBlock(ctx, detail);
  return `<span class="face hd">${late ? arrivalFlag(ctx, card) : ""}<span class="eye"></span>
    <span class="open">${ICON.arrow}</span>
    <span class="state">Hold</span>
    <span class="tk">${esc(card.ticket)}</span>
    ${whoLine(card)}${prChip(card)}
    ${readLine(detail, ctx, { strike: true })}
    ${viz.html}
    <span class="big">${viz.big}</span>
  </span>`;
}

function okFace(row, detail, ctx) {
  const card = row.card;
  const first = firstHold(detail);
  const earlier = first && first.recall_id < ctx.recall.recall_id ? ctx.chain.find((r) => r.recall_id === first.recall_id) : null;
  const foot = earlier
    ? `Held ${utcClock(first.rerun_at)} UTC by ${recallNo(earlier.recall_id)} on the usage test alone.<br>${recallNo(ctx.recall.recall_id)} adds the database rerun.`
    : `Lesson approved by ${esc(ctx.lesson.approved_by || "its maintainer")}.<br>${esc(ctx.recall.lesson_key)} still in force.`;
  return `<span class="face ok"><span class="eye"></span><span class="open">${ICON.arrow}</span>
    <span class="state">Approved</span>
    <span class="tk">${esc(card.ticket)}</span>
    ${whoLine(card)}${prChip(card)}
    ${readLine(detail, ctx)}
    <span class="rule"></span>
    <span class="okbody">Built on ${esc(ctx.recall.lesson_key)} and passed the approval check.</span>
    <span class="okfoot">${foot}</span>
  </span>`;
}

function arrivalOkFace(row, detail, ctx) {
  const card = row.card;
  const viz = vizBlock(ctx, detail, { baseline: true });
  return `<span class="face ok">${arrivalFlag(ctx, card, " g")}<span class="eye"></span><span class="open">${ICON.arrow}</span>
    <span class="state">Approved</span>
    <span class="tk">${esc(card.ticket)}</span>
    ${whoLine(card)}${prChip(card)}
    ${readLine(detail, ctx)}
    ${viz.html}
    <span class="big">${viz.big}</span>
    <span class="okfoot">Passed the same rerun on YugabyteDB.</span>
  </span>`;
}

const ariaFor = (row, verdict) => `${row.card.ticket}, ${toolName(row.card.tool)}, ${verdict}: open trace`;

export function heldTag(row, detail, ctx, i) {
  const held = esc(ariaFor(row, "on hold"));
  return `<div class="slot"><button class="tag flip" style="--i:${i}" data-card="${esc(row.decision_id)}" data-pre="${esc(ariaFor(row, "approved"))}" data-post="${held}" aria-label="${held}">
    <span class="tin">${okFace(row, detail, ctx)}${holdFace(row, detail, ctx)}</span></button></div>`;
}

export function arrivalTag(row, detail, ctx) {
  const held = row.new_verdict === "hold";
  const r = arrivedAfter(ctx, row.card);
  const after = r ? `decided after recall ${recallNo(r.recall_id)}` : "arrived after the recall";
  return `<button class="tag arrive${held ? "" : " ok"}" data-card="${esc(row.decision_id)}" aria-label="${esc(ariaFor(row, held ? `${after}, on hold` : `${after}, approved`))}"><span class="tin">${held ? holdFace(row, detail, ctx, { late: true }) : arrivalOkFace(row, detail, ctx)}</span></button>`;
}

function ghost(ctx, target, live) {
  const r = arrivedAfter(ctx, target.card);
  const who = `${toolName(target.card.tool)} on ${esc(target.card.ticket)}`;
  const body = `<span class="dot"></span><span class="cond">To arrive</span><span class="gp">${who}${r ? `, decided after ${recallNo(r.recall_id)} (v${r.version}, ${utcClock(r.recalled_at)}&nbsp;UTC)` : ""}. In this sweep.</span>`;
  const cls = target.new_verdict === "hold" ? "ghost" : "ghost ok";
  const inner = live ? `<div class="${cls}">${body}</div>` : `<button class="${cls}" data-act="arrive" aria-label="Bring in ${who}, a run decided after a recall">${body}<span class="cta">Bring it in</span></button>`;
  return `<div class="slot" data-arrival="${esc(target.decision_id)}">${inner}</div>`;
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
};

function miniTag(row, ctx) {
  const rank = lessonSeen(ctx.details.get(row.decision_id), ctx).memory?.rank;
  const kind = row.new_verdict !== "approve" ? "grey" : row.outcome === "pass" ? "pass" : "na";
  const later = decidedAfter(ctx.recall, row.card);
  const cls = ["mtag", kind, row.card.after_recall ? "after" : "", later ? "later" : ""].filter(Boolean).join(" ");
  const label = `${row.card.ticket}, ${toolName(row.card.tool)}, ${MINI[kind].says}${later ? `, decided after ${recallNo(ctx.recall.recall_id)}` : ""}: open trace`;
  return `<button class="${cls}" data-card="${esc(row.decision_id)}" aria-label="${esc(label)}" title="${esc(label)}">${MINI[kind].icon}<b>${row.card.tool === "codex" ? "Codex" : "Claude"}</b><small>${rank != null ? `rank ${rank}` : "—"}</small></button>`;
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
  const late = rows.filter((r) => decidedAfter(recall, r.card));
  const lateNote = late.length ? ` Dashed tags: ${plural(late.length, "run")} decided after ${recallNo(recall.recall_id)} (${utcClock(late.map((r) => r.card.decided_at).sort()[0])}–${utcClock(late.map((r) => r.card.decided_at).sort().at(-1))} UTC) that the recorded sweep also covers.` : "";
  return `<section class="spared">
    <div class="rowhead"><h2><span class="ph-pre">Also in the ${recallNo(recall.recall_id)} sweep</span><span class="ph-post">Not newly held</span></h2><p class="cleared"><span class="before-t">${plural(rows.length, "more decision")} retrieved the lesson. Open any tag for its trace.${lateNote}</span><span class="after-t"><b>${num(part.spared.length)} ended approved.</b> ${why}.${atSubmit}</span></p></div>
    <div class="rail"><div class="minis">${[...groups]
      .map(([t, rs]) => `<div class="mgroup"><span>${esc(t)} · ${rs.length}</span><div class="mrow">${rs.map((r) => miniTag(r, ctx)).join("")}</div></div>`)
      .join("")}</div></div>
    <p class="minicap">${split.pass ? `<span><i class="pass"></i>passed the YugabyteDB rerun</span>` : ""}${split.na ? `<span><i class="na"></i>no applicable test, nothing rerun</span>` : ""}${hasAfter ? `<span><i class="after"></i>decided after a recall</span>` : ""}${part.heldAtApproval.map((r) => `<span>${ICON.warn} ${esc(submitLegend(ctx, r))}</span>`).join("")}</p>
  </section>`;
}

function firstHeldText(ctx) {
  const { part, recall, details } = ctx;
  const earlier = part.held.map((r) => firstHold(details.get(r.decision_id))).filter((f) => f && f.recall_id !== recall.recall_id);
  const first = earlier.length ? ctx.chain.find((c) => c.recall_id === earlier[0].recall_id) : null;
  return first ? `First held ${utcClock(earlier[0].rerun_at)} UTC by recall ${recallNo(first.recall_id)} (v${first.version}, usage test only).` : "";
}

function heldNote(ctx) {
  const { part, recall, details } = ctx;
  const runs = part.held.map((r) => verificationFor(details.get(r.decision_id), recall.recall_id)?.ran_at).filter(Boolean).sort();
  const span = runs.length ? (utcClock(runs[0]) === utcClock(runs.at(-1)) ? `at ${utcClock(runs[0])} UTC` : `at ${utcClock(runs[0])}–${utcClock(runs.at(-1))} UTC`) : "";
  const pre = firstHeldText(ctx);
  const which = part.held.length === 1 ? "this hold" : `these ${num(part.held.length)} holds`;
  return `${pre ? `${pre} ` : ""}Recall ${recallNo(recall.recall_id)} (v${recall.version}) reran ${which} on YugabyteDB ${span}`.trim();
}

export function renderBoard(ctx, tally = tallyOf(ctx.part, null), { live = false } = {}) {
  const { part, recall, details } = ctx;
  const slots = part.held.length + part.arrivals.length;
  const cols = slots <= 6 ? slots : Math.ceil(slots / 2);
  const items = [...part.held.map((r, i) => heldTag(r, details.get(r.decision_id), ctx, i)), ...part.arrivals.map((r) => ghost(ctx, r, live))];
  const rails = [];
  for (let k = 0; k < items.length; k += cols) rails.push(`<div class="rail"><div class="tags" style="--cols:${cols}">${items.slice(k, k + cols).join("")}</div></div>`);
  const who = [...new Set(part.held.map((r) => toolName(r.card.tool)))].join(" and ");
  const n = part.arrivals.length;
  const built = `${plural(part.held.length, "approved decision")}<span class="wide"> from ${who}</span> built on ${esc(recall.lesson_key)}`;
  const waits = n ? `<span class="arr-wait">; the last ${n === 1 ? "slot waits" : `${n} slots wait`} for runs decided after a recall.</span><span class="arr-in">. ${n === 1 ? "The post-recall run is" : n === 2 ? "Both post-recall runs are" : `All ${n} post-recall runs are`} shown on the rail below.</span>` : ".";
  return `${notice(ctx, tally)}
  <div class="rowhead"><h2><span class="ph-pre">Before recall ${recallNo(recall.recall_id)} · ${esc(recall.lesson_key)}</span><span class="ph-post">On hold · ${esc(part.held[0]?.card.ticket || recall.lesson_key)}</span></h2><p>${built}<span class="wide">${waits}</span></p></div>
  <div class="rails">${rails.join("")}</div>
  ${fixStrip(ctx)}
  ${record(ctx)}
  ${sparedRow(ctx)}
  <div class="kicker">
    <small>Every card, hash and number here comes from the API: Meko <code>context_search</code> lineage, the AMP Postgres ledger and YugabyteDB reruns. Times are UTC.</small>
  </div>`;
}
