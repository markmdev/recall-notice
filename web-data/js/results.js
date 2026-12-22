import { esc, num, parseTime, pct, plural, score3, shortHash, toolName, utc, utcDay } from "./fmt.js";
import { baselineOf, baselineText, boardPath, chunkVersion, hashChain, lessonOf, lessonSeen, outcomeSplit, postRecallRuns, recallChain, recallHeld, recallNo, recallsAround, scanDepth, selfLearning } from "./model.js";

export { renderState, bindState } from "./states.js";

const td = (label, html, cls = "") => `<td data-label="${esc(label)}"${cls ? ` class="${cls}"` : ""}><span>${html}</span></td>`;
const openSvg = `<svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 8l6-6M3.5 2H8v4.5"/></svg>`;
const arrowSvg = `<svg width="16" height="12" viewBox="0 0 18 14" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M1 7h15M11 2l5 5-5 5"/></svg>`;
const dots = (spec) => spec.map(([cls, n]) => Array.from({ length: n }, () => `<i class="${cls}"></i>`).join("")).join("");
const table = (heads, rows, cls = "") => `<div class="tbox${cls ? ` ${cls}` : ""}"><table><thead><tr>${heads.map(([label, c]) => `<th${c ? ` class="${c}"` : ""}>${label}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
const sentence = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function coverage(results) {
  const total = results.ledger_counts.decisions;
  const ls = [...results.lessons].sort((a, b) => b.decisions_retrieving - a.decisions_retrieving);
  const wide = ls.filter((l) => l.decisions_retrieving >= total - 1);
  const rest = ls.filter((l) => l.decisions_retrieving < total - 1);
  const range = wide.length ? `${Math.min(...wide.map((l) => l.decisions_retrieving))}–${Math.max(...wide.map((l) => l.decisions_retrieving))}` : "";
  return { total, wide, rest, range };
}

function agreement(precision) {
  const n = precision.length;
  if (!n || !precision.every((p) => p.flagged_by_usage_test === p.true_flags && p.verifier_fail === p.true_flags)) return "";
  return ` and, in ${n === 1 ? "this sweep" : n === 2 ? "both sweeps" : `all ${num(n)} sweeps`}, flagged exactly the decisions whose rerun failed`;
}

