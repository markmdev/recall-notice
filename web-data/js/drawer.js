import { COMPARE_LABEL, esc, num, parseTime, plural, score3, shortHash, toolName, utc } from "./fmt.js";
import { OUTCOME, answerNote, comparisonOf, guardedClaim, hashChain, lessonSeen, receiptFor, recallName, recallsAround, relayCollision, scanDepth, tallyOf, verificationFor } from "./model.js";
import { GLYPH, collisionBars, scanBars } from "./viz.js";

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

export const fixCopy = (guarded) => (guarded ? { label: "Copy guarded transaction", done: "Guarded transaction copied." } : { label: "Copy tested fix", done: "Tested fix copied." });

export async function copyText(text, toast) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    toast(`Copy failed: ${err.message}`);
    return false;
  }
}

const OUTCOME_GLYPH = { fail: GLYPH.cross, pass: GLYPH.check, not_applicable: GLYPH.dash };

export const outcomeMark = (outcome, extra = "") => (OUTCOME[outcome] ? `<span class="outcome ${outcome}">${OUTCOME_GLYPH[outcome]}${OUTCOME[outcome]}${extra}</span>` : "");

const cell = (b, label) => `<div><b>${b}</b><span>${label}</span></div>`;
const hero = (b, label) => `<p class="hero"><b>${b}</b> ${label}</p>`;

function measured(v) {
  const c = relayCollision(v);
  if (c) {
    const wall = c.wallS != null ? cell(`${c.wallS.toFixed(2)} s`, "wall time for the run") : "";
    const rate = c.rate != null ? cell(`${c.rate} / s`, "distinct rows sent") : "";
    const lost = cell(num(c.lost), "rows lost behind the checkpoint");
    const bars = collisionBars(c);
    if (c.dup > 0) {
      return { kind: "relay", collision: c, bars, hero: hero(num(c.dup), `of ${num(c.sent)} sends were duplicates`), nums: [cell(`${(c.maxClaimMs / 1000).toFixed(2)} s`, `longest claim wait (budget ${num(c.budgetMs)} ms)`), wall, rate, lost, cell(num(c.relays.reduce((s, r) => s + r.overBudget, 0)), "claims over budget")] };
    }
    return { kind: "relay", collision: c, bars, hero: hero(num(c.distinct), "distinct sends, 0 duplicates"), nums: [wall, rate, cell(num(c.turnedAway), "lease-busy skips"), cell(`${c.maxClaimMs.toFixed(1)} ms`, `longest claim (budget ${num(c.budgetMs)} ms)`), lost] };
  }
  const s = scanDepth(v);
  if (s) {
    return { kind: "cursor", collision: null, bars: scanBars(s), hero: hero(num(s.candidate.rows), `rows scanned for a ${num(s.page)}-row page`), nums: [cell(num(s.candidate.requests), `read requests at depth ${num(s.depth)}`), cell(`${s.candidate.ms} ms`, "execution, EXPLAIN (ANALYZE, DIST)")] };
  }
  return { kind: null, collision: null, bars: "", hero: "", nums: [] };
}

const measuredHTML = (m) => `${m.hero}${m.bars}<div class="nums">${m.nums.join("")}</div>`;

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

const labRun = (v, kind) => `${HARNESS[kind](v)} Engine <code>${esc(v.engine)}</code> ${esc((v.engine_version || "").replace(/^PostgreSQL [^-]+-YB-/, ""))}: ${labSetup(v, kind)}.`;

