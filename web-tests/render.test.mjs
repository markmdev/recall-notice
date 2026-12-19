import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { OUTCOME, comparisonOf, guardedClaim, latestRecalls, ledgerOf, makeCtx, outcomeSplit, partition, tallyOf } from "../web-data/js/model.js";
import { arrivalTag, heldTag, renderBoard, tallyBlock } from "../web-data/js/board.js";
import { compareHTML } from "../web-data/js/compare.js";
import { drawerHTML } from "../web-data/js/drawer.js";
import { renderResults } from "../web-data/js/results.js";

const snap = JSON.parse(await readFile(new URL("../web-data/snapshot.json", import.meta.url), "utf8"));
const details = new Map(Object.entries(snap.decisions));
const recalls = latestRecalls(snap.results);
const byKey = (k) => recalls.find((r) => r.lesson_key === k);
const sweepOf = (r) => Object.values(snap.decisions).flatMap((d) => d.reruns.filter((x) => x.recall_id === r.recall_id).map((x) => ({ decision_id: d.card.decision_id, ...x })));
const ctxOf = (k) => makeCtx({ results: snap.results, board: snap.board, sweep: sweepOf(byKey(k)), details, recall: byKey(k) });
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&#39;|&rsquo;/g, "’").replace(/\s+/g, " ");
const unesc = (html) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const pres = (html) => [...html.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/g)].map((m) => unesc(m[1]));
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
  assert.equal(recipe, readFileSync(new URL("../examples/mail-77-outbox.sql", import.meta.url), "utf8"));
  const statements = recipe.replace(/^--.*$/gm, "").split(";").map((x) => x.trim()).filter(Boolean);
  assert.deepEqual(statements.map((x) => x.split(/\s+/)[0]), ["BEGIN", "SELECT", "SELECT", "SELECT", "UPDATE", "COMMIT"]);
  assert.equal(statements[1], "SELECT pg_try_advisory_xact_lock(7707, $1)", "the lease is its own statement, before anything is read");
  assert.equal((recipe.match(/advisory/g) || []).length, 1, "no later statement asks for the lease again inside a read");
  assert.match(statements[2], /^SELECT ck_ts, ck_id\s+FROM relay_state\s+WHERE relay_table = 'email_outbox' AND tenant_id = \$1$/);
  assert.equal(statements[3], ctx.fix.detail.candidate_sql.split(";").map((x) => x.trim()).find((x) => /FOR UPDATE/.test(x)), "the claim is the agent's, unchanged");
  const branch = recipe.split("\n").filter((l) => l.startsWith("--"));
  assert.equal(branch.length, 1);
  assert.ok(recipe.indexOf(branch[0]) > recipe.indexOf("pg_try_advisory_xact_lock") && recipe.indexOf(branch[0]) < recipe.indexOf("SELECT ck_ts"));
  assert.match(branch[0], /false.*ROLLBACK/);
  const fixStep = text(html.slice(html.indexOf("The tested fix")));
  assert.ok(fixStep.includes("SELECT ck_ts, ck_id"));
  assert.match(fixStep, /If it returns false ?, ROLLBACK and move to the next tenant/, "the copy's contract names the false branch");
  assert.ok(fixStep.includes("recorded run") && fixStep.includes("verification #41"), "0 of 600 stays attributed to the recorded verifier run");
  for (const over of ["Every statement checks the lease", "can’t claim rows without the lease", "written into every statement"]) assert.ok(!t.includes(over) && !text(compareHTML(ctx, "MAIL-77")).includes(over), `still claims: ${over}`);
  const board = renderBoard(ctx);
  assert.equal((text(board).match(/Lease 7707 \(busy-skip tx\) · 0 duplicates/g) || []).length, 1, "the tested fix is stated once, on the strip under the rail");
  assert.ok(!text(heldTag(ctx.part.held[0], details.get(ctx.part.held[0].decision_id), ctx, 0)).includes("Tested fix"));
  assert.match(board, /<a class="fixstrip" href="#hold=MAIL-77" data-hold="MAIL-77">/);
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
  assert.ok(t.includes("No. 001 (v2, 12:23 UTC) first held 4 decisions on the usage test alone; No. 002 (v3, 13:00 UTC) amended it — one lease class per relay type (webhook 7701, email 7707) — swept all 28 and reran 15 on YugabyteDB: 6 failed, 9 passed; 13 had no applicable test."));
  assert.ok(t.includes("Next: No. 002 (v3, 13:00 UTC) amends it — one lease class per relay type (webhook 7701, email 7707) — sweeps all 28 and reruns 15 on YugabyteDB; 13 have no applicable test."));
  assert.ok(t.includes("Before recall No. 002 · HOOK-58"));
  assert.ok(t.includes("24 agent decisions had read it by 13:00 UTC"));
  assert.ok(t.includes("4 more, decided after the recall, join its sweep"));
  assert.ok(t.includes("4 approved decisions from Claude Code and Codex built on HOOK-58"));
  assert.ok(t.includes("First held 12:42 UTC by recall No. 001 (v2, usage test only). Recall No. 002 (v3) reran these 4 holds on YugabyteDB at 13:00–13:01 UTC."));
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

