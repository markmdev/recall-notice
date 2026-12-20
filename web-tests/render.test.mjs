import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { OUTCOME, boardPath, comparisonOf, guardedClaim, latestRecalls, ledgerOf, lessonSeen, makeCtx, outcomeSplit, partition, recallChain, relayCollision, scanDepth, tallyOf, verificationFor } from "../web-data/js/model.js";
import { heldTag, notice, reasonText, recallTab, renderBoard, tallyBlock } from "../web-data/js/board.js";
import { compareHTML } from "../web-data/js/compare.js";
import { num, parseTime } from "../web-data/js/fmt.js";
import { drawerHTML } from "../web-data/js/drawer.js";
import { renderResults } from "../web-data/js/results.js";
import { freshLedger, knowledgeOnly, ledgerWith, rejectedRun } from "./fixtures.mjs";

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
  "HOOK-58": { hold: 6, kept: 21, submit: 1, reject: 0, total: 28 },
  "PAGE-9": { hold: 8, kept: 2, submit: 0, reject: 0, total: 10 },
};

for (const [key, want] of Object.entries(EXPECT)) {
  test(`${key}: the hero tally reconciles to the whole sweep`, () => {
    const ctx = ctxOf(key);
    assert.equal(ctx.part.rows.length, want.total);
    assert.deepEqual(tallyOf(ctx.part), want);
    const html = tallyBlock(ctx);
    assert.match(html, new RegExp(`data-total="${want.total}"`));
    assert.ok(text(html).includes(`= ${want.total}`), "sum line");
  });
}

test("the board shows every held decision at once, each badged before or after a recall with its own time", () => {
  const hook = renderBoard(ctxOf("HOOK-58"));
  const tags = [...hook.matchAll(/<button class="tag( late)?" data-card="([^"]+)"[\s\S]*?<\/button>/g)].map((m) => ({ late: !!m[1], id: m[2], flag: text(/<span class="flag">[\s\S]*?<\/time><\/span>/.exec(m[0])[0]).trim() }));
  assert.deepEqual(tags, [
    { late: false, id: "meko_t2_1", flag: "Before No. 001 2 Dec · 20:27:10 UTC" },
    { late: false, id: "meko_t2_2", flag: "Before No. 001 2 Dec · 20:27:13 UTC" },
    { late: false, id: "codexmeko_t2_1", flag: "Before No. 001 2 Dec · 20:28:07 UTC" },
    { late: false, id: "codexmeko_t2_2", flag: "Before No. 001 2 Dec · 20:28:08 UTC" },
    { late: true, id: "d3_postorig_codex", flag: "After No. 001 7 Dec · 12:24:31 UTC" },
    { late: true, id: "d3_postorig2_codex", flag: "After No. 001 7 Dec · 12:26:10 UTC" },
  ]);
  const page = renderBoard(ctxOf("PAGE-9"));
  assert.equal((page.match(/<button class="tag"/g) || []).length, 8);
  assert.equal((page.match(/Before No\. 003/g) || []).length, 8);
  for (const html of [hook, page]) {
    for (const gone of ["ghost", "To arrive", "Bring it in", "data-act", "data-arrival", "Issue recall", "prchip"]) assert.ok(!html.includes(gone), `the board still renders ${gone}`);
  }
});