function relayTable(c) {
  const rows = c.relays
    .map((r) => `<tr><th scope="row">${esc(r.name.replace(/^relay-/, "relay "))}</th><td>${num(r.batches)}</td><td>${num(r.rows)}</td><td>${Number(r.claimMs).toFixed(1)} ms</td><td>${num(r.turnedAway)}</td><td>${num(r.overBudget)}</td></tr>`)
    .join("");
  return `<table class="relays"><thead><tr><th scope="col">Relay</th><th scope="col">Batches</th><th scope="col">Rows</th><th scope="col">Longest claim</th><th scope="col">Lease-busy skips</th><th scope="col">Over budget</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function chainChips(ctx, seen, corrected) {
  const hashes = hashChain(ctx.chain);
  const current = hashes.at(-1);
  return hashes
    .map((h) => {
      const isSeen = h === seen;
      return `<span class="chip${isSeen && !corrected && h !== current ? " s" : ""}">${shortHash(h)}</span>${isSeen ? " <small>seen</small>" : ""}${h === current ? " <small>current</small>" : ""}`;
    })
    .join(" → ");
}

export const amendment = (r) => r.reason.replace(/^v\d+ amendment:\s*/i, "");

const byId = (ctx, id) => ctx.chain.find((r) => r.recall_id === id) || null;

function stateOf(card, receipt) {
  if (card.verdict === "reject") return { word: "Rejected", cls: "rej" };
  if (card.verdict === "hold") return { word: card.flipped_by_recall_id == null ? "Held at submission" : "Hold", cls: "hold" };
  if (receipt?.outcome === "pass") return { word: "Passed", cls: "ok" };
  if (receipt?.outcome === "not_applicable") return { word: "No applicable test", cls: "na" };
  return { word: "Approved", cls: "na" };
}

function sawLesson(read, L) {
  if (read.memory) return read.corrected ? `read the corrected lesson at rank ${read.memory.rank}` : `read ${esc(L)} at rank ${read.memory.rank}`;
  if (read.kb) return `retrieved ${esc(L)} as knowledge chunk ${shortHash(read.kb.item_id)} (chunk rank ${read.kb.rank}), with no memory row in its lineage`;
  return `matched ${esc(L)} with no memory row or knowledge chunk in its lineage`;
}

const more = (title, body) => `<details class="more"><summary>${GLYPH.chevron}<span>${title}</span></summary><div class="morebody">${body}</div></details>`;

function verdictSection({ receipt, v, m, sweptBy, atSubmit, rejected }) {
  const mark = outcomeMark(receipt?.outcome, atSubmit ? " · held at submission" : rejected ? " · rejected at submission" : "");
  const body = m.kind
    ? `${measuredHTML(m)}<p class="stamp">YugabyteDB · ${utc(v.ran_at, { seconds: true })} · verification #${v.verification_id} · rerun by ${recallName(sweptBy)}</p>`
    : `<dl class="kv">
        <dt>Built on the recalled premise</dt><dd>${receipt?.relied ? "yes" : "no"}</dd>
        <dt>Usage test</dt><dd>${esc(receipt ? usageText(receipt) : "No usage recorded.")}</dd>
        <dt>Rerun</dt><dd>${receipt?.outcome === "not_applicable" ? "no applicable test, nothing was rerun: " : ""}${esc(receipt?.summary || "—")}</dd>
      </dl>`;
  return `<section class="sec verdict"><div class="sech"><h3>Database test</h3>${mark}</div>${body}</section>`;
}

function sqlSection({ card, detail, hold, tool }) {
  const note = answerNote(detail);
  if (!detail.candidate_sql && !note) return "";
  const copy = card.verdict === "approve" && detail.candidate_sql ? `<button class="btn" data-copy="self">${GLYPH.copy}<span>Copy SQL</span></button>` : "";
  return `<section class="sec sql"><div class="sech"><h3>What it submitted</h3>${copy}</div>
      ${detail.candidate_sql ? `<pre>${markSql(detail.candidate_sql, { bad: hold ? badPatterns(detail.candidate_sql) : [] })}</pre>` : ""}
      ${note ? `<blockquote>${tool}: “${esc(note)}”</blockquote>` : ""}
    </section>`;
}

function fixSection({ card, detail, receipt, ctx, fix, fm, guarded }) {
  const cmp = comparisonOf(ctx, card.decision_id);
  const compare = cmp?.exact ? `<a class="cmplink" href="#hold=${encodeURIComponent(card.decision_id)}" data-hold="${esc(card.decision_id)}">${COMPARE_LABEL}${GLYPH.arrow}</a>` : "";
  return `<section class="sec fix"><div class="sech"><h3>The tested fix</h3></div>
      <p class="lead">${toolName(fix.card.tool)} wrote this after the recall, on ${esc(fix.card.ticket)} (${utc(fix.card.decided_at)}). ${receipt?.outcome === "fail" ? "The same rerun passed it." : "Its YugabyteDB rerun passed."}</p>
      <pre${guarded ? ' class="guarded"' : ""}>${markSql(guarded || fix.detail.candidate_sql, { baseline: detail.candidate_sql || "" })}</pre>
      <div class="acts"><button class="btn go" data-copy="fix">${GLYPH.copy}<span>${fixCopy(guarded).label}</span></button>${compare}</div>
      ${guarded ? `<p class="fine">The lease is its own statement, before anything is read. If it returns <code>false</code>, <code>ROLLBACK</code> and move to the next tenant: never read the checkpoint without it, never wait. On <code>true</code>, bind the checkpoint row as <code>$2, $3</code> and, after sending, the last sent <code>(enqueued_at, msg_id)</code> as <code>$4, $5</code>. <code>COMMIT</code> releases the lease.</p>` : ""}
      ${measuredHTML(fm)}
      <p class="stamp">YugabyteDB · ${utc(fix.verification.ran_at, { seconds: true })} · verification #${fix.verification.verification_id}</p>
    </section>`;
}

