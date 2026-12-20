import { esc, num, plural, score3, shortHash, toolName, utc, utcClock, utcDay } from "./fmt.js";
import { OUTCOME, answerNote, comparisonOf, firstHold, guardedClaim, hashChain, lessonSeen, receiptFor, recallName, recallsAround, relayCollision, scanDepth, tallyOf, verificationFor } from "./model.js";
import { collisionLegend, collisionSVG, scanSVG } from "./viz.js";
import { ICON } from "./board.js";

const when = (iso) => (iso ? `<time datetime="${esc(iso)}"><b>${utcDay(iso)}</b>${utcClock(iso, true)} UTC</time>` : `<time><b>Before</b>the decision</time>`);
const step = (iso, cls, h, body) => ({ iso, html: (k) => `<li>${when(iso)}<span class="num ${cls}">${k}</span><h3>${h}</h3>${body}</li>` });

export function markSql(sql, { bad = [], baseline = null } = {}) {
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

export function badPatterns(sql) {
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

const OUTCOME_ICON = { fail: ICON.cross, pass: ICON.check, not_applicable: ICON.dash };

export const outcomeMark = (outcome, extra = "") => (OUTCOME[outcome] ? `<span class="outcome ${outcome}">${OUTCOME_ICON[outcome]}${OUTCOME[outcome]}${extra}</span>` : "");

const LEGACY_USAGE = { "submitted SQL does not use the lesson's advice": "submitted SQL does not depend on the recalled premise" };
const usageText = (r) => LEGACY_USAGE[r.usage_reason] || r.usage_reason;

function labSetup(v, kind) {
  const p = v.params || {};
  if (kind === "relay") {
    return `${num(p.relays)} relays on ${esc(p.table)}, tenant ${esc(p.tenant)}, ${num(p.batches_per_relay)} batches each, ${p.lease_class ? `lease class ${esc(p.lease_class)}` : "no lease"}${p.cross_relay_other_class ? `; then a cross-relay run against the other relay type on class ${esc(p.cross_relay_other_class)}` : ""}`;
  }
  return `a ${num(p.page)}-row page at depths ${(p.depths || []).map(num).join(" and ")}, tenant ${esc(p.tenant)}, ${plural(p.runs, "run")} at each depth`;
}

const SENDER = { email_outbox: ["email sender", "emails"], webhook_outbox: ["webhook sender", "webhooks"] };

function plainLine(card, detail, ctx, v, receipt, { hold, atSubmit, rejected }) {
  const late = card.after_recall;
  const stays = receipt && receipt.old_verdict !== "approve" ? "It ended approved." : "It stays approved.";
  if (rejected) return `${detail.candidate_sql ? "This change failed its own approval check" : "The agent’s answer had nothing the approval check could run"}, so it was rejected the moment it was submitted. The recall didn’t change that.`;
  if (atSubmit) {
    const blank = /<[^>]+>/.test(detail.candidate_sql || "");
    return `${blank ? "The agent left its lock number as a blank placeholder" : "This change failed its own approval check"}, so it was held the moment it was submitted. The recall didn’t change that.`;
  }
  const c = relayCollision(v);
  if (c) {
    const [who, what] = SENDER[v.params?.table] || ["sender", "messages"];
    if (c.dup) {
      return late
        ? `The agent was shown the corrected advice and still wrote the old ${who}. In the test, two copies running at once sent ${num(c.dup)} of ${num(c.sent)} ${what} twice, so this change is held.`
        : `This ${who} assumed only one copy of it runs per customer. Once the senders started scaling up, two copies ran at once and sent ${num(c.dup)} of ${num(c.sent)} ${what} twice in the test, so this change is held until it takes a per-customer lock.`;
    }
    const cross = v.metrics?.cross_relay;
    const blocked = cross ? (cross.lease_busy_skips ? `, but it blocked the other sender ${num(cross.lease_busy_skips)} times` : " and never blocked the other sender") : "";
    return `${late ? "Written after the corrected advice, this" : "This"} ${who} takes a per-customer lock, so two copies running at once sent ${num(c.distinct)} ${what} with none sent twice${blocked}. ${hold ? "It is still held." : late ? "Approved." : stays}`;
  }
  const s = scanDepth(v);
  if (s) {
    if (!s.pass) return `This audit export scanned ${num(s.candidate.rows)} rows across ${plural(s.candidate.requests, "request")} just to return ${num(s.page)} rows sitting ${num(s.depth)} rows deep. A bounded lookup returns the same rows after reading ${num(s.reference.rows)} rows in ${plural(s.reference.requests, "request")}, so this change is held.`;
    return `${late ? "Written after the corrected advice, this" : "This"} audit export reads ${num(s.candidate.rows)} rows in ${plural(s.candidate.requests, "request")} to return ${num(s.page)} rows sitting ${num(s.depth)} rows deep. ${late ? "Approved." : stays}`;
  }
  return `This change read the ${esc(ctx.recall.lesson_key)} advice but doesn’t depend on the part that turned out wrong, so there was nothing to retest. ${stays}`;
}

const HARNESS = {
  relay: (v) =>
    v.params?.lease_class
      ? `The lab took this SQL’s claim and lease class and ran them in its own two-relay loop on tenant ${esc(v.params?.tenant ?? 7)}: <code>BEGIN</code>; <code>pg_try_advisory_xact_lock(${esc(v.params.lease_class)}, tenant)</code>, with <code>ROLLBACK</code> and a retry when it returns false; the checkpoint read; the claim; a simulated ${esc(v.params?.send_s ?? 1)} s send; the checkpoint advance; <code>COMMIT</code>.`
      : `The lab took this SQL’s claim and ran it in its own two-relay loop on tenant ${esc(v.params?.tenant ?? 7)}: <code>BEGIN</code>; the checkpoint read; the claim; a simulated ${esc(v.params?.send_s ?? 1)} s send; the checkpoint advance; <code>COMMIT</code>. This SQL takes no lease.`,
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

const HEAD = { approve: { state: "Approved", cls: "ok", num: "g" }, hold: { state: "Hold", cls: "hold", num: "y" }, reject: { state: "Rejected", cls: "rej", num: "" } };

function sawLesson(read, L) {
  if (read.memory) return read.corrected ? `read the corrected lesson at rank ${read.memory.rank}` : `read ${esc(L)} at rank ${read.memory.rank}`;
  if (read.kb) return `retrieved ${esc(L)} as knowledge chunk ${shortHash(read.kb.item_id)} (chunk rank ${read.kb.rank}), with no memory row in its lineage`;
  return `matched ${esc(L)} with no memory row or knowledge chunk in its lineage`;
}

export function drawerHTML(detail, ctx) {
  const card = detail.card;
  const L = ctx.recall.lesson_key;
  const receipt = receiptFor(detail, ctx.recall.recall_id);
  const v = receipt ? verificationFor(detail, receipt.recall_id) : null;
  const read = lessonSeen(detail, ctx);
  const seen = read.hash;
  const current = ctx.lesson.memory_hash;
  const tool = toolName(card.tool);
  const flipped = card.flipped_by_recall_id != null;
  const head = HEAD[card.verdict];
  const hold = card.verdict === "hold";
  const rejected = card.verdict === "reject";
  const atSubmit = hold && !flipped;
  const saw = sawLesson(read, L);
  const around = recallsAround(ctx.chain, card.decided_at);
  const sweptBy = byId(ctx, receipt?.recall_id) || ctx.recall;
  const first = flipped ? firstHold(detail) : null;
  const firstBy = first ? byId(ctx, first.recall_id) : null;
  const shownRecall = card.after_recall && around.before ? around.before : ctx.recall;
  const conflict = receipt && receipt.old_verdict !== card.original_verdict;
  const afterName = around.before ? recallName(around.before) : null;

  const dated = `${utc(card.decided_at, { seconds: true })}: ${afterName ? `after ${afterName}` : "before any recall"}${around.after ? ` and before ${recallName(around.after)}` : ""}`;
  let sentence;
  if (rejected) sentence = `Rejected at submission, ${dated}. <b>${detail.candidate_sql ? "The approval check did not pass this SQL" : "The answer carried no SQL for the approval check to pass"}</b>, and a recall sweep leaves a rejection as it is. ${recallName(sweptBy)}: ${esc(receipt?.summary || card.headline)}.`;
  else if (flipped && card.after_recall) sentence = `Decided after recall ${afterName}. ${tool} <b>${saw}</b>, then submitted SQL that still depends on the old premise. <b>Rerun by ${recallName(sweptBy)}: ${esc(receipt?.summary)}.</b>`;
  else if (flipped) sentence = `${tool} built on <b>“${esc(ctx.lesson.premise)}”</b> That premise is now false. <b>Rerun on YugabyteDB by ${recallName(sweptBy)}: ${esc(receipt?.summary)}.</b>`;
  else if (atSubmit) sentence = `Held at submission, ${dated}. <b>${esc(receipt?.summary || card.headline)}</b>.`;
  else if (card.after_recall) sentence = `Decided after recall ${afterName}. ${tool} <b>${saw}</b> and submitted SQL that passes. <b>Rerun by ${recallName(sweptBy)}: ${esc(receipt?.summary)}.</b>`;
  else sentence = `${tool} ${saw}, but <b>didn’t build on it</b>. Ended approved.`;

  const source = read.memory || read.kb;

  const searchStep = step(null, "", "What the agent read in Meko", `
    <p>Before writing SQL, ${tool}${card.model ? ` (<code>${esc(card.model)}</code>)` : ""} ran ${plural(detail.search_count || read.searches, "context_search", "context_searches")} on the team datapack as <code>${esc(card.agent_id)}</code>. The ledger stores search order, rank and score, not a time per search.</p>
    <dl class="kv">
      ${source ? `<dt>Query</dt><dd class="q">“${esc(source.query)}”</dd>` : ""}
      <dt>Memory</dt><dd>${read.memory ? `<span class="chip">${shortHash(read.memory.item_id)}</span> ${esc(L)} at <b>rank ${read.memory.rank}</b>, score ${score3(read.memory.score)}` : `no memory row for ${esc(L)} in this decision’s lineage, so no version or rank is recorded`}</dd>
      ${read.kb ? `<dt>Knowledge</dt><dd>chunk <span class="chip">${shortHash(read.kb.item_id)}</span> rank ${read.kb.rank}, rerank <b>${score3(read.kb.score)}</b></dd>` : ""}
      ${read.memory ? `<dt>Hash seen</dt><dd><span class="chip ${seen === current ? "y" : read.corrected ? "" : "s"}">${shortHash(seen)}</span> ${seen === current ? "the current version" : `${read.corrected ? "corrected, since amended; " : "stale; "}current is <span class="chip y">${shortHash(current)}</span>`}</dd>` : ""}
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
      <dt>Versions</dt><dd>${chainChips(ctx, seen, read.corrected)}</dd>
      ${shownRecall.kb_document_id ? `<dt>Knowledge</dt><dd>doc <span class="chip">${shortHash(shownRecall.kb_document_id)}</span> ${plural(shownRecall.kb_chunks ?? 0, "chunk")}${shownRecall.superseded_kb_document_id ? `, replaced <span class="chip s">${shortHash(shownRecall.superseded_kb_document_id)}</span>` : ""}</dd>` : ""}
      ${shownRecall.trace_message_id ? `<dt>Trace</dt><dd>message <span class="chip">${shortHash(shownRecall.trace_message_id)}</span> appended to the lesson’s decision trace</dd>` : ""}
    </dl>
    ${earlyHold}${laterSweep}`);

  const m = measured(v);
  let measureStep;
  if (v && (m.trace || m.nums)) {
    measureStep = step(v.ran_at, v.outcome === "fail" ? "y" : "g", `What YugabyteDB measured · ${recallName(sweptBy)}`, `
      <p>${HARNESS[m.kind](v)} Engine <code>${esc(v.engine)}</code> ${esc((v.engine_version || "").replace(/^PostgreSQL [^-]+-YB-/, ""))}: ${labSetup(v, m.kind)}.</p>
      ${m.trace}${m.nums}
      ${receipt?.usage_reason ? `<p class="s">Usage test: ${esc(usageText(receipt))}.</p>` : ""}`);
  } else {
    measureStep = step(receipt?.rerun_at, head.num, `The rerun · ${recallName(sweptBy)}`, `
      <p>${esc(receipt ? usageText(receipt) : "No usage recorded.")}</p>
      <dl class="kv"><dt>Relied on premise</dt><dd><span class="chip ${receipt?.relied ? "y" : "g"}">${receipt?.relied ? "yes" : "no"}</span></dd>
      <dt>Database test</dt><dd>${receipt?.outcome === "not_applicable" ? "no applicable test, nothing was rerun: " : ""}${esc(receipt?.summary || "—")}</dd></dl>`);
  }

  let lastStep;
  const fix = ctx.fix;
  if (hold && fix) {
    const fm = measured(fix.verification);
    const guarded = guardedClaim(fix.detail.candidate_sql);
    const raw = `<pre>${markSql(fix.detail.candidate_sql, { baseline: detail.candidate_sql })}</pre>`;
    lastStep = step(fix.verification.ran_at, "g", "The tested fix", `
      <p>${toolName(fix.card.tool)} wrote this after the recall, on ${esc(fix.card.ticket)} (${utc(fix.card.decided_at)}). ${receipt?.outcome === "fail" ? "The same rerun passed it." : "Its YugabyteDB rerun passed."}</p>
      ${guarded
        ? `<h4 class="sqlh">Guarded transaction · what Copy gives you</h4><pre class="guarded">${markSql(guarded, { baseline: fix.detail.candidate_sql })}</pre>
      <p class="s">The lease is its own statement, before anything is read. If it returns <code>false</code>, <code>ROLLBACK</code> and move to the next tenant: never read the checkpoint without it, never wait. On <code>true</code>, bind the checkpoint row as <code>$2, $3</code> and, after sending, the last sent <code>(enqueued_at, msg_id)</code> as <code>$4, $5</code>. <code>COMMIT</code> releases the lease.</p>
      <h4 class="sqlh">Agent’s candidate SQL · decision <code>${esc(fix.card.decision_id)}</code></h4>${raw}`
        : raw}
      ${fm.trace}${fm.nums}
      <p class="s contract">${HARNESS[fm.kind](fix.verification)} ${guarded ? `The numbers above are that recorded run, verification #${fix.verification.verification_id}. The guarded transaction is the same loop written out in order; a relay that reads on after a false lease is outside what was measured. The agent’s raw SQL calls the lease and stops there.` : "The copy is the candidate SQL as the agent wrote it."}</p>
      <div class="fixrow">${guarded ? `<button class="btn go" data-copy="fix">${ICON.check}Copy guarded transaction</button><button class="btn" data-copy="raw">Copy agent’s raw SQL</button>` : `<button class="btn go" data-copy="fix">${ICON.check}Copy tested candidate SQL</button>`}<span>Decision <code>${esc(fix.card.decision_id)}</code> · verification #${fix.verification.verification_id}</span></div>`);
  } else {
    const from = receipt?.old_verdict || card.original_verdict;
    const to = receipt?.new_verdict || card.verdict;
    const outcome = rejected ? "Rejected at submission, and the sweep left it that way." : hold ? (atSubmit ? "Still held: it was held at submission." : "The board keeps it on hold.") : "Ended approved.";
    const swept = receipt && receipt.recall_id === ctx.recall.recall_id;
    const endedApproved = tallyOf(ctx.part).kept;
    const why = receipt?.old_verdict === "reject" && receipt.new_verdict === "approve"
      ? ` One sweep never turns reject into approve, so the old verdict is left over from an earlier run of this sweep, before the decision was re-imported; reruns now overwrite it.${swept && !hold ? ` The board counts it among the ${num(endedApproved)} that ended approved; the recall summary’s kept (${num(ctx.recall.sweep.kept)}) counts only unchanged verdicts, so it leaves this one out.` : ""}`
      : "";
    const clash = conflict ? `<p class="s conflict"><b>Source conflict.</b> This receipt’s old verdict (<b>${esc(receipt.old_verdict)}</b>) differs from the decision row’s original verdict (<b>${esc(card.original_verdict)}</b>). Both are shown as stored.${why}</p>` : "";
    lastStep = step(receipt?.rerun_at, head.num, `Verdict after ${recallName(sweptBy)}`, `
      <p><b>Stored receipt: ${esc(from)} → ${esc(to)}.</b> ${outcome}</p>${clash}
      ${card.verdict === "approve" ? `<div class="fixrow"><button class="btn go" data-copy="self">${ICON.check}Copy this SQL</button></div>` : ""}`);
  }

  const ordered = card.after_recall ? [recallStep, searchStep, submitStep, measureStep, lastStep] : [searchStep, submitStep, recallStep, measureStep, lastStep];
  const headCls = atSubmit ? "hold grey" : head.cls;
  const flagText = afterName ? `Decided after ${afterName}` : "Arrived after the recall";
  const flag = card.after_recall ? `<div class="flag${hold ? "" : " g"}">${esc(flagText)}</div>` : "";
  const earlierHold = firstBy && firstBy.recall_id !== sweptBy.recall_id ? ` · first held ${utc(first.rerun_at, { seconds: true })} by ${recallName(firstBy)}` : "";
  const holdLine = earlierHold || (flipped && receipt ? ` · held ${utc(receipt.rerun_at, { seconds: true })} by ${recallName(sweptBy)}` : "");
  const cmp = comparisonOf(ctx, card.decision_id);
  const compare = cmp?.exact ? `<a class="cmplink" href="#hold=${encodeURIComponent(card.decision_id)}" data-hold="${esc(card.decision_id)}">Compare this hold with the tested fix${ICON.arrow}</a>` : "";
  return `<div class="dhead ${headCls}${flag ? " flagged" : ""}">${flag}<button class="close" data-close aria-label="Close trace"><svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" stroke-width="1.8" fill="none" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12"/></svg></button>
      <div class="state">${head.state}</div>
      <div class="tk">${esc(card.ticket)} · ${esc(L)}</div>
      <div class="who"><b>${tool}</b> · decided ${utc(card.decided_at, { seconds: true })}${holdLine}</div>
      ${outcomeMark(receipt?.outcome, atSubmit ? " · held at submission" : rejected ? " · rejected at submission" : "")}
    </div>
    <div class="dscroll">
      <p class="plain"><b>Plain English:</b> ${plainLine(card, detail, ctx, v, receipt, { hold, atSubmit, rejected })}</p><p class="onesent">${sentence}</p>${compare}
      <p class="timer">The whole decision in five steps. Times are UTC and come from stored rows; Meko searches carry no time of their own.</p>
      <ol class="steps">${ordered.map((s, i) => s.html(i + 1)).join("")}</ol>
      <p class="srcs">Decision <code>${esc(card.decision_id)}</code> · runner session <code>${esc(detail.runner_session_id)}</code>${detail.meko_conversation_id ? ` · Meko conversation <code>${shortHash(detail.meko_conversation_id)}</code>` : ""} · ${plural(detail.lineage.length, "lineage row")} in AMP <code>recall.lineage</code>${v ? ` · verification #${v.verification_id} in <code>recall.verifications</code>` : ""}${receipt ? ` · receipt in <code>recall.reruns</code>` : ""}.</p>
    </div>`;
}