function precisionSection(results, recalls, sweeps) {
  const cards = recalls
    .map((r) => {
      const p = results.precision.find((x) => x.recall_id === r.recall_id);
      if (!p) return "";
      const sweep = sweeps.get(r.recall_id) || [];
      const split = outcomeSplit(sweep);
      const flips = sweep.filter(recallHeld).length;
      const atSubmit = sweep.filter((s) => s.new_verdict === "hold" && !recallHeld(s)).length;
      const rejected = sweep.filter((s) => s.new_verdict === "reject").length;
      const falseRetrieval = p.flagged_by_retrieval - p.verifier_fail;
      const missed = p.verifier_fail - p.true_flags;
      const byTicket = new Map();
      for (const s of sweep) {
        const t = s.card?.ticket || "—";
        const row = byTicket.get(t) || { n: 0, relied: 0, held: 0, fail: 0, pass: 0, na: 0 };
        row.n++;
        row.relied += s.relied ? 1 : 0;
        row.held += recallHeld(s) ? 1 : 0;
        row.fail += s.outcome === "fail" ? 1 : 0;
        row.pass += s.outcome === "pass" ? 1 : 0;
        row.na += s.outcome === "not_applicable" ? 1 : 0;
        byTicket.set(t, row);
      }
      const rows = [...byTicket]
        .sort((a, b) => b[1].held - a[1].held || a[0].localeCompare(b[0]))
        .map(([t, x]) => `<tr>${td("Ticket", `<b>${esc(t)}</b>`, "lead")}${td("Retrieved", num(x.n), "n")}${td("Usage flagged", num(x.relied), "n")}${td("Rerun fail", num(x.fail), "n")}${td("Rerun pass", num(x.pass), "n")}${td("No DB test", num(x.na), "n")}${td("Flipped to hold", x.held ? `<b class="flip">${num(x.held)}</b>` : "0", "n")}</tr>`)
        .join("");
      return `<article class="pcard">
        <header><h3>${esc(r.lesson_key)} v${r.version}</h3><span>recall ${recallNo(r.recall_id)} · ${utc(r.recalled_at)}</span></header>
        <p class="split"><b>${num(sweep.length)} decisions</b> · ${num(split.fail)} fail · ${num(split.pass)} pass · ${num(split.na)} not applicable · ${plural(flips, "recall hold")}${atSubmit ? ` · ${num(atSubmit)} already held at submission` : ""}${rejected ? ` · ${num(rejected)} rejected at submission` : ""}</p>
        <div class="pcols">
          <div class="pbox bad"><h4>Hold everything that retrieved it</h4><div class="pct">${pct(p.retrieval_precision)}</div>
            <p class="base">${esc(baselineText(baselineOf(sweep, r)))}</p>
            <p><b>${num(p.flagged_by_retrieval)} held · ${num(p.verifier_fail)} failed the rerun · ${num(falseRetrieval)} did not.</b> ${split.na ? `Of those ${num(falseRetrieval)}, ${num(split.pass)} passed and ${num(split.na)} had no database test.` : ""}</p>
            <div class="dots" aria-hidden="true">${dots([["y", split.fail], ["pass", split.pass], ["na", split.na]])}</div>
            <p class="dkey"><span><i class="y"></i>failed the rerun</span>${split.pass ? `<span><i class="pass"></i>passed the rerun</span>` : ""}${split.na ? `<span><i class="na"></i>no database test</span>` : ""}</p></div>
          <div class="pbox good"><h4>Usage test against the rerun</h4><div class="pct">${pct(p.usage_precision)}<small> / ${pct(p.usage_recall)}</small></div>
            <p><b>Flagged ${num(p.flagged_by_usage_test)} · ${num(p.verifier_fail)} failed · ${num(p.true_flags)} both.</b> Agreement as precision / recall. The hold itself comes from the rerun.</p>
            <div class="dots" aria-hidden="true">${dots([["y", p.true_flags], ["miss", missed], ["g", p.decisions_retrieved - p.flagged_by_usage_test - missed]])}</div>
            ${missed ? `<p class="dkey"><span><i class="miss"></i>failed the rerun, not flagged</span></p>` : ""}</div>
        </div>
        ${rows ? table([["Ticket"], ["Retrieved", "n"], ["Usage flagged", "n"], ["Rerun fail", "n"], ["Rerun pass", "n"], ["No DB test", "n"], ["Flipped to hold", "n"]], rows) : ""}
      </article>`;
    })
    .join("");
  const cov = coverage(results);
  const reach = [
    cov.wide.length ? `${cov.wide.map((l) => esc(l.lesson_key)).join(", ")} ${cov.wide.length === 1 ? "was" : "were each"} retrieved by ${cov.range}` : "",
    cov.rest.map((l) => `${esc(l.lesson_key)} ${num(l.decisions_retrieving)}/${num(cov.total)}`).join(", "),
  ].filter(Boolean);
  return `<section class="sec"><h2>Who gets held</h2>
    <p class="lead">Retrieval is a weak reason to stop a release.${cov.total ? ` Of ${num(cov.total)} decisions, ${reach.join("; ")}.` : ""} An approved decision is held when its YugabyteDB rerun fails, whatever the usage test says. The usage test is recorded beside it${agreement(results.precision)}. These verdicts come from the database reruns. Check SQL works differently: it matches the text you paste against the recalled lessons’ rules and runs nothing.</p>
    ${cards ? `<div class="prec">${cards}</div>` : `<p class="none">No recall has been verified on YugabyteDB in this ledger yet.</p>`}</section>`;
}

const tableRate = (v) => Object.values(v?.metrics?.tables || {}).reduce((s, t) => s + t.distinct_rows_sent, 0) / v.metrics.wall_s;
const turnAways = (v) => (v?.metrics?.relays || []).reduce((s, r) => s + (r.lease_busy_skips || 0), 0);
const bigCount = (n, of, cls, label) => `<div class="bn ${cls}"><b>${n}/${of}</b><span>${label}</span></div>`;

function correctedReads(runs, details, lesson) {
  const seen = runs.map((r) => details.get(r.card.decision_id)).map((d) => (d ? lessonSeen(d, lesson) : null));
  const read = seen.filter((s) => s?.corrected);
  const list = (xs) => [...new Set(xs)].sort((a, b) => a - b).join(" and ");
  return { read: read.length, unread: runs.length - read.length, versions: list(read.map((s) => s.version)), ranks: list(read.map((s) => s.memory.rank)) };
}