const kinds = (groups) => Object.fromEntries(groups.map((g) => [g.kind, g.rows.length]));
const cells = (svg) => Object.fromEntries(["hold", "late", "pending", "pass", "na", "submit"].map((k) => [k, (svg.match(new RegExp(`class="c ${k}\\b`, "g")) || []).length]).filter(([, n]) => n));

test("the HOOK-58 ledger draws four first holds, two later arrivals, and keeps passed reruns apart from untested decisions", () => {
  const ctx = ctxOf("HOOK-58");
  const before = ledgerOf(ctx, ctx.part.rows, false);
  const after = ledgerOf(ctx, ctx.part.rows, true);
  assert.deepEqual(kinds(before), { hold: 4, pending: 2, pass: 9, na: 12, submit: 1 });
  assert.deepEqual(kinds(after), { hold: 4, late: 2, pass: 9, na: 12, submit: 1 });
  assert.equal(after.find((g) => g.kind === "pass").rows[0].decision_id, "d3_postorig_claude");
  for (const [arrived, want] of [[null, kinds(before)], [ctx.part.arrivals, kinds(after)]]) {
    const html = tallyBlock(ctx, tallyOf(ctx.part, arrived));
    const svg = /<svg class="lg" [\s\S]*?<\/svg>/.exec(html)[0];
    assert.deepEqual(cells(svg), want);
    assert.equal((svg.match(/class="c pass fix"/g) || []).length, 1);
    assert.match(svg, /class="arc"/);
  }
  const legend = text(/<p class="sum"[\s\S]*?<\/p>/.exec(tallyBlock(ctx, tallyOf(ctx.part, ctx.part.arrivals)))[0]).trim();
  assert.equal(legend, "4 first holds + 2 held after No. 001 · 9 passed the rerun + 12 no applicable test · 1 held at submit = 28 decisions in the No. 002 sweep .");
  const page = ctxOf("PAGE-9");
  assert.deepEqual(kinds(ledgerOf(page, page.part.rows, true)), { hold: 8, pass: 2 });
});