function mekoSection({ card, detail, ctx, read, tool, L }) {
  const source = read.memory || read.kb;
  const seen = read.hash;
  const current = ctx.lesson.memory_hash;
  return more("What the agent read in Meko", `
      <p>Before writing SQL, ${tool}${card.model ? ` (<code>${esc(card.model)}</code>)` : ""} ran ${plural(detail.search_count || read.searches, "context_search", "context_searches")} on the team datapack as <code>${esc(card.agent_id)}</code> and ${sawLesson(read, L)}.</p>
      <dl class="kv">
        ${source ? `<dt>Query</dt><dd class="q">“${esc(source.query)}”</dd>` : ""}
        <dt>Memory</dt><dd>${read.memory ? `<span class="chip">${shortHash(read.memory.item_id)}</span> ${esc(L)} at <b>rank ${read.memory.rank}</b>, score ${score3(read.memory.score)}` : `no memory row for ${esc(L)} in this decision’s lineage, so no version or rank is recorded`}</dd>
        ${read.kb ? `<dt>Knowledge</dt><dd>chunk <span class="chip">${shortHash(read.kb.item_id)}</span> rank ${read.kb.rank}, rerank <b>${score3(read.kb.score)}</b></dd>` : ""}
        ${read.memory ? `<dt>Hash seen</dt><dd><span class="chip${seen === current || read.corrected ? "" : " s"}">${shortHash(seen)}</span> ${seen === current ? "the current version" : `${read.corrected ? "corrected, since amended; " : "stale; "}current is <span class="chip">${shortHash(current)}</span>`}</dd>` : ""}
        <dt>Lesson by</dt><dd><code>${esc(ctx.lesson.author_agent)}</code>, approved by ${esc(ctx.lesson.approved_by || "—")}</dd>
        ${ctx.lesson.artifact_sha256 ? `<dt>Evidence</dt><dd>artifact sha-256 <span class="chip">${shortHash(ctx.lesson.artifact_sha256)}</span></dd>` : ""}
      </dl>`);
}

function sweepEntry(r, by, { card, ctx, hold, atSubmit, rejected }) {
  const did = r.verification_id == null ? "swept it on the usage test alone" : r.outcome === "not_applicable" ? "swept it; no applicable test, so nothing was rerun" : `reran it on YugabyteDB: ${esc(r.summary)}`;
  const receipt = `<b>${recallName(by)}</b> ${did}. <b>Stored receipt: ${esc(r.old_verdict)} → ${esc(r.new_verdict)}.</b>`;
  if (r.recall_id !== ctx.recall.recall_id) return receipt;
  const outcome = rejected ? "Rejected at submission, and the sweep left it that way." : hold ? (atSubmit ? "Still held: it was held at submission." : "The board keeps it on hold.") : "Ended approved.";
  if (r.old_verdict === card.original_verdict) return `${receipt} ${outcome}`;
  const why = r.old_verdict === "reject" && r.new_verdict === "approve"
    ? ` One sweep never turns reject into approve, so the old verdict is left over from an earlier run of this sweep, before the decision was re-imported; reruns now overwrite it.${hold ? "" : ` The board counts it among the ${num(tallyOf(ctx.part).kept)} that ended approved; the recall summary’s kept (${num(ctx.recall.sweep.kept)}) counts only unchanged verdicts, so it leaves this one out.`}`
    : "";
  return `${receipt} ${outcome}<span class="conflict"><b>Source conflict.</b> This receipt’s old verdict (<b>${esc(r.old_verdict)}</b>) differs from the decision row’s original verdict (<b>${esc(card.original_verdict)}</b>). Both are shown as stored.${why}</span>`;
}

