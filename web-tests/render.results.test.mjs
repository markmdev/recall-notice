import { test } from "node:test";
import assert from "node:assert/strict";
import { boardPath, latestRecalls, makeCtx } from "../web-data/js/model.js";
import { bindState, renderResults, renderState } from "../web-data/js/results.js";
import { compareHTML } from "../web-data/js/compare.js";
import * as States from "../web-data/js/states.js";
import { freshLedger, knowledgeOnly, ledgerWith } from "./fixtures.mjs";
import { FRESH_AUDIT_94, REJECTED, ctxIn, ctxOf, details, recalls, rejected, snap, sweepIn, sweepOf, text } from "./render-kit.mjs";

test("results copy claims approvals, not shipped releases, with real denominators", () => {
  const ctxs = recalls.map((r) => makeCtx({ results: snap.results, board: snap.board, sweep: sweepOf(r), details, recall: r }));
  const results = text(renderResults({ results: snap.results, board: snap.board, details, recalls, sweeps: new Map(ctxs.map((c) => [c.recall.recall_id, c.part.rows])) }));
  for (const bad of ["already shipped", "a rerun confirmed it", "Shipped to the release board", "nearly every lesson", "superseded docs deleted", "Learnings"]) assert.ok(!results.includes(bad), `still says ${bad}`);
  for (const s of ["6 fail · 9 pass · 13 not applicable", "14 recall holds", "15 holds", "Self-learning loop", "3 delete calls", "2 recorded as successful", "4 artifact uploads", "7 lessons carry an artifact hash", "HOOK-58 31/38", "FEED-33 14/38", "PAGE-9 10/38", "CNT-5 4/38", "SPLIT-8 2/38", "held when its YugabyteDB rerun fails"]) assert.ok(results.includes(s), `results missing ${s}`);
});

test("results disclose the stale rank-0 replay, the window share and both baseline denominators", () => {
  const ctxs = recalls.map((r) => makeCtx({ results: snap.results, board: snap.board, sweep: sweepOf(r), details, recall: r }));
  const html = renderResults({ results: snap.results, board: snap.board, details, recalls, sweeps: new Map(ctxs.map((c) => [c.recall.recall_id, c.part.rows])) });
  const t = text(html);
  assert.ok(t.includes("3 recalls in AMP · 2 verified on YugabyteDB"));
  assert.ok(t.includes("Score up · stale rank 0"));
  assert.ok(t.includes("7cb956c3") && t.includes("superseded PAGE-9"));
  assert.ok(html.replace(/<[^>]+>/g, "").includes("Retrieval score rose (0.560 → 0.749), yet rank 0 still returned the superseded PAGE-9 chunk (7cb956c3) — showing why Recall Notice verifies SQL on YugabyteDB instead of trusting retrieval scores alone."));
  assert.ok(t.includes("+0.006 (mid → mid)") && t.includes("d106c42a"));
  assert.ok(!/<span class="pill g">improved<\/span>/.test(html));
  assert.ok(t.includes("30-day high-band window share (changing query mix — not a controlled recall-only causal lift)"));
  assert.ok(t.includes("21.4% (6/28 swept; 25.0%, 6/24 pre-recall)"));
  assert.ok(t.includes("80% (8/10 swept; 100.0%, 8/8 pre-recall)"));
  const hook = html.slice(html.indexOf("HOOK-58 v3"), html.indexOf("PAGE-9 v2"));
  const waffle = /<div class="dots"[^>]*>([\s\S]*?)<\/div>/.exec(hook)[1];
  assert.deepEqual([(waffle.match(/class="y"/g) || []).length, (waffle.match(/class="pass"/g) || []).length, (waffle.match(/class="na"/g) || []).length], [6, 9, 13]);
  assert.ok(html.includes("<b>Conversations</b>"));
});

