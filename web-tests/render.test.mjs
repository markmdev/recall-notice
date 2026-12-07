import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { guardedClaim, latestRecalls, makeCtx, partition, tallyOf } from "../web-data/js/model.js";
import { arrivalTag, heldTag, renderBoard, tallyBlock } from "../web-data/js/board.js";
import { drawerHTML } from "../web-data/js/drawer.js";
import { renderResults } from "../web-data/js/results.js";

const snap = JSON.parse(await readFile(new URL("../web-data/snapshot.json", import.meta.url), "utf8"));
const details = new Map(Object.entries(snap.decisions));
const recalls = latestRecalls(snap.results);
const byKey = (k) => recalls.find((r) => r.lesson_key === k);
const sweepOf = (r) => Object.values(snap.decisions).flatMap((d) => d.reruns.filter((x) => x.recall_id === r.recall_id).map((x) => ({ decision_id: d.card.decision_id, ...x })));
const ctxOf = (k) => makeCtx({ results: snap.results, board: snap.board, sweep: sweepOf(byKey(k)), details, recall: byKey(k) });
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&#39;|&rsquo;/g, "’").replace(/\s+/g, " ");
const svgTexts = (html) => [...html.matchAll(/<svg[\s\S]*?<\/svg>/g)].flatMap((m) => [...m[0].matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((t) => t[1]));

test("verified-fix and failed receipts draw a batch-count schematic with no elapsed-time axis", () => {
  const ctx = ctxOf("HOOK-58");
  const html = drawerHTML(details.get("meko_t2_1"), ctx);
  const ticks = svgTexts(html).filter((t) => /^\d+(\.\d+)?\s*s$/.test(t.trim()));
  assert.deepEqual(ticks, []);
  assert.equal((text(html).match(/Batch-count schematic/g) || []).length, 2);
  const t = text(html);
  for (const s of ["600 distinct sends", "6.22 s", "96.4", "337", "lease-busy skips", "16.0 ms"]) assert.ok(t.includes(s), `fix receipt missing ${s}`);
  for (const s of ["300 of 600 sends were duplicates", "4.13 s", "0.98 s", "72.6"]) assert.ok(t.includes(s), `failed receipt missing ${s}`);
  const board = renderBoard(ctx);
  assert.deepEqual(svgTexts(board).filter((x) => /^\d+(\.\d+)?\s*s$/.test(x.trim())), []);
});

const EXPECT = {
  "HOOK-58": { pre: { hold: 4, pending: 2, kept: 21, submit: 1, total: 28 }, post: { hold: 6, pending: 0, kept: 21, submit: 1, total: 28 } },
  "PAGE-9": { pre: { hold: 8, pending: 2, kept: 0, submit: 0, total: 10 }, post: { hold: 8, pending: 0, kept: 2, submit: 0, total: 10 } },
};

for (const [key, want] of Object.entries(EXPECT)) {
  test(`${key}: the hero tally reconciles to the sweep before and after the arrivals`, () => {
    const ctx = ctxOf(key);
    assert.equal(ctx.part.rows.length, want.pre.total);
    assert.deepEqual(tallyOf(ctx.part, null), want.pre);
    assert.deepEqual(tallyOf(ctx.part, ctx.part.arrivals), want.post);
    for (const [state, t] of [["pre", tallyOf(ctx.part, null)], ["post", tallyOf(ctx.part, ctx.part.arrivals)]]) {
      const html = tallyBlock(ctx, t);
      assert.match(html, new RegExp(`data-total="${want[state].total}"`));
      assert.ok(text(html).includes(`= ${want[state].total}`), `${state} sum line`);
    }
  });
}

test("the held-at-submission legend names the recall revisions around it", () => {
  const t = text(renderBoard(ctxOf("HOOK-58")));
  assert.ok(t.includes("held at submission, after No. 001 (v2) and before No. 002 (v3)"));
  assert.ok(!t.includes("before any recall"));
});

test("Codex reruns with a reject → approve receipt say so and end approved", () => {
  const ctx = ctxOf("HOOK-58");
  for (const id of ["d3_pre_codex", "d3_presilent_codex"]) {
    const t = text(drawerHTML(details.get(id), ctx));
    assert.ok(t.includes("reject → approve"), id);
    assert.ok(t.includes("Ended approved"), id);
    assert.ok(t.includes("Source conflict"), id);
    assert.ok(!t.includes("It stays approved"), id);
  }
});

test("the Claude placeholder hold is dated between the two recalls", () => {
  const t = text(drawerHTML(details.get("d3_postorig2_claude"), ctxOf("HOOK-58")));
  assert.ok(t.includes("after No. 001 · HOOK-58 v2") && t.includes("before No. 002 · HOOK-58 v3"));
  assert.ok(t.includes("12:26:29"));
});

test("an early MAIL-77 hold shows its first v2 hold and its later v3 database check", () => {
  const html = drawerHTML(details.get("meko_t2_1"), ctxOf("HOOK-58"));
  const t = text(html);
  assert.ok(t.includes("first held 7 Dec · 12:42:35 UTC by No. 001 · HOOK-58 v2"));
  assert.ok(t.includes("No. 002 · HOOK-58 v3"));
  assert.ok(t.includes("13:00:46"));
  const times = [...html.matchAll(/<time[^>]*>([\s\S]*?)<\/time>/g)].map((m) => text(m[1]));
  assert.equal(times.filter((x) => x.includes("20:27:10")).length, 1);
  assert.ok(!t.includes("every agent that searches Meko now gets the new text"));
  assert.ok(t.includes("Claude Code and Codex"));
});

test("late Codex arrivals name the v2 recall they came after and the v3 sweep that held them", () => {
  const ctx = ctxOf("HOOK-58");
  const row = ctx.part.arrivals.find((r) => r.decision_id === "d3_postorig_codex");
  assert.ok(text(arrivalTag(row, details.get(row.decision_id), ctx)).includes("After No. 001 · v2"));
  const t = text(drawerHTML(details.get("d3_postorig_codex"), ctx));
  assert.ok(t.includes("No. 001 · HOOK-58 v2") && t.includes("12:23"));
  assert.ok(t.includes("held 7 Dec · 13:04:04 UTC by No. 002 · HOOK-58 v3"));
});

test("the MAIL-77 fix copies a self-contained guarded transaction, kept apart from the agent's raw SQL", () => {
  const ctx = ctxOf("HOOK-58");
  const html = drawerHTML(details.get("meko_t2_1"), ctx);
  const t = text(html);
  assert.ok(t.includes("Copy guarded transaction") && t.includes("Copy agent’s raw SQL"));
  assert.ok(!t.includes("Copy verified fix") && !t.includes("ran this exact SQL"));
  for (const s of ["BEGIN", "pg_try_advisory_xact_lock(7707, tenant)", "ROLLBACK", "COMMIT"]) assert.ok(t.includes(s), s);
  assert.ok(t.includes("no lease"), "the plain claim's own rerun must not claim a lease step");
  const recipe = guardedClaim(ctx.fix.detail.candidate_sql);
  assert.ok(recipe.startsWith("BEGIN;\n") && recipe.trimEnd().endsWith("COMMIT;"));
  assert.ok(!/^SELECT pg_try_advisory_xact_lock\(7707, \$1\);$/m.test(recipe), "a bare lock call whose false result is ignored");
  assert.equal((recipe.match(/pg_try_advisory_xact_lock\(7707, \$1\)/g) || []).length, 3);
  assert.equal(recipe, readFileSync(new URL("../examples/mail-77-outbox.sql", import.meta.url), "utf8"));
  assert.ok(text(html.slice(html.indexOf("The tested fix"))).includes("SELECT ck_ts, ck_id"));
  assert.ok(text(heldTag(ctx.part.held[0], details.get(ctx.part.held[0].decision_id), ctx, 0)).includes("Lease 7707 (busy-skip tx) · 0 duplicates"));
});

const PLAIN_JARGON = /FOR UPDATE|tenant|lease class|advisory|rerank|keyset|row-value|EXPLAIN|\bSQL\b/i;

test("every receipt drawer opens with a plain-English line a non-engineer can read", () => {
  for (const key of ["HOOK-58", "PAGE-9"]) {
    const ctx = ctxOf(key);
    for (const r of ctx.part.rows) {
      const html = drawerHTML(details.get(r.decision_id), ctx);
      const m = /<p class="plain">([\s\S]*?)<\/p>/.exec(html);
      assert.ok(m, `${key} ${r.decision_id} has no plain line`);
      assert.ok(html.indexOf('class="plain"') < html.indexOf('class="steps"'), "plain line comes first");
      const line = text(m[1]).trim();
      assert.match(line, /^Plain English: /);
      assert.doesNotMatch(line, PLAIN_JARGON, `${r.decision_id}: ${line}`);
    }
  }
  const early = text(/<p class="plain">([\s\S]*?)<\/p>/.exec(drawerHTML(details.get("meko_t2_1"), ctxOf("HOOK-58")))[1]);
  for (const s of ["one", "300 of 600", "twice", "held"]) assert.ok(early.includes(s), s);
  const audit = ctxOf("PAGE-9");
  const page = text(/<p class="plain">([\s\S]*?)<\/p>/.exec(drawerHTML(details.get(audit.part.held[0].decision_id), audit))[1]);
  for (const s of ["50,676 rows", "50 requests", "500 rows", "501 rows in 1 request", "held"]) assert.ok(page.includes(s), s);
});

test("the early MAIL-77 drawer's lab step describes that run's own setup, not the recall-wide premise", () => {
  const t = text(drawerHTML(details.get("meko_t2_1"), ctxOf("HOOK-58")));
  assert.ok(t.includes("2 relays on email_outbox, tenant 7, 3 batches each, no lease"));
  assert.ok(!t.includes("one shared lease class makes them turn each other away"));
});

test("an approved PAGE-9 run says its SQL does not depend on the recalled premise", () => {
  const ctx = ctxOf("PAGE-9");
  const t = text(drawerHTML(details.get(ctx.part.arrivals.find((r) => r.new_verdict === "approve").decision_id), ctx));
  assert.ok(t.includes("does not depend on the recalled premise"));
  assert.ok(!t.includes("does not use the lesson’s advice") && !t.includes("does not use the lesson's advice"));
});

test("before the recall, a green tag opens an approved receipt with the recall as a clearly marked look ahead", () => {
  const ctx = ctxOf("HOOK-58");
  for (const r of ctx.part.held) {
    const html = drawerHTML(details.get(r.decision_id), ctx, { phase: "pre" });
    assert.match(html, /<div class="state">Approved<\/div>/);
    assert.doesNotMatch(html, /<div class="state">Hold<\/div>/);
    const t = text(html);
    assert.ok(t.includes("Before recall No. 002"));
    assert.ok(t.indexOf("What happened when recalled →") < t.indexOf("Plain English"));
  }
});

test("the HOOK-58 board tells No. 001 and No. 002 apart and keeps the pre-recall view in its own time", () => {
  const ctx = ctxOf("HOOK-58");
  const html = renderBoard(ctx);
  const t = text(html);
  assert.ok(t.includes("No. 001 (v2, 12:23 UTC) first held 4 decisions on the usage test alone; No. 002 (v3, 13:00 UTC) amended it — one lease class per relay type (webhook 7701, email 7707) — and reran all 28 on YugabyteDB"));
  assert.ok(t.includes("Before recall No. 002 · HOOK-58"));
  assert.ok(t.includes("24 agent decisions had read it by 13:00 UTC"));
  assert.ok(t.includes("4 more, decided after the recall, join its sweep"));
  assert.ok(t.includes("built on HOOK-58. First held 12:42 UTC by recall No. 001 (v2, usage test only). Issue the recall to rerun each on YugabyteDB"));
  assert.equal((html.match(/class="mtag[^"]*\blater\b/g) || []).length, 4);
  assert.ok(t.includes("Both post-recall runs are shown on the rail below."));
  assert.ok(t.includes("the last 2 slots wait for runs decided after a recall"));
});