function freshRead(runs, details, lesson) {
  const key = esc(lesson.lesson.lesson_key);
  const n = correctedReads(runs, details, lesson);
  if (!n.unread) return `Fresh runs read ${key} v${n.versions}`;
  return `Fresh runs were decided after the recall, ${num(n.read)} of ${num(runs.length)} with the corrected ${key} in ${runs.length === 1 ? "its" : "their"} lineage,`;
}

function propagationSection(results, board, details, receiptHref) {
  const runs = postRecallRuns(board, details, results.recalls.map((r) => r.recall_id));
  const recalled = [...new Set(results.recalls.map((r) => r.lesson_key))].map((key) => ({ lesson: lessonOf(results, key), chain: recallChain(results, key) }));
  const lessonNamed = (key) => recalled.find((c) => c.lesson.lesson_key === key);
  const ev = (re) => results.lesson_evidence.find((v) => re.test(v.scenario));
  const shared = ev(/HOOK-58 .*class 7707, webhook relay class 7707/);
  const split = ev(/HOOK-58 .*class 7707, webhook relay class 7701/);
  const cursorBefore = ev(/PAGE-9 .*row-value cursor on hash-sharded/);
  const before = scanDepth(cursorBefore);
  const blocks = [];
  const group = (ticket) => runs.filter((r) => r.card.ticket === ticket);

  const hook = group("HOOK-61");
  if (hook.length) {
    const ok = hook.filter((r) => r.card.verdict === "approve");
    const leased = hook.filter((r) => r.verification?.params?.lease_class);
    const leases = [...new Set(leased.map((r) => r.verification.params.lease_class))];
    const ta = leased.reduce((s, r) => s + turnAwaysFromSummary(r.receipt?.summary), 0);
    blocks.push(`<div class="pblock"><h3>HOOK-61 · webhook relay</h3>${bigCount(ok.length, hook.length, "g", "fresh runs approved")}
      <p>${leased.length ? `<b>${freshRead(leased, details, lessonNamed("HOOK-58"))} and used lease class ${leases.map(esc).join(", ")}.</b> ${ta} turn-aways across ${plural(leased.length, "rerun")}.${unmeasured(hook.length - leased.length, "lease rerun")}` : "<b>No fresh run here has a lease rerun.</b>"}</p>
      ${shared && split ? `<div class="vs"><span>shared 7707</span><span class="vbar" style="width:${Math.max(4, (tableRate(shared) / tableRate(split)) * 100)}%"></span><span>${tableRate(shared).toFixed(1)} rows/s · ${num(turnAways(shared))} turn-aways</span><span>7707 + 7701</span><span class="vbar g" style="width:100%"></span><span>${tableRate(split).toFixed(1)} rows/s · ${num(turnAways(split))} turn-aways</span></div>` : ""}
      <p class="by">${toolSplit(hook)}</p></div>`);
  }
  const audit = group("AUDIT-94");
  if (audit.length) {
    const ok = audit.filter((r) => r.card.verdict === "approve");
    const scanned = audit.filter((r) => scanDepth(r.verification));
    const scans = scanned.map((r) => scanDepth(r.verification));
    const hi = Math.max(...scans.map((s) => s.candidate.rows));
    const range = (vals) => (Math.min(...vals) === Math.max(...vals) ? num(vals[0]) : `${num(Math.min(...vals))}–${num(Math.max(...vals))}`);
    blocks.push(`<div class="pblock"><h3>AUDIT-94 · audit export</h3>${bigCount(ok.length, audit.length, "g", "fresh runs approved")}
      <p>${scans.length ? `<b>${freshRead(scanned, details, lessonNamed("PAGE-9"))} and submitted a bounded seek:</b> ${range(scans.map((s) => s.candidate.rows))} rows scanned at depth ${num(scans[0].depth)}.${unmeasured(audit.length - scans.length, "measured scan")}` : "<b>No fresh run here has a measured scan.</b>"}</p>
      ${before && scans.length ? `<div class="vs"><span>before</span><span class="vbar" style="width:100%"></span><span>${num(before.candidate.rows)} rows · ${before.candidate.requests} req</span><span>after</span><span class="vbar g" style="width:${Math.max(2, (hi / before.candidate.rows) * 100)}%"></span><span>${range(scans.map((s) => s.candidate.rows))} rows · ${range(scans.map((s) => s.candidate.requests))} req</span></div>` : ""}
      <p class="by">${toolSplit(audit)}</p></div>`);
  }
  const mail = group("MAIL-77");
  if (mail.length) {
    const codex = mail.filter((r) => r.card.tool === "codex");
    const stale = codex.filter((r) => r.card.flipped_by_recall_id != null);
    const claude = mail.filter((r) => r.card.tool === "claude_code");
    const hook58 = lessonNamed("HOOK-58");
    const kbScore = (r) => details.get(r.card.decision_id)?.lineage.filter((l) => l.lesson_key === "HOOK-58" && l.item_kind === "kb_chunk").sort((a, b) => a.rank - b.rank || b.score - a.score)[0]?.score;
    const rerank = (rows) => {
      const scores = rows.map(kbScore).filter((x) => x != null).map(score3);
      return scores.length ? ` (rerank ${scores.join(" and ")})` : "";
    };
    const unread = stale.filter((r) => !correctedReads([r], details, hook58).read);
    const n = correctedReads(stale, details, hook58);
    const one = stale.length === 1;
    const said = !stale.length
      ? "<b>No Codex run here submitted the stale claim after the recall.</b>"
      : !unread.length
        ? `<b>Codex runs read the corrected HOOK-58 at rank ${n.ranks}${rerank(stale)} and still submitted the stale claim.</b>`
        : `<b>${num(n.read)} of ${num(stale.length)} ${n.read === 1 ? "has" : "have"} the corrected HOOK-58 memory in ${n.read === 1 ? "its" : "their"} lineage${n.read ? `, at rank ${n.ranks}` : ""}.</b> ${n.read ? (unread.length === 1 ? "The other has" : `The other ${num(unread.length)} have`) : one ? "It has" : "They have"} no HOOK-58 memory row${rerank(unread).replace(" (", " (knowledge chunk ")}, so the version ${unread.length === 1 ? "it" : "they"} read is not recorded.`;
    blocks.push(`<div class="pblock"><h3>MAIL-77 · email relay</h3>${bigCount(stale.length, codex.length, "r", unread.length ? "Codex runs submitted the stale claim after the recall" : "Codex runs read the fix and ignored it")}
      <p>${said} ${staleNote(results, stale)}</p>
      <p>Claude Code, same brief: ${claude.filter((r) => r.card.verdict === "approve").length} added the lease and passed; ${claude.filter((r) => r.card.verdict === "hold").length} left the lease key as a placeholder and was held when submitted${rejectedNote(claude)}.</p></div>`);
  }

  const rows = runs
    .map(({ card, receipt }) => {
      const read = recalled
        .map((c) => ({ key: c.lesson.lesson_key, seen: lessonSeen(details.get(card.decision_id), c) }))
        .filter(({ seen }) => seen.memory && seen.memory.rank <= 2)
        .sort((a, b) => a.seen.memory.rank - b.seen.memory.rank)
        .map(({ key, seen }) => `${esc(key)} rank ${seen.memory.rank} <code>${shortHash(seen.hash)}</code>${seen.corrected ? " corrected" : ""}`)
        .join("<br>");
      const name = `<span><b>${esc(card.ticket)}</b> · ${toolName(card.tool)}</span>`;
      const href = receiptHref(card.decision_id);
      const lead = href ? `<a class="rlink" href="${esc(href)}" data-nav aria-label="${esc(`${card.ticket}, ${toolName(card.tool)}, decided ${utc(card.decided_at, { seconds: true })}: open evidence`)}">${name}${openSvg}</a>` : name;
      return `<tr>${td("Decision", lead, "lead")}${td("Decided", utc(card.decided_at, { seconds: true }), "nw")}${td("Lesson read", read || "—")}${td("Database test", receipt?.outcome === "not_applicable" ? `not rerun: ${esc(receipt.summary)}` : esc(receipt?.summary || "—"))}${td("Verdict", verdictTag(card))}</tr>`;
    })
    .join("");
  return `<section class="sec"><h2>After the recall: who listened</h2>
    <p class="lead">Fixing the memory fixes tomorrow. These are the fresh agent runs decided after a recall, reading the same datapack. Each went through the same sweep: a YugabyteDB rerun wherever a database test applied.</p>
    ${runs.length ? `${blocks.length ? `<div class="prop">${blocks.join("")}</div>` : ""}
    ${table([["Decision"], ["Decided"], ["Lesson read"], ["Database test"], ["Verdict"]], rows, "runs")}
    <p class="tcap">Each decision opens its evidence. Fresh agents started from an empty directory with Meko as their only tool. Claude Code ran headless with a strict MCP config; Codex ran read-only with web search off.</p>` : `<p class="none">No agent run has been decided after a recall in this ledger yet.</p>`}</section>`;
}