test("every decision row in the results report links straight to that decision's receipt", () => {
  const ctxs = recalls.map((r) => ctxOf(r.lesson_key));
  const html = renderResults({ results: snap.results, board: snap.board, details, recalls, sweeps: new Map(ctxs.map((c) => [c.recall.recall_id, c.part.rows])) });
  const links = [...html.matchAll(/<a class="rlink" href="([^"]+)" data-nav aria-label="([^"]+)">/g)].map((m) => ({ href: m[1].replace(/&amp;/g, "&"), label: m[2] }));
  const late = snap.board.cards.filter((c) => c.after_recall);
  assert.equal(links.length, late.length);
  assert.equal(links.length, 10);
  for (const card of late) {
    const owner = ctxs.find((c) => c.part.rows.some((r) => r.decision_id === card.decision_id));
    const href = boardPath(recalls, { recall: owner.recall, open: card.decision_id });
    assert.equal(links.filter((l) => l.href === href).length, 1, `${card.decision_id} has no link to ${href}`);
  }
  assert.ok(links.some((l) => l.href === "/?recall=HOOK-58&open=d3_postorig_codex" && l.label === "MAIL-77, Codex, decided 7 Dec · 12:24:31 UTC: open evidence"));
  assert.ok(links.some((l) => l.href === "/?open=audit-94-codex-20261207T131415-47ff"));
});

test("retrieval counts failed reruns even when a usage test misses one", () => {
  const s = structuredClone(snap);
  const recall = latestRecalls(s.results).find((r) => r.lesson_key === "PAGE-9");
  const precision = s.results.precision.find((p) => p.recall_id === recall.recall_id);
  const failures = Object.values(s.decisions).flatMap((d) => d.reruns)
    .filter((r) => r.recall_id === recall.recall_id && r.outcome === "fail");
  failures[0].relied = false;
  precision.flagged_by_usage_test--;
  precision.true_flags--;
  precision.usage_recall = precision.true_flags / failures.length;
  const html = resultsIn(s);
  const rendered = text(html);
  const waffle = [...html.slice(html.indexOf("PAGE-9 v2")).matchAll(/<div class="dots"[^>]*>([\s\S]*?)<\/div>/g)][1][1];
  assert.deepEqual(["y", "miss", "g"].map((cls) => waffle.split(`class="${cls}"`).length - 1), [precision.true_flags, 1, precision.decisions_retrieved - failures.length]);
  assert.ok(rendered.includes("failed the rerun, not flagged"));
  assert.ok(!resultsIn(snap).includes("failed the rerun, not flagged"));
  assert.ok(rendered.includes(`${precision.flagged_by_retrieval} held · ${failures.length} failed the rerun · ${precision.flagged_by_retrieval - failures.length} did not`));
  assert.ok(rendered.includes(`Flagged ${precision.flagged_by_usage_test} · ${failures.length} failed · ${precision.true_flags} both`));
});

test("a later hold with only a knowledge chunk cannot establish a corrected memory read", () => {
  const s = structuredClone(snap);
  const runs = s.board.cards.filter((c) => c.ticket === "MAIL-77" && c.tool === "codex" && c.after_recall);
  assert.ok(runs.length);
  for (const card of runs) {
    const d = knowledgeOnly(s.decisions[card.decision_id], "HOOK-58");
    s.decisions[card.decision_id] = d;
    Object.assign(card, d.card);
  }
  const results = text(resultsIn(s));
  assert.ok(results.includes(`0 of ${runs.length} have the corrected HOOK-58 memory in their lineage`));
  assert.doesNotMatch(results, /2\/2 Codex runs read the fix|Codex runs read the corrected HOOK-58 at rank 0/);
  const comparison = text(compareHTML(ctxIn(s, "HOOK-58"), runs[0].decision_id));
  assert.ok(comparison.includes(`${runs.length} decided after a recall with no read of the corrected lesson in their lineage`));
  assert.doesNotMatch(comparison, /2 decided after a recall that read the corrected lesson/);
});

function resultsIn(s) {
  const rs = latestRecalls(s.results);
  const ds = new Map(Object.entries(s.decisions));
  const ctxs = rs.map((r) => makeCtx({ results: s.results, board: s.board, sweep: sweepIn(s, r), details: ds, recall: r }));
  return renderResults({ results: s.results, board: s.board, details: ds, recalls: rs, sweeps: new Map(ctxs.map((c) => [c.recall.recall_id, c.part.rows])) });
}