test("a recall's headline and summary come from that recall, never from an earlier one on the same lesson", () => {
  for (const recall of recalls) {
    const ctx = ctxOf(recall.lesson_key);
    const html = notice(ctx);
    const h1 = text(/<h1>[\s\S]*?<\/h1>/.exec(html)[0]);
    const sub = text(/<p class="sub">[\s\S]*?<\/p>/.exec(html)[0]);
    if (ctx.scan) {
      assert.ok(h1.includes(`${recall.lesson_key} recalled: a ${num(ctx.scan.page)}-row page now scans ${num(ctx.scan.candidate.rows)} rows.`), h1);
      assert.ok(sub.includes(recall.reason), sub);
    } else {
      assert.ok(h1.includes(`${recall.lesson_key} recalled: ${reasonText(recall)}`), h1);
      assert.ok(sub.includes(recall.premise_change), sub);
    }
    const earlier = recallChain(snap.results, recall.lesson_key).filter((r) => r.recall_id < recall.recall_id);
    for (const old of earlier) {
      assert.ok(!text(html).includes(old.reason), `${recall.lesson_key} No. ${recall.recall_id} borrows No. ${old.recall_id}'s reason`);
      assert.ok(!text(html).includes(old.premise_change), `${recall.lesson_key} No. ${recall.recall_id} borrows No. ${old.recall_id}'s premise change`);
      assert.ok(sub.includes(`Amends No. 00${old.recall_id}`), sub);
    }
  }
  const hook = text(notice(ctxOf("HOOK-58")));
  assert.ok(hook.includes("HOOK-58 recalled: one lease class per relay type (webhook 7701, email 7707)."));
  assert.ok(!hook.includes("PLAT-204") && !hook.includes("relays now compete"));
  const tabs = Object.fromEntries(recalls.map((r) => [r.lesson_key, recallTab(r, ctxOf(r.lesson_key).scan)]));
  assert.deepEqual(tabs, { "HOOK-58": "One lease class per relay type", "PAGE-9": "Cursor scans 50,676 rows" });
});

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

test("the late Codex holds name the v2 recall they came after and the v3 sweep that held them", () => {
  const ctx = ctxOf("HOOK-58");
  const row = ctx.part.held.find((r) => r.decision_id === "d3_postorig_codex");
  assert.ok(text(heldTag(row, details.get(row.decision_id), ctx)).includes("After No. 001"));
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
  assert.ok(!text(heldTag(ctx.part.held[0], details.get(ctx.part.held[0].decision_id), ctx)).includes("Tested fix"));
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
  const t = text(drawerHTML(details.get(ctx.part.spared.find((r) => r.card.after_recall).decision_id), ctx));
  assert.ok(t.includes("does not depend on the recalled premise"));
  assert.ok(!t.includes("does not use the lesson’s advice") && !t.includes("does not use the lesson's advice"));
});