test("the hero counts unverified holds, not false holds, and the spared rail separates tested from untested", () => {
  const ctx = ctxOf("HOOK-58");
  const html = renderBoard(ctx);
  const t = text(html);
  assert.ok(t.includes("unverified holds") && t.includes("every recall hold failed a YugabyteDB rerun"));
  assert.ok(!/false holds/i.test(t));
  assert.ok(t.includes("Not newly held"));
  assert.ok(!t.includes("didn’t build on it"));
  assert.equal((html.match(/class="mtag[^"]*\bpass\b/g) || []).length, 9);
  assert.equal((html.match(/class="mtag[^"]*\bna\b/g) || []).length, 12);
  assert.equal((html.match(/class="mtag[^"]*\bgrey\b/g) || []).length, 1);
  assert.ok(!t.includes("fixes what was already approved"), "the proposition lives in the deck, not the footer");
});

test("a decision with a pull request links it on its tag and in its drawer, and never links a non-web URL", () => {
  const ctx = ctxOf("HOOK-58");
  const row = ctx.part.held[0];
  const d = details.get(row.decision_id);
  const withPr = (url) => ({ ...row, card: { ...row.card, pr_url: url } });
  const pr = "https://github.com/acme/outbox/pull/42";
  assert.ok(text(heldTag(withPr(pr), { ...d, card: { ...d.card, pr_url: pr } }, ctx, 0)).includes("PR #42"));
  assert.ok(drawerHTML({ ...d, card: { ...d.card, pr_url: pr } }, ctx).includes(`<a href="${pr}"`));
  assert.ok(!drawerHTML({ ...d, card: { ...d.card, pr_url: "javascript:alert(1)" } }, ctx).includes('href="javascript:'));
});