test("the results report labels a rejected run rejected and states a scan range only when a scan was measured", () => {
  const rowOf = (html) => text(new RegExp(`<tr[^>]*>(?:(?!</tr>)[\\s\\S])*open=${REJECTED}[\\s\\S]*?</tr>`).exec(html)[0]);
  const alone = resultsIn(ledgerWith(snap, rejected, { without: FRESH_AUDIT_94 }));
  const t = text(alone);
  assert.doesNotMatch(t, /∞|Infinity|NaN|undefined|at depth —/);
  assert.ok(!t.includes("submitted a bounded seek"), "no measured scan, so no bounded-seek claim");
  assert.ok(t.includes("No fresh run here has a measured scan."));
  assert.match(rowOf(alone), /AUDIT-94 · Claude Code[\s\S]*not rerun: submitted SQL does not page audit_events\s+Rejected\s*$/);
  assert.doesNotMatch(rowOf(alone), /held at submit|approve/i);

  const mixed = text(resultsIn(ledgerWith(snap, rejected)));
  assert.ok(mixed.includes("Fresh runs read PAGE-9 v2 and submitted a bounded seek: 500–501 rows scanned at depth 50,000. 1 run had no measured scan."));
  assert.doesNotMatch(mixed, /∞|Infinity|NaN|undefined/);
  assert.ok(mixed.includes("1 rejected at submission"));
});

test("a fresh ledger's report does not count an unswept recall as verified", () => {
  const f = freshLedger(snap, "PAGE-9");
  const rs = latestRecalls(f.results);
  const report = text(renderResults({ results: f.results, board: f.board, details: new Map(), recalls: rs, sweeps: new Map([[1, []]]) }));
  assert.ok(report.includes("1 recall in AMP · 0 verified on YugabyteDB"), "an unswept recall is not counted as verified");
  assert.doesNotMatch(report, /NaN|undefined|Infinity/);
  assert.ok(report.includes("Live ledger") && report.includes("This page reads the live AMP ledger."));
  assert.ok(!report.includes("Recorded run") && !report.includes("recorded AMP and Meko run"), "a live ledger is not labelled a recording");
  assert.ok(report.includes("No recall has been verified on YugabyteDB in this ledger yet."));
  assert.ok(report.includes("No agent run has been decided after a recall in this ledger yet."));
  assert.ok(!report.includes("Of 0 decisions") && !report.includes("of 0 decisions"), "an empty ledger states no retrieval range");
  assert.doesNotMatch(report, /—%/, "an unmeasured self-learning share is not printed as a number");
  assert.ok(report.includes("1 lesson carries an artifact hash") && report.includes("1 lesson keeps a decision-trace conversation"));
});

const section = (html, title) => {
  const from = html.indexOf(`<h2>${title}</h2>`);
  assert.notEqual(from, -1, `no section titled ${title}`);
  const next = html.indexOf('<section class="sec">', from);
  return html.slice(from, next === -1 ? undefined : next);
};

