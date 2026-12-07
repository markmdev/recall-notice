import { esc, num, plural, score3, shortHash, toolName, utc, utcClock, utcDay } from "./fmt.js";
import { answerNote, bestLineage, firstHold, hashChain, lessonRead, receiptFor, recallName, recallsAround, relayCollision, scanDepth, verificationFor } from "./model.js";
import { collisionLegend, collisionSVG, scanSVG } from "./viz.js";
import { ICON } from "./board.js";

const when = (iso) => (iso ? `<time datetime="${esc(iso)}"><b>${utcDay(iso)}</b>${utcClock(iso, true)} UTC</time>` : `<time><b>Before</b>the decision</time>`);
const step = (iso, cls, h, body) => ({ iso, html: (k) => `<li>${when(iso)}<span class="num ${cls}">${k}</span><h3>${h}</h3>${body}</li>` });

function markSql(sql, { bad = [], baseline = null } = {}) {
  const base = new Set((baseline || "").split("\n").map((l) => l.trim()).filter(Boolean));
  return String(sql || "")
    .replace(/\s+$/, "")
    .split("\n")
    .map((line) => {
      const t = line.trim();
      const e = esc(line);
      if (bad.some((re) => re.test(line))) return `<span class="bad">${e}</span>`;
      if (baseline != null && t && !t.startsWith("--") && !base.has(t)) return `<span class="add">${e}</span>`;
      return e;
    })
    .join("\n");
}

function badPatterns(sql) {
  const out = [];
  if (/FOR UPDATE/i.test(sql) && !/advisory/i.test(sql)) out.push(/FOR UPDATE/i);
  if (/\(\s*occurred_at\s*,\s*event_id\s*\)\s*</i.test(sql)) out.push(/\(\s*occurred_at\s*,\s*event_id\s*\)\s*</i);
  return out;
}

const cell = (b, label) => `<div><b>${b}</b><span>${label}</span></div>`;

function measured(v, { big = true } = {}) {
  const c = relayCollision(v);
  if (c) {
    const fail = c.dup > 0;
    const wall = c.wallS != null ? cell(`${c.wallS.toFixed(2)} s`, "wall time for the run") : "";
    const rate = c.rate != null ? cell(`${c.rate} / s`, "distinct rows sent") : "";
    const nums = fail
      ? [cell(num(c.dup), `of ${num(c.sent)} sends were duplicates`), cell(`${(c.maxClaimMs / 1000).toFixed(2)} s`, `longest claim wait (budget ${num(c.budgetMs)} ms)`), wall, rate, cell(num(c.lost), "rows lost behind the checkpoint"), cell(num(c.relays.reduce((s, r) => s + r.overBudget, 0)), "claims over budget")]
      : [cell(num(c.distinct), "distinct sends, 0 duplicates"), wall, rate, cell(num(c.turnedAway), "lease-busy skips"), cell(`${c.maxClaimMs.toFixed(1)} ms`, `longest claim (budget ${num(c.budgetMs)} ms)`), cell(num(c.lost), "rows lost behind the checkpoint")];
    return {
      kind: "relay",
      trace: `<div class="trace">${collisionSVG(c, { big })}<div class="cap">${collisionLegend(c)}</div></div>`,
      nums: `<div class="nums ${fail ? "y" : "g"}">${nums.join("")}</div>`,
    };
  }
  const s = scanDepth(v);
  if (s) {
    const fail = !s.pass;
    return {
      kind: "cursor",
      trace: `<div class="trace">${scanSVG(s, { big })}<div class="bars"><span style="color:var(--red-deep)">${fail ? "submitted" : "this SQL"}: ${num(s.candidate.rows)} rows in ${plural(s.candidate.requests, "read request")} · ${s.candidate.ms} ms</span><span style="color:var(--ok-strong)">bounded seek: ${num(s.reference.rows)} rows in ${plural(s.reference.requests, "read request")} · ${s.reference.ms} ms</span></div></div>`,
      nums: `<div class="nums ${fail ? "y" : "g"}">${cell(num(s.candidate.rows), `rows scanned for a ${num(s.page)}-row page`)}${cell(num(s.candidate.requests), `read requests at depth ${num(s.depth)}`)}${cell(`${s.candidate.ms} ms`, "execution, EXPLAIN (ANALYZE, DIST)")}</div>`,
    };
  }
  return { kind: null, trace: "", nums: "" };
}