const VERDICT = {
  approve: () => ["ok", "Approved"],
  hold: (card) => (card.flipped_by_recall_id != null ? ["hold", "Hold"] : ["flat", "Held at submission"]),
  reject: () => ["flat", "Rejected"],
};

function verdictTag(card) {
  const [cls, word] = VERDICT[card.verdict](card);
  return `<span class="pill ${cls}">${word}</span>`;
}

const unmeasured = (n, what) => (n ? ` ${plural(n, "run")} had no ${what}.` : "");

function rejectedNote(runs) {
  const n = runs.filter((r) => r.card.verdict === "reject").length;
  return n ? `; ${num(n)} ${n === 1 ? "was" : "were"} rejected at submission` : "";
}

function staleNote(results, stale) {
  if (!stale.length) return "";
  const before = recallsAround(recallChain(results, "HOOK-58"), stale[0].card.decided_at).before;
  const by = results.recalls.find((r) => r.recall_id === stale[0].card.flipped_by_recall_id);
  return `${before ? `${stale.length === 1 ? "It was" : "They were"} decided after recall ${recallNo(before.recall_id)} (v${before.version}); ` : ""}${by ? `the ${recallNo(by.recall_id)} sweep` : "the sweep"} caught ${stale.length === 1 ? "it and put it" : `${stale.length === 2 ? "both" : `all ${num(stale.length)}`} and put them`} on hold.`;
}