function recallEntry(r) {
  const knowledge = r.kb_document_id ? ` · knowledge doc <span class="chip">${shortHash(r.kb_document_id)}</span> ${plural(r.kb_chunks ?? 0, "chunk")}${r.superseded_kb_document_id ? `, replaced <span class="chip s">${shortHash(r.superseded_kb_document_id)}</span>` : ""}` : "";
  const trace = r.trace_message_id ? ` · trace message <span class="chip">${shortHash(r.trace_message_id)}</span>` : "";
  return `<b>${recallName(r)}</b> ${esc(r.recalled_by || "The maintainer")}: ${esc(amendment(r))}.<small>memory <span class="chip">${shortHash(r.memory_hash_before)}</span> → <span class="chip">${shortHash(r.memory_hash_after)}</span>${knowledge}${trace}</small>`;
}

function historySection(f) {
  const { card, detail, ctx, read } = f;
  const { before, after } = recallsAround(ctx.chain, card.decided_at);
  const when = before ? `after ${recallName(before)}${after ? ` and before ${recallName(after)}` : ""}` : after ? `before ${recallName(after)}` : "before any recall";
  const sweeps = detail.reruns.map((r) => ({ r, by: byId(ctx, r.recall_id) })).filter((x) => x.by);
  const entries = [
    { at: card.decided_at, cls: "", html: `<b>Decided ${when}.</b> ${card.original_verdict === "approve" ? "The approval check passed it onto the release board." : `First verdict: ${esc(card.original_verdict)}.`}` },
    ...ctx.chain.map((r) => ({ at: r.recalled_at, cls: "r", html: recallEntry(r) })),
    ...sweeps.map(({ r, by }) => ({ at: r.rerun_at, cls: r.new_verdict === "hold" ? "y" : r.new_verdict === "approve" ? "g" : "", html: sweepEntry(r, by, f) })),
  ];
  const order = (x) => parseTime(x.at)?.getTime() ?? Infinity;
  const rows = entries
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => order(a) - order(b) || a.i - b.i)
    .map((x) => `<li class="${x.cls}"><time datetime="${esc(x.at)}">${utc(x.at, { seconds: true })}</time><p>${x.html}</p></li>`)
    .join("");
  return more("Recall history", `
      <p>Meko memory <span class="chip">${shortHash(ctx.lesson.meko_memory_id)}</span> was updated in place under one id: ${chainChips(ctx, read.hash, read.corrected)}. In this recording, every Claude Code and Codex run decided after a recall retrieved the corrected text.</p>
      <p class="premise">Original lesson: “${esc(ctx.lesson.premise)}”</p>
      <ol class="hist">${rows}</ol>`);
}