test("MAIL-77 has one comparison: the failing decision, the lesson version the spared agent read, and the tested fix", () => {
  const ctx = ctxOf("HOOK-58");
  const cmp = comparisonOf(ctx, "MAIL-77");
  assert.equal(cmp.failing.card.decision_id, "meko_t2_1");
  assert.equal(cmp.spared.card.decision_id, "d3_postorig_claude");
  assert.equal(cmp.failing.receipt.outcome, "fail");
  assert.equal(cmp.spared.receipt.outcome, "pass");
  assert.equal(comparisonOf(ctx, "NOTIF-204"), null);
  assert.equal(comparisonOf(ctx, "NOPE-1"), null);
  const html = compareHTML(ctx, "MAIL-77");
  const t = text(html);
  for (const s of [
    "recorded run 7 Dec 2026",
    "Read HOOK-58 v1 101b540d at rank 0",
    "Failed the YugabyteDB rerun",
    "300 of 600 sends duplicated",
    "verification #15",
    "Recall No. 001",
    "Each tenant is drained by exactly one relay worker (relays are tenant-partitioned).",
    "PLAT-204: relay fleet autoscales. one relay per tenant → several relays may drain the same tenant.",
    "hash f6eec264 · read by the spared agent",
    "Spared agent’s read: rank 0, score 0.692; knowledge chunk 3eb0df4b rerank 0.998",
    "The ledger stores what agents retrieved, not the lesson’s full text.",
    "Read HOOK-58 v2 f6eec264 at rank 0",
    "Passed the YugabyteDB rerun",
    "0 duplicates of 600 sends",
    "verification #41",
    "Copy guarded transaction",
    "Nothing on this page runs live.",
  ]) assert.ok(t.includes(s), `comparison missing: ${s}`);
  assert.match(html, /<s>Each tenant is drained by exactly one relay worker/);
  assert.match(html, /<span class="add">SELECT pg_try_advisory_xact_lock\(7707, \$1\);<\/span>/);
  assert.match(html, /<span class="bad">FOR UPDATE;<\/span>/);
  assert.match(html, /aria-label="One memory id, 3 versions: v1 101b540d, v2 f6eec264, v3 f7dd5c4b\. The failed decision read v1; the spared agent read v2\."/);
  const page = compareHTML(ctxOf("PAGE-9"), "AUDIT-88");
  assert.ok(text(page).includes("on AUDIT-94") && text(page).includes("50,676"));
});

test("the MAIL-77 comparison counts a passed rerun and “no applicable test” as different outcomes", () => {
  const ctx = ctxOf("HOOK-58");
  const cmp = comparisonOf(ctx, "MAIL-77");
  assert.equal(cmp.rows.length, 12);
  assert.deepEqual(kinds(ledgerOf(ctx, cmp.rows, true)), { hold: 4, late: 2, pass: 5, submit: 1 });
  const html = compareHTML(ctx, "MAIL-77");
  const rows = [...html.matchAll(/<li><span class="outcome (\w+)">[\s\S]*?<\/span><b>(\d+)<\/b><span>([\s\S]*?)<\/span><\/li>/g)].map((m) => [m[1], Number(m[2]), text(m[3]).trim()]);
  assert.deepEqual(rows.map((r) => r.slice(0, 2)), [["fail", 6], ["pass", 5], ["not_applicable", 1]]);
  assert.ok(rows[1][2].startsWith("The SQL was rerun and passed."));
  assert.ok(rows[2][2].startsWith("Nothing was rerun, so this is not a pass."));
});

test("no receipt presents an untested decision as a passed rerun", () => {
  const seen = { fail: 0, pass: 0, not_applicable: 0 };
  for (const key of ["HOOK-58", "PAGE-9"]) {
    const ctx = ctxOf(key);
    for (const r of ctx.part.rows) {
      const html = drawerHTML(details.get(r.decision_id), ctx);
      const head = html.slice(0, html.indexOf('class="dscroll"'));
      const marks = [...head.matchAll(/<span class="outcome (\w+)">/g)].map((m) => m[1]);
      assert.deepEqual(marks, [r.outcome], `${r.decision_id} head`);
      assert.ok(text(head).includes(OUTCOME[r.outcome]), r.decision_id);
      seen[r.outcome]++;
      if (r.outcome !== "not_applicable") continue;
      const t = text(html);
      for (const bad of [OUTCOME.pass, "The same rerun passed it", "Passed the same rerun"]) assert.ok(!t.includes(bad), `${r.decision_id} says “${bad}” with no rerun`);
      assert.ok(t.includes("no applicable test, nothing was rerun") || t.includes("Its YugabyteDB rerun passed."), r.decision_id);
    }
  }
  assert.deepEqual(seen, { fail: 14, pass: 11, not_applicable: 13 });
  const board = renderBoard(ctxOf("HOOK-58"));
  const labels = [...board.matchAll(/class="mtag ([^"]*)"[^>]*aria-label="([^"]*)"/g)];
  for (const [, cls, label] of labels) {
    if (/\bna\b/.test(cls)) assert.ok(label.includes("no applicable test") && !label.includes("passed"), label);
    if (/\bpass\b/.test(cls)) assert.ok(label.includes("passed the YugabyteDB rerun"), label);
  }
});