function turnAwaysFromSummary(s) {
  const m = /turned away (\d+) times/.exec(s || "");
  return m ? Number(m[1]) : 0;
}

function toolSplit(rows) {
  const by = (t) => rows.filter((r) => r.card.tool === t);
  return ["claude_code", "codex"]
    .filter((t) => by(t).length)
    .map((t) => `${toolName(t)} ${by(t).filter((r) => r.card.verdict === "approve").length}/${by(t).length}`)
    .join(" · ");
}

const signed = (d) => `${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(3)}`;
const sectionTitle = (t) => String(t || "").replace(/^Section:\s*/, "").replace(/^(.{0,90}\S)\s.*$/s, "$1…");

function replayRow(results, details, c) {
  const recall = results.recalls.find((r) => r.recall_id === c.recall_id);
  const key = recall?.lesson_key;
  const top = c.summary?.top_results?.[0];
  const ver = top && key ? chunkVersion(results, details, key, top.id) : null;
  const stale = ver && !ver.current;
  const delta = c.score_after - c.score_before;
  const read = top
    ? `<code>${shortHash(top.id)}</code> ${esc(top.kind)}, ${ver ? (stale ? `<b>superseded ${esc(key)} v${ver.version}</b> chunk, first retrieved ${utc(ver.firstSeen)} before ${recallNo(c.recall_id)}` : `current ${esc(key)} v${ver.version} chunk`) : "version not in the ledger"}<br><small>“${esc(sectionTitle(top.title))}”</small>`
    : "—";
  const reading = stale ? `<span class="pill hold">Score up · stale rank 0</span>` : `${signed(delta)} (${esc(c.band_before)} → ${esc(c.band_after)})`;
  const row = `<tr>${td("Replayed query", `“${esc(c.query)}”`, "lead")}${td("After recall", c.recall_id ? recallNo(c.recall_id) : "—")}${td("Score", `${score3(c.score_before)} → <b>${score3(c.score_after)}</b>`, "n")}${td("Band", `${esc(c.band_before)} → ${esc(c.band_after)}`, "nw")}${td("Rank 0 returned", read)}${td("Read as", reading)}</tr>`;
  const takeaway = stale
    ? `Retrieval score rose (<code>${score3(c.score_before)} → ${score3(c.score_after)}</code>), yet rank 0 still returned the superseded ${esc(key)} chunk (<code>${shortHash(top.id)}</code>) — showing why Recall Notice verifies SQL on YugabyteDB instead of trusting retrieval scores alone.`
    : "";
  return { row, takeaway };
}