function labSection({ card, detail, receipt, v, m, fix, fm, guarded }) {
  const run = m.kind ? `<p>${labRun(v, m.kind)}</p>${m.collision ? relayTable(m.collision) : ""}<p class="fine">Usage test: ${esc(receipt?.usage_reason ? usageText(receipt) : "none recorded")}.</p>` : "";
  const fixRun = fix
    ? `<h4>The tested fix’s run</h4>
      <p>${labRun(fix.verification, fm.kind)} ${guarded ? `The fix’s numbers are that recorded run, verification #${fix.verification.verification_id}. The guarded transaction is the same loop written out in order; a relay that reads on after a false lease is outside what was measured. The agent’s raw SQL calls the lease and stops there.` : "The copy is the candidate SQL as the agent wrote it."}</p>
      ${fm.collision ? relayTable(fm.collision) : ""}
      ${guarded ? `<h4>Agent’s candidate SQL · decision <code>${esc(fix.card.decision_id)}</code></h4><pre>${markSql(fix.detail.candidate_sql, { baseline: detail.candidate_sql || "" })}</pre><div class="acts"><button class="btn" data-copy="raw">${GLYPH.copy}<span>Copy agent’s raw SQL</span></button></div>` : ""}`
    : "";
  return more("Lab setup", `
      ${run}${fixRun}
      <p class="fine">Times are UTC and come from stored rows. Meko searches carry no time of their own: the ledger stores search order, rank and score, not a time per search. Bars count batches, sends and rows; they are not drawn to time.</p>
      <p class="fine">Decision <code>${esc(card.decision_id)}</code> · runner session <code>${esc(detail.runner_session_id)}</code>${detail.meko_conversation_id ? ` · Meko conversation <code>${shortHash(detail.meko_conversation_id)}</code>` : ""} · ${plural(detail.lineage.length, "lineage row")} in AMP <code>recall.lineage</code>${v ? ` · verification #${v.verification_id} in <code>recall.verifications</code>` : ""}${receipt ? ` · receipt in <code>recall.reruns</code>` : ""}.</p>`);
}

export function drawerHTML(detail, ctx) {
  const card = detail.card;
  const receipt = receiptFor(detail, ctx.recall.recall_id);
  const v = receipt ? verificationFor(detail, receipt.recall_id) : null;
  const read = lessonSeen(detail, ctx);
  const hold = card.verdict === "hold";
  const rejected = card.verdict === "reject";
  const atSubmit = hold && card.flipped_by_recall_id == null;
  const fix = hold ? ctx.fix : null;
  const f = {
    card, detail, ctx, receipt, v, read, hold, rejected, atSubmit, fix,
    L: ctx.recall.lesson_key,
    tool: toolName(card.tool),
    sweptBy: byId(ctx, receipt?.recall_id) || ctx.recall,
    m: measured(v),
    fm: fix ? measured(fix.verification) : null,
    guarded: fix ? guardedClaim(fix.detail.candidate_sql) : null,
  };
  const state = stateOf(card, receipt);
  const readFix = hold && !atSubmit && card.after_recall && read.corrected;
  return `<header class="dhead ${state.cls}">
      <div class="did">
        <div class="stline"><div class="state">${state.word}</div>${readFix ? `<span class="flag">read the fix</span>` : ""}</div>
        <p class="meta"><span class="tk">${esc(card.ticket)}</span><span class="who">${f.tool}</span><time datetime="${esc(card.decided_at)}">${utc(card.decided_at, { seconds: true })}</time></p>
      </div>
      <button class="close" data-close aria-label="Close evidence">${GLYPH.close}</button>
    </header>
    <div class="dscroll">
      <p class="plain"><b>Plain English:</b> ${plainLine(card, detail, ctx, v, receipt, f)}</p>
      ${verdictSection(f)}
      ${sqlSection(f)}
      ${fix ? fixSection(f) : ""}
      <div class="mores">${mekoSection(f)}${historySection(f)}${labSection(f)}</div>
    </div>`;
}

export const renderDrawer = (ctx) => drawerHTML(ctx.detail, ctx);

const COPIED = { fix: (ctx) => fixCopy(guardedClaim(ctx.fix?.detail.candidate_sql)).done, raw: () => "Agent’s raw SQL copied.", self: () => "SQL copied.", link: () => "Link copied." };
const RESTORE = new WeakMap();

function copySource(kind, ctx) {
  if (kind === "link") return location.href;
  const fixSql = ctx.fix?.detail.candidate_sql;
  const sql = kind === "fix" ? guardedClaim(fixSql) || fixSql : kind === "raw" ? fixSql : ctx.detail?.candidate_sql;
  return sql ? `${sql.trim()}\n` : null;
}

async function copy(btn, ctx) {
  const kind = btn.dataset.copy;
  const text = copySource(kind, ctx);
  if (!text || !(await copyText(text, ctx.toast))) return;
  const was = RESTORE.get(btn) || { label: btn.innerHTML, timer: null };
  clearTimeout(was.timer);
  btn.style.minWidth = `${btn.offsetWidth}px`;
  btn.dataset.done = "1";
  btn.innerHTML = `${GLYPH.check}<span>Copied</span>`;
  ctx.toast(COPIED[kind](ctx));
  RESTORE.set(btn, {
    label: was.label,
    timer: setTimeout(() => {
      delete btn.dataset.done;
      btn.innerHTML = was.label;
      RESTORE.delete(btn);
    }, 2000),
  });
}

export function bindDrawer(root, ctx) {
  root.onclick = (e) => {
    const hit = (selector) => e.target.closest(selector);
    const plain = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey;
    const copyButton = hit("[data-copy]");
    const hold = hit("[data-hold]");
    const card = hit("[data-card]");
    if (hit("[data-close]")) {
      e.preventDefault();
      ctx.closeCard();
    } else if (copyButton) {
      e.preventDefault();
      copy(copyButton, ctx);
    } else if (hold && plain) {
      e.preventDefault();
      ctx.openCompare(hold.dataset.hold, hold);
    } else if (card && plain) {
      e.preventDefault();
      ctx.openCard(card.dataset.card, card);
    }
  };
}