test("the recorded run's provenance and as-of time lead the results page", () => {
  const html = resultsIn(snap);
  const head = /<header>([\s\S]*?)<\/header>/.exec(html)[1];
  const t = text(head);
  assert.match(head, /<h1>Results<\/h1>/);
  assert.ok(t.includes("Recorded run · 3 recalls in AMP · 2 verified on YugabyteDB"));
  assert.ok(t.includes("as of 7 Dec 2026 · 13:17 UTC"));
  assert.ok(t.includes("This page shows the recorded AMP and Meko run of 7 Dec 2026. Nothing on it starts an agent or issues a recall."));
  assert.ok(t.includes("every figure is a stored row in the AMP ledger or a Meko response, or is computed from them"));
  assert.ok(t.includes("2 recalls verified on YugabyteDB, 38 decisions swept, 14 recall holds (15 holds in all, counting 1 held at submission), 0 recall holds without a failing rerun."));
  assert.equal(html.split("Nothing on it starts an agent or issues a recall").length, 2, "the provenance sentence has one home");
  assert.doesNotMatch(html, /\/Users\//);
});

test("only recalled lessons carry a tag, and no section is numbered", () => {
  const html = resultsIn(snap);
  const lessons = section(html, "The lessons in the datapack");
  const rows = [...lessons.matchAll(/<tr>(?:(?!<\/tr>)[\s\S])*<\/tr>/g)].map((m) => m[0]).filter((r) => r.includes("<td"));
  assert.equal(rows.length, snap.results.lessons.length);
  assert.equal(rows.length, 9);
  for (const [i, lesson] of snap.results.lessons.entries()) {
    const tags = [...rows[i].matchAll(/<span class="(?:ctag|pill)[^"]*">([^<]*)<\/span>/g)].map((m) => m[1]);
    assert.ok(rows[i].includes(`<b>${lesson.lesson_key}</b>`), `row ${i + 1} is not ${lesson.lesson_key}`);
    assert.deepEqual(tags, lesson.status === "corrected" ? ["Corrected"] : [], `${lesson.lesson_key} carries ${tags.join(", ") || "no tag"}`);
  }
  assert.deepEqual(snap.results.lessons.filter((l) => l.status === "corrected").map((l) => l.lesson_key), ["HOOK-58", "PAGE-9"]);
  assert.equal(snap.results.lessons.filter((l) => l.status === "active").length, 7);
  assert.doesNotMatch(text(lessons), /\bactive\b/i);
  assert.doesNotMatch(html, /class="eb"/);
  const titles = [...html.matchAll(/<h2>([\s\S]*?)<\/h2>/g)].map((m) => m[1]);
  assert.deepEqual(titles, ["Who gets held", "After the recall: who listened", "Meko’s self-learning loop", "How Recall Notice uses Meko", "The lessons in the datapack", "Limits we publish"]);
  assert.doesNotMatch(text(html), /\b0[1-6] · /);
});

test("every Meko part is named with the tools the engine called and their ledger counts", () => {
  const html = resultsIn(snap);
  const meko = section(html, "How Recall Notice uses Meko");
  const t = text(meko);
  const parts = [...meko.matchAll(/<td data-label="Meko part" class="lead"><span><b>([^<]+)<\/b>/g)].map((m) => m[1]);
  assert.deepEqual(parts, ["Conversations", "Memory", "Self-learning loop", "Knowledge base", "Artifacts", "Decision traces"]);
  const shown = Object.fromEntries([...meko.matchAll(/<li><code>([a-z_]+)<\/code><b>([\d,]+)<\/b><\/li>/g)].map((m) => [m[1], Number(m[2].replace(/,/g, ""))]));
  assert.deepEqual(shown, snap.results.meko_usage.engine_calls_by_tool);
  assert.equal(Object.keys(shown).length, 13);
  assert.ok(t.includes("The engine made 76 calls across 13 Meko tools"));
  assert.ok(t.includes("37 metered searches across 2 capped budgets (20 and 17)"));
  assert.ok(t.includes("HOOK-58 ee971ced : 101b540d → f6eec264 → f7dd5c4b"));
  assert.ok(t.includes("PAGE-9 2fd61357 : 6e95acde → a10a3da6"));
  assert.ok(t.includes("30-day high-band share 8% → 20% (a window share, not a causal lift)"));
  assert.ok(t.includes("6 lessons with a verified document, each 1 chunk"));
  assert.ok(t.includes("5 lessons keep a decision-trace conversation"));
  for (const hash of ["b9e02339", "5f2d7c05", "2f816022", "eff8a201", "2cb38b3b", "e63d2fb5", "1147e980", "3f19f065", "5024ccd4", "73104c72"]) assert.ok(t.includes(hash), `missing ${hash}`);
  assert.ok(t.includes("Every agent decision keeps its lineage: 852 rows."));
  assert.ok(t.includes("AMP Postgres · schema recall"));
  const ledger = Object.fromEntries([...meko.matchAll(/<div><b>([\d,]+)<\/b><span>([a-z ]+)<\/span><\/div>/g)].map((m) => [m[2].replace(/ /g, "_"), Number(m[1].replace(/,/g, ""))]));
  assert.deepEqual(ledger, snap.results.ledger_counts);
  assert.equal(ledger.meko_calls, 76);
});

test("a Meko tool outside the six parts is listed, not dropped", () => {
  const s = structuredClone(snap);
  s.results.meko_usage.engine_calls_by_tool.datapack_export = 5;
  const meko = section(resultsIn(s), "How Recall Notice uses Meko");
  assert.ok(text(meko).includes("The engine made 81 calls across 14 Meko tools"));
  assert.match(meko, /<b>Other Meko tools<\/b>[\s\S]*<li><code>datapack_export<\/code><b>5<\/b><\/li>/);
  assert.ok(!section(resultsIn(snap), "How Recall Notice uses Meko").includes("Other Meko tools"));
});

test("after-recall verdicts are words a stranger can read, and only the recall's own holds read Hold", () => {
  const html = resultsIn(snap);
  const runs = section(html, "After the recall: who listened");
  const verdicts = [...runs.matchAll(/<td data-label="Verdict"><span><span class="pill (\w+)">([^<]+)<\/span>/g)].map((m) => `${m[1]}:${m[2]}`);
  const late = snap.board.cards.filter((c) => c.after_recall);
  assert.equal(verdicts.length, late.length);
  assert.deepEqual(
    verdicts.toSorted(),
    late.map((c) => (c.verdict === "approve" ? "ok:Approved" : c.verdict === "reject" ? "flat:Rejected" : c.flipped_by_recall_id != null ? "hold:Hold" : "flat:Held at submission")).toSorted(),
  );
  assert.deepEqual([verdicts.filter((v) => v === "ok:Approved").length, verdicts.filter((v) => v === "hold:Hold").length, verdicts.filter((v) => v === "flat:Held at submission").length], [7, 2, 1]);
  const t = text(runs);
  assert.ok(t.includes("4/4 fresh runs approved") && t.includes("2/2 fresh runs approved") && t.includes("2/2 Codex runs read the fix and ignored it"));
  assert.ok(t.includes("rerank 0.996 and 0.968"));
});

test("an unknown address gets a heading, one sentence and a way back", () => {
  const html = renderState({ state: "not-found" });
  assert.match(html, /<h1>Page not found<\/h1>/);
  assert.match(html, /<a class="btn pstate-go" href="\/">Back to Recall Notice<\/a>/);
  assert.equal(text(html).trim(), "404 Page not found There’s no page at this address. Back to Recall Notice");
  assert.doesNotMatch(html, /data-retry|aria-busy/);
});

test("loading says what is loading and marks itself busy", () => {
  const html = renderState({ state: "loading", message: "Loading receipts…" });
  assert.match(html, /role="status" aria-busy="true"/);
  assert.equal(text(html).trim(), "Loading receipts…");
  assert.match(html, /<div class="pstate-skel" aria-hidden="true">/);
  assert.equal(text(renderState({ state: "loading" })).trim(), "Loading…");
  assert.doesNotMatch(html, /<a |<button/);
});

test("a failed load says so in plain words, shows the cause escaped, and offers one retry", () => {
  const html = renderState({ state: "error", message: 'API 503: <b>interrupted</b> & "down"' });
  assert.match(html, /role="alert"/);
  assert.match(html, /<h1>Couldn’t load this page<\/h1>/);
  assert.ok(html.includes("<code>API 503: &lt;b&gt;interrupted&lt;/b&gt; &amp; &quot;down&quot;</code>"));
  assert.ok(!html.includes("<b>interrupted</b>"));
  assert.equal([...html.matchAll(/<button class="btn pstate-go" type="button" data-retry>Try again<\/button>/g)].length, 1);
  assert.doesNotMatch(renderState({ state: "error" }), /pstate-detail/);
});

test("retry runs the retry it is given or reloads the page, and only a failed load has one", (t) => {
  let reloads = 0;
  const rootWith = (html) => {
    const handlers = [];
    const button = html.includes("data-retry") ? { addEventListener: (type, fn) => handlers.push([type, fn]) } : null;
    return { handlers, root: { querySelector: (sel) => (sel === "[data-retry]" ? button : null) } };
  };
  globalThis.location = { reload: () => reloads++ };
  t.after(() => delete globalThis.location);
  const failed = rootWith(renderState({ state: "error", message: "API 503" }));
  bindState(failed.root, { state: "error", message: "API 503" });
  assert.deepEqual(failed.handlers.map(([type]) => type), ["click"]);
  failed.handlers[0][1]();
  assert.equal(reloads, 1);
  let retries = 0;
  const inPlace = rootWith(renderState({ state: "error", message: "API 503" }));
  bindState(inPlace.root, { state: "error", retry: () => retries++ });
  inPlace.handlers[0][1]();
  assert.deepEqual([retries, reloads], [1, 1]);
  for (const state of ["not-found", "loading"]) {
    const quiet = rootWith(renderState({ state }));
    bindState(quiet.root, { state });
    assert.deepEqual(quiet.handlers, []);
  }
});

test("the results module hands the app the states module's views, and an unknown state is an error", () => {
  assert.equal(renderState, States.renderState);
  assert.equal(bindState, States.bindState);
  assert.throws(() => renderState({ state: "offline" }), /unknown page state: offline/);
});