const HARNESS = {
  relay: (v) =>
    v.params?.lease_class
      ? `The lab took this SQL’s claim and lease class and ran them in its own two-relay loop on tenant ${esc(v.params?.tenant ?? 7)}: <code>BEGIN</code>; <code>pg_try_advisory_xact_lock(${esc(v.params.lease_class)}, tenant)</code>, with <code>ROLLBACK</code> and a retry when it returns false; the claim; a simulated ${esc(v.params?.send_s ?? 1)} s send; the checkpoint advance; <code>COMMIT</code>.`
      : `The lab took this SQL’s claim and ran it in its own two-relay loop on tenant ${esc(v.params?.tenant ?? 7)}: <code>BEGIN</code>; the claim; a simulated ${esc(v.params?.send_s ?? 1)} s send; the checkpoint advance; <code>COMMIT</code>. This SQL takes no lease.`,
  cursor: () => `The lab ran this SQL’s audit query under <code>EXPLAIN (ANALYZE, DIST)</code> at page depths 2,000 and 50,000.`,
};

function chainChips(ctx, seen, corrected) {
  const hashes = hashChain(ctx.chain);
  const current = hashes.at(-1);
  return hashes
    .map((h) => {
      const isSeen = h === seen;
      const cls = h === current ? "y" : isSeen && !corrected ? "s" : "";
      return `<span class="chip ${cls}">${shortHash(h)}</span>${isSeen ? " <small>seen</small>" : ""}${h === current ? " <small>current</small>" : ""}`;
    })
    .join(" → ");
}

const byId = (ctx, id) => ctx.chain.find((r) => r.recall_id === id) || null;