test("board and results copy claims approvals, not shipped releases, with real denominators", () => {
  const ctxs = recalls.map((r) => makeCtx({ results: snap.results, board: snap.board, sweep: sweepOf(r), details, recall: r }));
  const board = text(renderBoard(ctxs[0]));
  const results = text(renderResults({ results: snap.results, board: snap.board, details, recalls, sweeps: new Map(ctxs.map((c) => [c.recall.recall_id, c.part.rows])) }));
  const all = board + results;
  for (const bad of ["already shipped", "a rerun confirmed it", "Shipped to the release board", "nearly every lesson", "superseded docs deleted", "Learnings"]) assert.ok(!all.includes(bad), `still says ${bad}`);
  assert.ok(board.includes("9 passed the YugabyteDB rerun") && board.includes("12 had no applicable database test"));
  for (const s of ["6 fail · 9 pass · 13 not applicable", "14 recall holds", "15 holds", "Self-learning loop", "3 delete calls", "2 recorded as successful", "4 artifact uploads", "7 lessons carry an artifact hash", "HOOK-58 31/38", "FEED-33 14/38", "PAGE-9 10/38", "CNT-5 4/38", "SPLIT-8 2/38", "held when its YugabyteDB rerun fails"]) assert.ok(results.includes(s), `results missing ${s}`);
});

test("partition still covers every sweep row exactly once", () => {
  for (const r of recalls) {
    const p = partition(snap.board, sweepOf(r));
    assert.equal(p.held.length + p.arrivals.length + p.spared.length + p.heldAtApproval.length, p.rows.length);
  }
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
  assert.ok(html.includes('<span class="eb">01 · Conversations</span>'));
});