test("the opening board keeps secondary record behind one disclosure", () => {
  const html = renderBoard(ctxOf("HOOK-58"));
  assert.equal((html.match(/<details/g) || []).length, 1);
  const rec = /<details class="rec">[\s\S]*?<\/details>/.exec(html)[0];
  for (const s of ["No. 001 (v2, 12:23 UTC)", "unverified holds", "See the receipts", "Knowledge", "Trace", "Evidence"]) assert.ok(text(rec).includes(s), s);
  const notice = /<section class="notice"[\s\S]*?<\/section>/.exec(html)[0];
  for (const s of ["No. 001 (v2, 12:23 UTC)", "Knowledge", "precision"]) assert.ok(!text(notice).includes(s), `notice still carries ${s}`);
  assert.ok(text(notice).includes("Meko memory ee971ced 101b540d → f6eec264 → f7dd5c4b"));
  assert.ok(!html.includes('class="stub"'));
});

test("no board says every swept decision was rerun: swept and YugabyteDB-tested counts are derived apart", () => {
  for (const [key, want] of [["HOOK-58", { swept: 28, fail: 6, pass: 9, na: 13 }], ["PAGE-9", { swept: 10, fail: 8, pass: 2, na: 0 }]]) {
    const ctx = ctxOf(key);
    assert.deepEqual({ swept: ctx.part.rows.length, ...outcomeSplit(ctx.part.rows) }, want);
    const html = renderBoard(ctx);
    assert.doesNotMatch(text(html), /rer[au]ns? all|rer[au]ns? each|rer[au]n every/i, key);
  }
  const rec = /<details class="rec">[\s\S]*?<\/details>/.exec(renderBoard(ctxOf("HOOK-58")))[0];
  const pre = text(/<span class="ph-pre">([\s\S]*?)<\/span><span class="ph-post">/.exec(rec)[1]);
  const post = text(/<span class="ph-post">([\s\S]*?)<\/span><\/p>/.exec(rec)[1]);
  assert.ok(pre.endsWith("sweeps all 28 and reruns 15 on YugabyteDB; 13 have no applicable test."), pre);
  assert.ok(post.endsWith("swept all 28 and reran 15 on YugabyteDB: 6 failed, 9 passed; 13 had no applicable test."), post);
});

const ownRead = (d, lesson) =>
  d.lineage
    .filter((l) => l.lesson_key === lesson.lesson_key && l.item_kind === "memory" && l.item_id === lesson.meko_memory_id)
    .sort((a, b) => a.rank - b.rank || b.score - a.score)[0];