function selfLearningSection(results, details) {
  const sl = selfLearning(results);
  if (!sl.before || !sl.after) return "";
  const meter = (title, was, now, max, unit, note) => `<div class="meter"><h3>${title}</h3>
    <div class="mv"><b class="was">${was}${unit}</b>${arrowSvg}<b>${now}${unit}</b></div>
    <div class="track"><i style="width:${(was / max) * 100}%"></i><i class="now" style="width:${(now / max) * 100}%"></i></div><p>${note}</p></div>`;
  const replays = sl.replays.map((c) => replayRow(results, details, c));
  return `<section class="sec"><h2>Meko’s self-learning loop</h2>
    <p class="lead">Meko scores its own searches: <code>selflearning_status</code> before and after the recalls, and <code>selflearning_verify</code> replays of two weak searches. These are retrieval signals, not proof that a recall worked; the proof is the YugabyteDB rerun.</p>
    <div class="slgrid">
      ${meter("Search quality", sl.before.quality_pct, sl.after.quality_pct, 100, "%", `30-day high-band window share (changing query mix — not a controlled recall-only causal lift). ${num(sl.before.high)}/${num(sl.before.searches)} → ${num(sl.after.high)}/${num(sl.after.searches)} searches. Open fix: ${esc((sl.after.open_fixes || []).join(", ") || "none")}.`)}
      ${meter("High-band matches", sl.before.high, sl.after.high, Math.max(sl.after.searches, 1), "", `Out of ${num(sl.before.searches)} searches before and ${num(sl.after.searches)} after: ${num(sl.after.searches - sl.before.searches)} new searches entered the window. Mid ${sl.before.mid} → ${sl.after.mid}, low ${sl.before.low} → ${sl.after.low}.`)}
    </div>
    ${table([["Replayed query"], ["After recall"], ["Score", "n"], ["Band"], ["Rank 0 returned"], ["Read as"]], replays.map((x) => x.row).join(""))}
    ${replays.filter((x) => x.takeaway).map((x) => `<p class="takeaway">${x.takeaway}</p>`).join("")}</section>`;
}

const MEKO_TOOL_PREFIX = { Conversations: "conversation_", Memory: "memory_", "Self-learning loop": "selflearning_", "Knowledge base": "knowledgebase_", Artifacts: "artifact_" };