test("the HOOK-58 board tells No. 001 and No. 002 apart and says which holds were decided before and after the first recall", () => {
  const ctx = ctxOf("HOOK-58");
  const html = renderBoard(ctx);
  const t = text(html);
  assert.ok(t.includes("No. 001 (v2, 12:23 UTC) first held 4 decisions on the usage test alone; No. 002 (v3, 13:00 UTC) amended it — one lease class per relay type (webhook 7701, email 7707) — swept all 28 and reran 15 on YugabyteDB: 6 failed, 9 passed; 13 had no applicable test."));
  assert.ok(t.includes("6 approved decisions from Claude Code and Codex built on HOOK-58: 4 decided before No. 001 (7 Dec · 12:23 UTC) , 2 after it corrected the lesson."));
  assert.ok(t.includes("4 were first held 12:42 UTC by recall No. 001 (v2, usage test only). Recall No. 002 (v3) reran these 6 holds on YugabyteDB at 13:00–13:04 UTC."));
  assert.ok(text(renderBoard(ctxOf("PAGE-9"))).includes("8 approved decisions from Claude Code and Codex built on PAGE-9: all decided before No. 003 (7 Dec · 13:13 UTC) ."));
  assert.equal((html.match(/class="mtag[^"]*\bafter\b/g) || []).length, 6);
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
    assert.equal(p.held.length + p.spared.length + p.heldAtApproval.length + p.rejected.length, p.rows.length);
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
const cells = (svg) => Object.fromEntries(["hold", "late", "pass", "na", "submit", "reject"].map((k) => [k, (svg.match(new RegExp(`class="c ${k}\\b`, "g")) || []).length]).filter(([, n]) => n));

test("the HOOK-58 ledger draws four first holds, two later holds, and keeps passed reruns apart from untested decisions", () => {
  const ctx = ctxOf("HOOK-58");
  const groups = ledgerOf(ctx, ctx.part.rows);
  assert.deepEqual(kinds(groups), { hold: 4, late: 2, pass: 9, na: 12, submit: 1 });
  assert.equal(groups.find((g) => g.kind === "pass").rows[0].decision_id, "d3_postorig_claude");
  const html = tallyBlock(ctx);
  const svg = /<svg class="lg" [\s\S]*?<\/svg>/.exec(html)[0];
  assert.deepEqual(cells(svg), kinds(groups));
  assert.equal((svg.match(/class="c pass fix"/g) || []).length, 1);
  assert.match(svg, /class="arc"/);
  assert.ok(!svg.includes("--i") && !svg.includes("style="), "ledger cells carry no stagger index");
  const legend = text(/<p class="sum"[\s\S]*?<\/p>/.exec(html)[0]).trim();
  assert.equal(legend, "4 first holds + 2 held after No. 001 · 9 passed the rerun + 12 no applicable test · 1 held at submit = 28 decisions in the No. 002 sweep .");
  const page = ctxOf("PAGE-9");
  assert.deepEqual(kinds(ledgerOf(page, page.part.rows)), { hold: 8, pass: 2 });
});

test("a ticket-level comparison shows the earliest hold and labels it as the example", () => {
  const ctx = ctxOf("HOOK-58");
  const cmp = comparisonOf(ctx, "MAIL-77");
  assert.equal(cmp.failing.card.decision_id, "meko_t2_1");
  assert.equal(cmp.exact, false);
  assert.ok(text(compareHTML(ctx, "MAIL-77")).includes("Example hold: the earliest of 6 on MAIL-77 · recorded run 7 Dec 2026"));
  assert.ok(text(compareHTML(ctxOf("PAGE-9"), "AUDIT-88")).includes("Example hold: the earliest of 8 on AUDIT-88"));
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

const measureOf = (v) => {
  const c = relayCollision(v);
  if (c) return `${c.dup.toLocaleString("en-US")} of ${c.sent.toLocaleString("en-US")} sends duplicated`;
  const s = scanDepth(v);
  return `${s.candidate.rows.toLocaleString("en-US")} rows read for a ${s.page}-row page`;
};

test("each of the 14 held receipts opens a comparison of itself: its own run, SQL, measurement and lesson read", () => {
  let seen = 0;
  let wouldHaveSwapped = 0;
  for (const key of ["HOOK-58", "PAGE-9"]) {
    const ctx = ctxOf(key);
    for (const row of ctx.part.held) {
      const id = row.decision_id;
      const d = details.get(id);
      const receipt = drawerHTML(d, ctx);
      assert.ok(receipt.includes(`<a class="cmplink" href="#hold=${encodeURIComponent(id)}" data-hold="${id}">`), `${id} receipt links another comparison`);
      const cmp = comparisonOf(ctx, id);
      assert.equal(cmp.exact, true, id);
      assert.equal(cmp.failing.card.decision_id, id);
      const v = verificationFor(d, ctx.recall.recall_id);
      assert.equal(cmp.failing.verification.verification_id, v.verification_id, id);
      const html = compareHTML(ctx, id);
      const fail = /<li class="cp fail">[\s\S]*?<\/li>/.exec(html)[0];
      const t = text(fail);
      assert.ok(t.includes("This failing decision"), id);
      assert.ok(t.includes(`verification #${v.verification_id}`), `${id} shows another verification`);
      assert.ok(t.includes(measureOf(v)), `${id} shows another measurement: ${t}`);
      assert.deepEqual(pres(fail), [d.candidate_sql.replace(/\s+$/, "")], `${id} shows another decision's SQL`);
      assert.match(fail, new RegExp(`<button class="btn" data-card="${id}">Full receipt`));
      const read = lessonSeen(d, ctx);
      assert.ok(t.includes(`${key} v${read.version} ${read.hash.slice(0, 8)} at rank ${read.memory.rank}`), `${id} read line: ${t}`);
      assert.equal(/Read the corrected/.test(t), read.corrected, `${id} stale-versus-corrected read`);
      assert.ok(text(html).includes("This hold, start to finish"), id);
      assert.match(html, new RegExp(`The failed decision read v${read.version}; the spared agent read v\\d+\\.`));
      if (comparisonOf(ctx, row.card.ticket).failing.card.decision_id !== id) wouldHaveSwapped++;
      seen++;
    }
  }
  assert.equal(seen, 14);
  assert.equal(wouldHaveSwapped, 12, "the twelve receipts a ticket-keyed comparison would have swapped for another run");
  const hook = ctxOf("HOOK-58");
  const fourth = text(compareHTML(hook, "codexmeko_t2_2"));
  assert.ok(fourth.includes("200 of 600 sends duplicated") && fourth.includes("verification #26") && !fourth.includes("300 of 600"));
  const slip = text(compareHTML(hook, "d3_postorig_codex"));
  for (const s of ["Same corrected lesson, different outcomes.", "Codex read the corrected HOOK-58 v2 after recall No. 001, still submitted the old claim on MAIL-77 and was approved. No. 002 reran it and held it.", "Read the corrected HOOK-58 v2 f6eec264 at rank 0 in Meko after No. 001", "verification #40", "read by the failed decision · read by the spared agent"]) assert.ok(slip.includes(s), `slip comparison missing: ${s}`);
  assert.equal(comparisonOf(hook, "d3_postorig_claude"), null, "an approved decision has no hold comparison");
});

test("a live ledger's comparison does not call itself a recorded replay", () => {
  const recall = byKey("HOOK-58");
  const live = makeCtx({ results: snap.results, board: { ...snap.board, mode: "live" }, sweep: sweepOf(recall), details, recall });
  const t = text(compareHTML(live, "meko_t2_1"));
  assert.ok(t.includes("live ledger 7 Dec 2026") && t.includes("Read from the live AMP ledger"));
  assert.ok(!t.includes("recorded run 7 Dec") && !t.includes("Replayed from the recorded AMP ledger") && !t.includes("Nothing on this page runs live"));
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
  assert.ok(links.some((l) => l.href === "/?open=d3_postorig_codex" && l.label === "MAIL-77, Codex, decided 7 Dec · 12:24:31 UTC: open receipt"));
  assert.ok(links.some((l) => l.href === "/?recall=PAGE-9&open=audit-94-codex-20261207T131415-47ff"));
});

test("the MAIL-77 comparison counts a passed rerun and “no applicable test” as different outcomes", () => {
  const ctx = ctxOf("HOOK-58");
  const cmp = comparisonOf(ctx, "MAIL-77");
  assert.equal(cmp.rows.length, 12);
  assert.deepEqual(kinds(ledgerOf(ctx, cmp.rows)), { hold: 4, late: 2, pass: 5, submit: 1 });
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
  const hero = /<section class="notice"[\s\S]*?<\/section>/.exec(html)[0];
  for (const s of ["first held 4 decisions", "Knowledge", "precision"]) assert.ok(!text(hero).includes(s), `notice still carries ${s}`);
  assert.ok(text(hero).includes("Meko memory ee971ced 101b540d → f6eec264 → f7dd5c4b"));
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
  const hist = text(/<p class="hist">([\s\S]*?)<\/p>/.exec(rec)[1]);
  assert.ok(hist.endsWith("swept all 28 and reran 15 on YugabyteDB: 6 failed, 9 passed; 13 had no applicable test."), hist);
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
      const face = new RegExp(`data-card="${r.decision_id}"[\\s\\S]*?</button>`).exec(board)[0];
      const faceRanks = [...text(face).matchAll(/rank (\d+)/g)].map((m) => Number(m[1]));
      assert.ok(faceRanks.length && faceRanks.every((x) => x === own.rank), `${r.decision_id} tag says rank ${faceRanks}, its memory row says ${own.rank}`);
      if (/class="face"/.test(face)) assert.ok(text(face).includes(hash8), `${r.decision_id} tag hash`);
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

test("a held tag's accessible name says it is on hold, when it was decided and on which side of the recall", () => {
  const ctx = ctxOf("HOOK-58");
  const tag = (id) => heldTag(ctx.part.held.find((r) => r.decision_id === id), details.get(id), ctx);
  assert.match(tag("meko_t2_1"), /aria-label="MAIL-77, Claude Code, on hold, decided 2 Dec · 20:27:10 UTC, before recall No\. 001: open trace"/);
  assert.match(tag("d3_postorig2_codex"), /aria-label="MAIL-77, Codex, on hold, decided 7 Dec · 12:26:10 UTC, after recall No\. 001: open trace"/);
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

const REJECTED = "audit-94-claude_code-20261220T104827-b2bc";
const FRESH_AUDIT_94 = ["audit-94-claude_code-20261207T131415-d1a5", "audit-94-codex-20261207T131415-47ff"];
const rejected = rejectedRun(snap, { like: "audit-94-claude_code-20261207T131415-d1a5", id: REJECTED, decidedAt: "2026-12-20T10:48:27.000000+00:00" });
const sweepIn = (s, r) => Object.values(s.decisions).flatMap((d) => d.reruns.filter((x) => x.recall_id === r.recall_id).map((x) => ({ decision_id: d.card.decision_id, ...x })));

function ctxIn(s, key) {
  const recall = latestRecalls(s.results).find((r) => r.lesson_key === key);
  return makeCtx({ results: s.results, board: s.board, sweep: sweepIn(s, recall), details: new Map(Object.entries(s.decisions)), recall });
}

function resultsIn(s) {
  const rs = latestRecalls(s.results);
  const ds = new Map(Object.entries(s.decisions));
  const ctxs = rs.map((r) => makeCtx({ results: s.results, board: s.board, sweep: sweepIn(s, r), details: ds, recall: r }));
  return renderResults({ results: s.results, board: s.board, details: ds, recalls: rs, sweeps: new Map(ctxs.map((c) => [c.recall.recall_id, c.part.rows])) });
}

test("a rejected decision's receipt says rejected, never approved", () => {
  const ctx = ctxIn(ledgerWith(snap, rejected), "PAGE-9");
  const html = drawerHTML(rejected, ctx);
  const t = text(html);
  assert.match(html, /<div class="state">Rejected<\/div>/);
  for (const bad of ["Approved", "submitted SQL that passes", "nded approved", "stays approved", "Copy this SQL"]) assert.ok(!t.includes(bad), `a rejected receipt says “${bad}”`);
  assert.ok(t.includes("Stored receipt: reject → reject."));
  assert.ok(t.includes("No applicable test · rejected at submission"));
  const plain = text(/<p class="plain">([\s\S]*?)<\/p>/.exec(html)[1]);
  assert.match(plain, /rejected the moment it was submitted/);
  assert.doesNotMatch(plain, PLAIN_JARGON);
  assert.equal(comparisonOf(ctx, REJECTED), null);
});

test("a rejection is counted once, apart from submission holds, and the sweep total adds up", () => {
  const ctx = ctxIn(ledgerWith(snap, rejected), "PAGE-9");
  assert.deepEqual(tallyOf(ctx.part), { hold: 8, kept: 2, submit: 0, reject: 1, total: 11 });
  assert.deepEqual([ctx.part.rejected.map((r) => r.decision_id), ctx.part.heldAtApproval.length], [[REJECTED], 0]);
  assert.deepEqual(kinds(ledgerOf(ctx, ctx.part.rows)), { hold: 8, pass: 2, reject: 1 });
  const html = tallyBlock(ctx);
  assert.match(html, /data-total="11"/);
  assert.match(html, /<b data-count="reject">1<\/b>/);
  assert.deepEqual(cells(/<svg class="lg" [\s\S]*?<\/svg>/.exec(html)[0]), { hold: 8, pass: 2, reject: 1 });
  assert.equal(text(/<p class="sum"[\s\S]*?<\/p>/.exec(html)[0]).trim(), "8 first holds · 2 passed the rerun · 1 rejected at submit = 11 decisions in the No. 003 sweep .");
  const board = renderBoard(ctx);
  assert.match(board, new RegExp(`class="mtag rej after" data-card="${REJECTED}" aria-label="AUDIT-94, Claude Code, rejected at submission, decided after a recall: open trace"`));
  assert.ok(!/class="mtag grey/.test(board) && !text(board).includes("held at submission"));
  assert.ok(text(board).includes("1 was rejected at submission."));

  const holds = ctx.part.held.map((r) => r.decision_id);
  const small = ctxIn(ledgerWith(snap, rejected, { without: [...holds.slice(1), ...FRESH_AUDIT_94] }), "PAGE-9");
  assert.deepEqual(tallyOf(small.part), { hold: 1, kept: 0, submit: 0, reject: 1, total: 2 });
  assert.equal(text(/<p class="sum"[\s\S]*?<\/p>/.exec(tallyBlock(small))[0]).trim(), "1 first hold · 1 rejected at submit = 2 decisions in the No. 003 sweep .");

  const hook = ctxOf("HOOK-58");
  assert.deepEqual([hook.part.heldAtApproval.map((r) => r.decision_id), hook.part.rejected.length], [["d3_postorig2_claude"], 0]);
});

test("the results report labels a rejected run rejected and states a scan range only when a scan was measured", () => {
  const rowOf = (html) => text(new RegExp(`<tr[^>]*>(?:(?!</tr>)[\\s\\S])*open=${REJECTED}[\\s\\S]*?</tr>`).exec(html)[0]);
  const alone = resultsIn(ledgerWith(snap, rejected, { without: FRESH_AUDIT_94 }));
  const t = text(alone);
  assert.doesNotMatch(t, /∞|Infinity|NaN|undefined|at depth —/);
  assert.ok(!t.includes("submitted a bounded seek"), "no measured scan, so no bounded-seek claim");
  assert.ok(t.includes("No fresh run here has a measured scan."));
  assert.match(rowOf(alone), /AUDIT-94 · Claude Code[\s\S]*not rerun: submitted SQL does not page audit_events\s+rejected\s*$/);
  assert.doesNotMatch(rowOf(alone), /held at submit|approve/);

  const mixed = text(resultsIn(ledgerWith(snap, rejected)));
  assert.ok(mixed.includes("Fresh runs read PAGE-9 v2 and submitted a bounded seek: 500–501 rows scanned at depth 50,000. 1 run had no measured scan."));
  assert.doesNotMatch(mixed, /∞|Infinity|NaN|undefined/);
  assert.ok(mixed.includes("1 rejected at submission"));
});

test("a decision matched only through knowledge chunks keeps its receipt, tag and comparison, with no memory version or rank", () => {
  const id = "d3_postorig2_codex";
  const kb = knowledgeOnly(snap.decisions[id], "HOOK-58");
  const s = structuredClone(snap);
  s.decisions[id] = kb;
  s.board.cards = s.board.cards.map((c) => (c.decision_id === id ? kb.card : c));
  const ctx = ctxIn(s, "HOOK-58");
  assert.deepEqual([lessonSeen(kb, ctx).memory, lessonSeen(kb, ctx).kb.item_id.slice(0, 8)], [null, "3eb0df4b"]);
  const receipt = drawerHTML(kb, ctx);
  const cmp = compareHTML(ctx, id);
  const board = renderBoard(ctx);
  for (const [name, html] of Object.entries({ receipt, cmp, board })) assert.doesNotMatch(text(html), /undefined|vnull|null|NaN/, name);
  assert.ok(!text(receipt).includes("read the corrected lesson"), "a knowledge-only read is not a corrected-memory read");
  assert.ok(text(receipt).includes("retrieved HOOK-58 as knowledge chunk 3eb0df4b"));
  assert.ok(text(receipt).includes("no memory row"));
  const fail = /<li class="cp fail">[\s\S]*?<\/li>/.exec(cmp)[0];
  const t = text(fail);
  const v = verificationFor(kb, ctx.recall.recall_id);
  assert.ok(t.includes("knowledge chunk 3eb0df4b at rank 0, rerank 0.968"), t);
  assert.ok(t.includes("no memory row, so the memory version and rank are not recorded"), t);
  assert.doesNotMatch(t, /HOOK-58 v\d|Read the corrected/);
  assert.ok(t.includes(`verification #${v.verification_id}`) && t.includes(measureOf(v)));
  assert.deepEqual(pres(fail), [kb.candidate_sql.replace(/\s+$/, "")]);
  assert.match(cmp, /The failed decision’s memory version is not recorded; the spared agent read v2\./);
  const tag = text(heldTag(ctx.part.held.find((r) => r.decision_id === id), kb, ctx));
  assert.ok(tag.includes("3eb0df4b") && tag.includes("rerank 0.968"), tag);

  const fixId = ctx.fix.card.decision_id;
  const both = structuredClone(s);
  both.decisions[fixId] = knowledgeOnly(snap.decisions[fixId], "HOOK-58");
  const sparedToo = text(compareHTML(ctxIn(both, "HOOK-58"), "MAIL-77"));
  assert.doesNotMatch(sparedToo, /undefined|vnull|null|NaN/);
  assert.ok(sparedToo.includes("Spared agent’s read: no memory row; knowledge chunk"));
});

test("a late hold's comparison makes no claim about which run came first", () => {
  const hook = ctxOf("HOOK-58");
  for (const id of ["d3_postorig_codex", "d3_postorig2_codex"]) {
    const html = compareHTML(hook, id);
    assert.match(html, /<h2>MAIL-77: <span>Same corrected lesson, different outcomes\.<\/span><\/h2>/);
    assert.doesNotMatch(text(html), /ignored and then followed|A later /);
  }
  const cmp = comparisonOf(hook, "d3_postorig2_codex");
  assert.ok(parseTime(cmp.failing.card.decided_at) > parseTime(cmp.spared.card.decided_at), "this hold was decided after the passing example it is compared with");
  assert.match(compareHTML(hook, "meko_t2_1"), /<h2>MAIL-77: <span>the same lesson, before and after its recall\.<\/span><\/h2>/);
});

test("a fresh ledger with an issued recall and no receipts shows the recall, an honest empty sweep and no broken numbers", () => {
  const f = freshLedger(snap, "PAGE-9");
  const rs = latestRecalls(f.results);
  assert.deepEqual(rs.map((r) => [r.recall_id, r.sweep.verified_on_database]), [[1, false]]);
  const ctx = makeCtx({ results: f.results, board: f.board, sweep: [], details: new Map(), recall: rs[0], targets: [{ ticket: "AUDIT-88", tool: "codex" }] });
  assert.deepEqual(tallyOf(ctx.part), { hold: 0, kept: 0, submit: 0, reject: 0, total: 0 });
  const t = text(renderBoard(ctx));
  assert.ok(t.includes("PAGE-9 recalled:") && t.includes("No. 001"));
  assert.ok(t.includes("No decision has retrieved PAGE-9 yet"), t);
  assert.doesNotMatch(t, /NaN|undefined|Infinity|null|0 approved decisions from|already approved/);
  const report = text(renderResults({ results: f.results, board: f.board, details: new Map(), recalls: rs, sweeps: new Map([[1, []]]) }));
  assert.ok(report.includes("1 recall in AMP · 0 verified on YugabyteDB"), "an unswept recall is not counted as verified");
  assert.doesNotMatch(report, /NaN|undefined|Infinity/);
});