export function drawerHTML(detail, ctx) {
  const card = detail.card;
  const L = ctx.recall.lesson_key;
  const receipt = receiptFor(detail, ctx.recall.recall_id) || detail.reruns.at(-1) || null;
  const v = receipt ? verificationFor(detail, receipt.recall_id) : null;
  const read = lessonRead(card, L);
  const lin = bestLineage(detail, L);
  const seen = read?.memory_hash || lin.memory?.memory_hash || null;
  const current = ctx.lesson.memory_hash;
  const tool = toolName(card.tool);
  const flipped = card.flipped_by_recall_id != null;
  const hold = card.verdict === "hold";
  const atSubmit = hold && !flipped;
  const rank = read?.best_rank ?? lin.memory?.rank;
  const around = recallsAround(ctx.chain, card.decided_at);
  const sweptBy = byId(ctx, receipt?.recall_id) || ctx.recall;
  const first = flipped ? firstHold(detail) : null;
  const firstBy = first ? byId(ctx, first.recall_id) : null;
  const shownRecall = card.after_recall && around.before ? around.before : ctx.recall;
  const conflict = receipt && receipt.old_verdict !== card.original_verdict;
  const label = card.pr_url ? `<a href="${esc(card.pr_url)}" target="_blank" rel="noopener">pull request</a>` : `Decision <code>${esc(card.decision_id)}</code>`;
  const afterName = around.before ? recallName(around.before) : null;

  let sentence;
  if (flipped && card.after_recall) sentence = `Decided after recall ${afterName}. ${tool} <b>read the corrected lesson at rank ${rank}</b>, then submitted SQL that still depends on the old premise. <b>Rerun by ${recallName(sweptBy)}: ${esc(receipt?.summary)}.</b>`;
  else if (flipped) sentence = `${tool} built on <b>“${esc(ctx.lesson.premise)}”</b> That premise is now false. <b>Rerun on YugabyteDB by ${recallName(sweptBy)}: ${esc(receipt?.summary)}.</b>`;
  else if (atSubmit) sentence = `Held at submission, ${utc(card.decided_at, { seconds: true })}: ${afterName ? `after ${afterName}` : "before any recall"}${around.after ? ` and before ${recallName(around.after)}` : ""}. <b>${esc(receipt?.summary || card.headline)}</b>.`;
  else if (card.after_recall) sentence = `Decided after recall ${afterName}. ${tool} <b>read the corrected lesson at rank ${rank}</b> and submitted SQL that passes. <b>Rerun by ${recallName(sweptBy)}: ${esc(receipt?.summary)}.</b>`;
  else sentence = `${tool} read ${esc(L)} at rank ${rank}, but <b>didn’t build on it</b>. Ended approved.`;

  const q = lin.memory ? detail.lineage.find((l) => l.search_seq === lin.memory.search_seq)?.query : detail.lineage[0]?.query;
  const searchStep = step(null, "", "What the agent read in Meko", `
    <p>Before writing SQL, ${tool}${card.model ? ` (<code>${esc(card.model)}</code>)` : ""} ran ${plural(detail.search_count || lin.searches, "context_search", "context_searches")} on the team datapack as <code>${esc(card.agent_id)}</code>. The ledger stores search order, rank and score, not a time per search.</p>
    <dl class="kv">
      ${q ? `<dt>Query</dt><dd class="q">“${esc(q)}”</dd>` : ""}
      ${lin.memory ? `<dt>Memory</dt><dd><span class="chip">${shortHash(lin.memory.item_id)}</span> ${esc(L)} at <b>rank ${lin.memory.rank}</b>, score ${score3(lin.memory.score)}</dd>` : ""}
      ${lin.kb ? `<dt>Knowledge</dt><dd>chunk <span class="chip">${shortHash(lin.kb.item_id)}</span> rank ${lin.kb.rank}, rerank <b>${score3(lin.kb.score)}</b></dd>` : ""}
      <dt>Hash seen</dt><dd><span class="chip ${seen === current ? "y" : read?.read_corrected ? "" : "s"}">${shortHash(seen)}</span> ${seen === current ? "the current version" : `${read?.read_corrected ? "corrected, since amended; " : "stale; "}current is <span class="chip y">${shortHash(current)}</span>`}</dd>
      <dt>Lesson by</dt><dd><code>${esc(ctx.lesson.author_agent)}</code>, approved by ${esc(ctx.lesson.approved_by || "—")}</dd>
      ${ctx.lesson.artifact_sha256 ? `<dt>Evidence</dt><dd>artifact sha-256 <span class="chip">${shortHash(ctx.lesson.artifact_sha256)}</span></dd>` : ""}
    </dl>`);

  const note = answerNote(detail);
  const submitStep = step(card.decided_at, "", "What it submitted", `
    <p>${card.original_verdict === "approve" ? "Decision recorded: the approval check passed it onto the release board." : `Decision recorded with a first verdict of <b>${esc(card.original_verdict)}</b>.`}</p>
    ${detail.candidate_sql ? `<pre>${markSql(detail.candidate_sql, { bad: hold ? badPatterns(detail.candidate_sql) : [] })}</pre>` : ""}
    ${note ? `<blockquote>${tool}: “${esc(note)}”</blockquote>` : ""}`);

  const earlyHold = firstBy && firstBy.recall_id !== sweptBy.recall_id
    ? `<p class="s">First held ${utc(first.rerun_at, { seconds: true })} by ${recallName(firstBy)}, on the usage test alone. ${recallName(sweptBy)} added the YugabyteDB rerun below.</p>`
    : "";
  const laterSweep = card.after_recall && shownRecall.recall_id !== sweptBy.recall_id
    ? `<p class="s">A later amendment, ${recallName(sweptBy)} at ${utcClock(sweptBy.recalled_at)} UTC, swept this decision.</p>`
    : "";
  const recallStep = step(shownRecall.recalled_at, "r", `Recall ${recallName(shownRecall)}`, `
    <p>${esc(shownRecall.recalled_by || "The maintainer")}: ${esc(shownRecall.reason)}. The memory was updated in place under the same id. In this recording, every Claude Code and Codex run decided after a recall retrieved the corrected text.</p>
    <dl class="kv">
      <dt>Memory</dt><dd><span class="chip">${shortHash(ctx.lesson.meko_memory_id)}</span> one id, every version</dd>
      <dt>Versions</dt><dd>${chainChips(ctx, seen, read?.read_corrected)}</dd>
      ${shownRecall.kb_document_id ? `<dt>Knowledge</dt><dd>doc <span class="chip">${shortHash(shownRecall.kb_document_id)}</span> ${plural(shownRecall.kb_chunks ?? 0, "chunk")}${shownRecall.superseded_kb_document_id ? `, replaced <span class="chip s">${shortHash(shownRecall.superseded_kb_document_id)}</span>` : ""}</dd>` : ""}
      ${shownRecall.trace_message_id ? `<dt>Trace</dt><dd>message <span class="chip">${shortHash(shownRecall.trace_message_id)}</span> appended to the lesson’s decision trace</dd>` : ""}
    </dl>
    ${earlyHold}${laterSweep}`);

  const m = measured(v);
  let measureStep;
  if (v && (m.trace || m.nums)) {
    measureStep = step(v.ran_at, v.outcome === "fail" ? "y" : "g", `What YugabyteDB measured · ${recallName(sweptBy)}`, `
      <p>${HARNESS[m.kind](v)} Engine <code>${esc(v.engine)}</code> ${esc((v.engine_version || "").replace(/^PostgreSQL [^-]+-YB-/, ""))}: ${esc(v.scenario)}.</p>
      ${m.trace}${m.nums}
      ${receipt?.usage_reason ? `<p class="s">Usage test: ${esc(receipt.usage_reason)}.</p>` : ""}`);
  } else {
    measureStep = step(receipt?.rerun_at, atSubmit ? "y" : "g", `The rerun · ${recallName(sweptBy)}`, `
      <p>${esc(receipt?.usage_reason || "No usage recorded.")}</p>
      <dl class="kv"><dt>Relied on premise</dt><dd><span class="chip ${receipt?.relied ? "y" : "g"}">${receipt?.relied ? "yes" : "no"}</span></dd>
      <dt>Database test</dt><dd>${receipt?.outcome === "not_applicable" ? "not applicable: " : ""}${esc(receipt?.summary || "—")}</dd></dl>`);
  }

  let lastStep;
  const fix = ctx.fix;
  if (hold && fix) {
    const fm = measured(fix.verification);
    lastStep = step(fix.verification.ran_at, "g", "The tested fix", `
      <p>${toolName(fix.card.tool)} wrote this after the recall, on ${esc(fix.card.ticket)} (${utc(fix.card.decided_at)}). The same rerun passed it.</p>
      <pre>${markSql(fix.detail.candidate_sql, { baseline: detail.candidate_sql })}</pre>
      ${fm.trace}${fm.nums}
      <p class="s contract">${HARNESS[fm.kind](fix.verification)} The copy is the candidate SQL as the agent wrote it, not that loop.</p>
      <div class="fixrow"><button class="btn go" data-copy="fix">${ICON.check}Copy tested candidate SQL</button><span>Decision <code>${esc(fix.card.decision_id)}</code> · verification #${fix.verification.verification_id}</span></div>`);
  } else {
    const from = receipt?.old_verdict || card.original_verdict;
    const to = receipt?.new_verdict || card.verdict;
    const outcome = hold ? (atSubmit ? "Still held: it was held at submission." : "The board keeps it on hold.") : "Ended approved.";
    const clash = conflict ? `<p class="s conflict"><b>Source conflict.</b> This receipt’s old verdict (<b>${esc(receipt.old_verdict)}</b>) differs from the decision row’s original verdict (<b>${esc(card.original_verdict)}</b>). Both are shown as stored.</p>` : "";
    lastStep = step(receipt?.rerun_at, hold ? "y" : "g", `Verdict after ${recallName(sweptBy)}`, `
      <p><b>Stored receipt: ${esc(from)} → ${esc(to)}.</b> ${outcome}</p>${clash}
      ${!hold ? `<div class="fixrow"><button class="btn go" data-copy="self">${ICON.check}Copy this SQL</button></div>` : ""}`);
  }

  const ordered = card.after_recall ? [recallStep, searchStep, submitStep, measureStep, lastStep] : [searchStep, submitStep, recallStep, measureStep, lastStep];
  const headCls = hold ? (atSubmit ? "hold grey" : "hold") : "ok";
  const flagText = afterName ? `Decided after ${afterName}` : "Arrived after the recall";
  const flag = card.after_recall ? `<div class="flag${hold ? "" : " g"}">${esc(flagText)}</div>` : "";
  const holdLine = firstBy && firstBy.recall_id !== sweptBy.recall_id ? ` · first held ${utc(first.rerun_at, { seconds: true })} by ${recallName(firstBy)}` : flipped && receipt ? ` · held ${utc(receipt.rerun_at, { seconds: true })} by ${recallName(sweptBy)}` : "";
  return `<div class="dhead ${headCls}">${flag}<button class="x" data-close aria-label="Close trace"><svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" stroke-width="1.8" fill="none" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12"/></svg></button>
      <div class="state">${hold ? "Hold" : "Approved"}</div>
      <div class="tk">${esc(card.ticket)} · ${esc(L)}</div>
      <div class="who"><b>${tool}</b> · decided ${utc(card.decided_at)}${holdLine}</div>
    </div>
    <div class="dscroll">
      <p class="onesent">${sentence}</p>
      <p class="timer">The whole decision in five steps. Times are UTC and come from stored rows; Meko searches carry no time of their own.</p>
      <ol class="steps">${ordered.map((s, i) => s.html(i + 1)).join("")}</ol>
      <p class="srcs">${label} · runner session <code>${esc(detail.runner_session_id)}</code>${detail.meko_conversation_id ? ` · Meko conversation <code>${shortHash(detail.meko_conversation_id)}</code>` : ""} · ${plural(detail.lineage.length, "lineage row")} in AMP <code>recall.lineage</code>${v ? ` · verification #${v.verification_id} in <code>recall.verifications</code>` : ""}${receipt ? ` · receipt in <code>recall.reruns</code>` : ""}.</p>
    </div>`;
}