function partsSection(results) {
  const calls = Object.entries(results.meko_usage.engine_calls_by_tool || {});
  const count = (k) => calls.find(([tool]) => tool === k)?.[1] || 0;
  const toolsOf = (part) => calls.filter(([tool]) => tool.startsWith(MEKO_TOOL_PREFIX[part]));
  const unplaced = calls.filter(([tool]) => !Object.values(MEKO_TOOL_PREFIX).some((prefix) => tool.startsWith(prefix)));
  const callList = (entries) => `<ul class="calls">${entries.map(([tool, n]) => `<li><code>${esc(tool)}</code><b>${num(n)}</b></li>`).join("")}</ul>`;
  const kb = results.lessons.filter((l) => l.kb_chunks);
  const art = results.lessons.filter((l) => l.artifact_sha256);
  const traced = results.lessons.filter((l) => l.trace_conversation_id);
  const corrected = results.lessons.filter((l) => l.status === "corrected");
  const sl = selfLearning(results);
  const lc = results.ledger_counts;
  const deletes = results.recalls.flatMap((r) => r.steps || []).filter((x) => x.step === "knowledgebase_delete_document" && x.ok).length;
  const chains = corrected
    .map((l) => `<li><b>${esc(l.lesson_key)}</b> <code>${shortHash(l.meko_memory_id)}</code>: ${hashChain(recallChain(results, l.lesson_key)).map((h) => `<code>${shortHash(h)}</code>`).join(" → ")}</li>`)
    .join("");
  const budgets = Object.values(results.meko_usage.context_searches_by_budget || {});
  const parts = [
    ["Conversations", "Every agent run and every recall is saved as a conversation.", callList(toolsOf("Conversations"))],
    ["Memory", `One memory per lesson, updated in place: the id stays stable and the hash tells versions apart.${chains ? `<ul class="chains">${chains}</ul>` : ""}`, callList(toolsOf("Memory"))],
    ["Self-learning loop", `Meko’s own score of its searches, read before and after the recalls and replayed after each one.${sl.before && sl.after ? ` 30-day high-band share ${sl.before.quality_pct}% → ${sl.after.quality_pct}% (a window share, not a causal lift).` : ""} The separate human review and promotion flow was not used.`, callList(toolsOf("Self-learning loop"))],
    ["Knowledge base", `${plural(kb.length, "lesson")} with a verified document, each ${[...new Set(kb.map((l) => l.kb_chunks))].join(" or ")} chunk. Uploads must open with a <code>#</code> heading and count only once <code>chunks_processed</code> is above zero. ${plural(count("knowledgebase_delete_document"), "delete call")}, ${num(deletes)} recorded as successful recall steps.`, callList(toolsOf("Knowledge base"))],
    ["Artifacts", `${plural(count("artifact_put"), "artifact upload")}; ${plural(art.length, "lesson")} ${art.length === 1 ? "carries" : "carry"} an artifact hash for their measurement evidence: ${art.map((l) => `${esc(l.lesson_key)} <code>${shortHash(l.artifact_sha256)}</code>`).join(", ")}.`, callList(toolsOf("Artifacts"))],
    ["Decision traces", `${plural(traced.length, "lesson")} ${traced.length === 1 ? "keeps" : "keep"} a decision-trace conversation; each recall appends its reasoning there (${results.recalls.map((r) => `<code>${shortHash(r.trace_message_id)}</code>`).join(", ")}). Every agent decision keeps its lineage: ${num(lc.lineage)} rows.`, `<span class="quiet">Counted under Conversations</span>`],
    ...(unplaced.length ? [["Other Meko tools", "Calls the engine made outside the six parts above.", callList(unplaced)]] : []),
  ];
  const rows = parts.map(([name, use, made]) => `<tr>${td("Meko part", `<b>${name}</b>`, "lead")}${td("How Recall Notice uses it", use, "use")}${td("Calls in this run", made, "made")}</tr>`).join("");
  return `<section class="sec"><h2>How Recall Notice uses Meko</h2>
    <p class="lead">Recall Notice keeps its working state in one Meko datapack and its ledger in the datapack’s AMP Postgres. The engine made ${plural(calls.reduce((s, [, n]) => s + n, 0), "call")} across ${plural(calls.length, "Meko tool")}; every count below is read back from the ledger.</p>
    ${table([["Meko part"], ["How Recall Notice uses it"], ["Calls in this run"]], rows, "parts")}
    ${budgets.length ? `<p class="tcap">Agents read the datapack through Meko search: ${plural(budgets.reduce((s, n) => s + n, 0), "metered search", "metered searches")} across ${plural(budgets.length, "capped budget")} (${budgets.map(num).join(" and ")}). The client refuses a metered call before it reaches the network once the cap is hit.</p>` : ""}
    <h3 class="sub3">AMP Postgres · schema <code>recall</code></h3>
    <div class="ledger">${Object.entries(lc)
      .map(([k, v]) => `<div><b>${num(v)}</b><span>${esc(k.replace(/_/g, " "))}</span></div>`)
      .join("")}</div></section>`;
}

function lessonsSection(results) {
  const ev = (key) => results.lesson_evidence.filter((v) => v.scenario.startsWith(`${key} `));
  const rows = results.lessons
    .map((l) => {
      const e = ev(l.lesson_key);
      const pass = e.filter((v) => v.outcome === "pass").length;
      const fail = e.filter((v) => v.outcome === "fail").length;
      const corrected = l.status === "corrected";
      return `<tr>${td("Lesson", `<b>${esc(l.lesson_key)}</b> <span class="ttl">${esc(l.title || "")}</span>`, "lead")}${td("Status", corrected ? `<span class="ctag">Corrected</span>` : "", corrected ? "" : "nil")}${td("Team", esc(l.team || "—"))}${td("Version", `v${l.version}`, "n")}${td("Source", esc(sentence(l.provenance.replace(/_/g, " "))))}${td("Decisions retrieving", num(l.decisions_retrieving), "n")}${td("Evidence runs", e.length ? `${pass} pass · ${fail} fail` : "—")}</tr>`;
    })
    .join("");
  const sessions = results.lessons.filter((l) => l.provenance === "agent_session").length;
  const reach = results.lessons.map((l) => l.decisions_retrieving);
  return `<section class="sec"><h2>The lessons in the datapack</h2>
    <p class="lead">${plural(sessions, "lesson")} came from real agent sessions; the rest were seeded from measurements on the same lab.${results.ledger_counts.decisions ? ` Retrieval counts range from ${num(Math.min(...reach))} to ${num(Math.max(...reach))} of ${num(results.ledger_counts.decisions)} decisions, so a retrieval alone can’t decide who to hold.` : ""}</p>
    ${table([["Lesson"], ["Status"], ["Team"], ["Version", "n"], ["Source"], ["Decisions retrieving", "n"], ["Evidence runs"]], rows, "lessons")}</section>`;
}