test("every receipt, tag and mini tag takes the memory id, hash, query, rank and score from one lineage row", () => {
  let seen = 0;
  const moved = [];
  for (const key of ["HOOK-58", "PAGE-9"]) {
    const ctx = ctxOf(key);
    const board = renderBoard(ctx);
    for (const r of ctx.part.rows) {
      const d = details.get(r.decision_id);
      const own = ownRead(d, ctx.lesson);
      assert.ok(own, `${r.decision_id} has no ${key} memory row`);
      const id8 = own.item_id.slice(0, 8);
      const hash8 = own.memory_hash.slice(0, 8);
      const html = drawerHTML(d, ctx);
      const t = text(html);
      const step = t.slice(t.indexOf("What the agent read in Meko"), t.indexOf("Lesson by"));
      assert.ok(step.includes(`Memory ${id8} ${key} at rank ${own.rank} , score ${own.score.toFixed(3)}`), `${r.decision_id} memory line: ${step}`);
      assert.ok(step.includes(`Hash seen ${hash8}`), `${r.decision_id} hash seen: ${step}`);
      assert.ok(html.includes(`<dd class="q">“${own.query.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")}”</dd>`), `${r.decision_id} query`);
      const ranks = [...t.matchAll(/(?:at|corrected lesson at|HOOK-58 at|PAGE-9 at) rank (\d+)/g)].map((m) => Number(m[1]));
      assert.ok(ranks.length && ranks.every((x) => x === own.rank), `${r.decision_id} states rank ${[...new Set(ranks)]}, its memory row says ${own.rank}`);
      const face = new RegExp(`data-card="${r.decision_id}"[\\s\\S]*?</button>`).exec(board + ctx.part.arrivals.filter((a) => a.decision_id === r.decision_id).map((a) => arrivalTag(a, d, ctx)).join(""))[0];
      const faceRanks = [...text(face).matchAll(/rank (\d+)/g)].map((m) => Number(m[1]));
      assert.ok(faceRanks.length && faceRanks.every((x) => x === own.rank), `${r.decision_id} tag says rank ${faceRanks}, its memory row says ${own.rank}`);
      if (/class="tag /.test(face)) assert.ok(text(face).includes(hash8), `${r.decision_id} tag hash`);
      const agg = d.card.lessons_read.find((l) => l.lesson_key === key).best_rank;
      const loose = d.lineage.filter((l) => l.lesson_key === key && l.item_kind === "memory").sort((a, b) => a.rank - b.rank || b.score - a.score)[0];
      if (agg !== own.rank || loose.item_id !== own.item_id) moved.push(r.decision_id);
      seen++;
    }
  }
  assert.equal(seen, 38);
  assert.equal(moved.length, 11, "the eleven decisions whose aggregate rank or first text match is not their lesson memory row");
  const t = text(drawerHTML(details.get("codexmeko_t2_1"), ctxOf("HOOK-58")));
  assert.ok(t.includes("Memory ee971ced HOOK-58 at rank 2 , score 0.559"));
  assert.ok(!t.includes("3e19ca50") && !t.includes("0.621"));
});

test("a held tag's accessible name follows the phase: approved before the recall, on hold after", () => {
  const ctx = ctxOf("HOOK-58");
  const row = ctx.part.held[0];
  const html = heldTag(row, details.get(row.decision_id), ctx, 0);
  assert.match(html, /data-pre="MAIL-77, Claude Code, approved: open trace"/);
  assert.match(html, /data-post="MAIL-77, Claude Code, on hold: open trace"/);
});

test("every displayed SQL block is the stored decision's SQL, character for character", () => {
  const stored = (id) => snap.decisions[id].candidate_sql.replace(/\s+$/, "");
  for (const [key, ticket] of [["HOOK-58", "MAIL-77"], ["PAGE-9", "AUDIT-88"]]) {
    const ctx = ctxOf(key);
    const cmp = comparisonOf(ctx, ticket);
    const html = compareHTML(ctx, ticket);
    const fail = pres(/<li class="cp fail">[\s\S]*?<\/li>/.exec(html)[0]);
    const fix = pres(/<li class="cp fix">[\s\S]*?<\/li>\s*<\/ol>/.exec(html)[0]);
    assert.deepEqual(fail, [stored(cmp.failing.card.decision_id)], `${ticket} failing SQL`);
    assert.deepEqual(fix, [stored(cmp.spared.card.decision_id)], `${ticket} fix SQL`);
    for (const r of ctx.part.rows) {
      const receipt = drawerHTML(details.get(r.decision_id), ctx);
      const submitted = pres(receipt.slice(receipt.indexOf("What it submitted")))[0];
      assert.equal(submitted, stored(r.decision_id), `${r.decision_id} submitted SQL`);
    }
  }
});