function limitsSection(gaps) {
  return `<section class="sec"><h2>Limits we publish</h2>
    <ul class="limits">
      <li>The lab is one YugabyteDB container, not a cluster. Relay drawings are batch-count schematics: they count each relay’s batches and split sends into distinct and duplicate. Receipts store per-relay totals, the longest claim and the run’s wall time, not per-batch times, so nothing is drawn to time.</li>
      <li>Approved means the lab’s approval check passed the decision. No decision here links to a merged pull request or a production release.</li>
      <li>The usage tests know two failure shapes: row-lock claims with no lease, and row-value cursors on hash-sharded tables. A new kind of lesson needs a new test and verifier.</li>
      <li>Meko can serve the corrected lesson and an agent can still ignore it. The gate catches that by rerunning the SQL; it does not stop the agent from writing it.</li>
${gaps}
      <li>IDS-61 was dropped: its measurement refuted it (CACHE 1 was faster than CACHE 100). It is kept as evidence, not presented as a lesson.</li>
    </ul></section>`;
}

function sweepGaps(results, recalls, sweeps) {
  return recalls
    .map((r) => {
      const n = (sweeps.get(r.recall_id) || []).length;
      const all = results.lessons.find((l) => l.lesson_key === r.lesson_key)?.decisions_retrieving ?? n;
      return all > n ? `<li>The ${esc(r.lesson_key)} v${r.version} sweep covers ${num(n)} of the ${num(all)} decisions that retrieved ${esc(r.lesson_key)}; the other ${num(all - n)} are not in it.</li>` : "";
    })
    .join("");
}

function provenance(results, verified) {
  const recorded = results.mode === "recorded";
  const day = `${utcDay(results.as_of)} ${parseTime(results.as_of)?.getUTCFullYear() ?? ""}`.trim();
  const note = recorded
    ? `This page shows the recorded AMP and Meko run of ${day}. Nothing on it starts an agent or issues a recall. The example recalls on the first screen come from the same run, and every figure is a stored row in the AMP ledger or a Meko response, or is computed from them.`
    : "This page reads the live AMP ledger. Run live agent starts a real Claude Code or Codex run against Meko and reruns its SQL; nothing starts on its own. Every figure is a stored row in the AMP ledger or a Meko response, or is computed from them.";
  return `<div class="prov">
      <p class="band"><span><b>${recorded ? "Recorded run" : "Live ledger"}</b> · ${plural(results.recalls.length, "recall")} in AMP · ${num(verified)} verified on YugabyteDB</span><span class="asof">as of ${utc(results.as_of, { year: true })}</span></p>
      <p class="pnote">${note}</p>
    </div>`;
}

export function renderResults({ results, board, details, recalls, sweeps }) {
  const rows = recalls.flatMap((r) => sweeps.get(r.recall_id) || []);
  const flips = rows.filter(recallHeld);
  const owner = new Map(recalls.flatMap((r) => (sweeps.get(r.recall_id) || []).map((s) => [s.decision_id, r])));
  const receiptHref = (id) => (owner.has(id) ? boardPath(recalls, { recall: owner.get(id), open: id }) : null);
  const falseHolds = flips.filter((s) => s.outcome !== "fail").length;
  const verified = recalls.filter((r) => r.sweep.verified_on_database).length;
  return `<div class="rep">
    <header><h1>Results</h1>
      <p class="sub">${plural(verified, "recall")} verified on YugabyteDB, ${num(rows.length)} decisions swept, ${num(flips.length)} recall holds (${num(board.counts.hold)} holds in all, counting ${num(board.counts.hold - board.counts.flipped)} held at submission), ${num(falseHolds)} recall holds without a failing rerun.</p>
      ${provenance(results, verified)}</header>
    ${precisionSection(results, recalls, sweeps)}
    ${propagationSection(results, board, details, receiptHref)}
    ${selfLearningSection(results, details)}
    ${partsSection(results)}
    ${lessonsSection(results)}
    ${limitsSection(sweepGaps(results, recalls, sweeps))}
  </div>`;
}

export function bindResults() {}
