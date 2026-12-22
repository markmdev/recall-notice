import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OUTCOME, comparisonOf, guardedClaim, ledgerOf, lessonSeen, makeCtx, verificationFor } from "../web-data/js/model.js";
import { bindCompare, compareHTML, renderCompare } from "../web-data/js/compare.js";
import { parseTime } from "../web-data/js/fmt.js";
import { bindDrawer, drawerHTML, renderDrawer } from "../web-data/js/drawer.js";
import { knowledgeOnly, ledgerWith } from "./fixtures.mjs";
import { REJECTED, byKey, ctxIn, ctxOf, details, kinds, measureOf, ownRead, pres, rejected, snap, sweepOf, svgTexts, text } from "./render-kit.mjs";

const history = (html) => [...html.matchAll(/<li class="[^"]*"><time datetime="[^"]*">([^<]*)<\/time><p>([\s\S]*?)<\/p><\/li>/g)].map((m) => ({ at: m[1], says: text(m[2]).trim() }));
const eventAt = (html, clock) => history(html).filter((e) => e.at.includes(clock));
const barValues = (html) => [...html.matchAll(/<span class="bv">([^<]*)<\/span>/g)].map((m) => m[1]);
const section = (html, from, to) => html.slice(html.indexOf(from), html.indexOf(to));

test("verified-fix and failed receipts draw a batch-count schematic with no elapsed-time axis", () => {
  const ctx = ctxOf("HOOK-58");
  const html = drawerHTML(details.get("meko_t2_1"), ctx);
  const ticks = [...svgTexts(html), ...barValues(html)].filter((t) => /^\d+(\.\d+)?\s*s$/.test(t.trim()));
  assert.deepEqual(ticks, []);
  assert.equal((html.match(/aria-label="Batch-count schematic: [^"]*Not a timeline\."/g) || []).length, 2);
  assert.deepEqual(barValues(html), ["3 batches · 300 rows", "3 batches · 300 rows", "300 of 600 duplicated", "3 batches · 300 rows", "3 batches · 300 rows", "0 of 600 duplicated"]);
  const t = text(html);
  for (const s of ["600 distinct sends", "6.22 s", "96.4", "337", "lease-busy skips", "16.0 ms"]) assert.ok(t.includes(s), `fix receipt missing ${s}`);
  for (const s of ["300 of 600 sends were duplicates", "4.13 s", "0.98 s", "72.6"]) assert.ok(t.includes(s), `failed receipt missing ${s}`);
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
  const firstHold = eventAt(html, "12:42:35");
  assert.equal(firstHold.length, 1);
  assert.equal(firstHold[0].at, "7 Dec · 12:42:35 UTC");
  assert.equal(firstHold[0].says, "No. 001 · HOOK-58 v2 swept it on the usage test alone. Stored receipt: approve → hold.");
  assert.ok(t.includes("No. 002 · HOOK-58 v3"));
  assert.ok(t.includes("13:00:46"));
  assert.deepEqual(eventAt(html, "20:27:10").map((e) => e.says.slice(0, 7)), ["Decided"], "only the decision itself carries the decision's time");
  assert.deepEqual(history(html).map((e) => e.at), ["2 Dec · 20:27:10 UTC", "7 Dec · 12:23:02 UTC", "7 Dec · 12:42:35 UTC", "7 Dec · 13:00:32 UTC", "7 Dec · 13:00:47 UTC"]);
  assert.match(section(html, '<header class="dhead', "</header>"), /<time datetime="2026-12-02T20:27:10[^"]*">2 Dec · 20:27:10 UTC<\/time>/);
  assert.ok(!t.includes("every agent that searches Meko now gets the new text"));
  assert.ok(t.includes("Claude Code and Codex"));
});

test("the late Codex holds name the v2 recall they came after and the v3 sweep that held them", () => {
  const ctx = ctxOf("HOOK-58");
  const html = drawerHTML(details.get("d3_postorig_codex"), ctx);
  const t = text(html);
  assert.ok(t.includes("Decided after No. 001 · HOOK-58 v2 and before No. 002 · HOOK-58 v3.") && t.includes("12:23"));
  const held = eventAt(html, "13:04:04");
  assert.equal(held.length, 1);
  assert.ok(held[0].says.startsWith("No. 002 · HOOK-58 v3 reran it on YugabyteDB: 2 relays on tenant 7: 300 duplicate sends"), held[0].says);
  assert.ok(held[0].says.endsWith("Stored receipt: approve → hold. The board keeps it on hold."), held[0].says);
  assert.match(html, /<div class="state">Hold<\/div><span class="flag">read the fix<\/span>/);
  assert.ok(!drawerHTML(details.get("meko_t2_1"), ctx).includes('class="flag"'), "a hold decided before any recall never read the fix");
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
});

const PLAIN_JARGON = /FOR UPDATE|tenant|lease class|advisory|rerank|keyset|row-value|EXPLAIN|\bSQL\b/i;

test("every receipt drawer opens with a plain-English line a non-engineer can read", () => {
  for (const key of ["HOOK-58", "PAGE-9"]) {
    const ctx = ctxOf(key);
    for (const r of ctx.part.rows) {
      const html = drawerHTML(details.get(r.decision_id), ctx);
      const m = /<p class="plain">([\s\S]*?)<\/p>/.exec(html);
      assert.ok(m, `${key} ${r.decision_id} has no plain line`);
      assert.match(html, /<div class="dscroll">\s*<p class="plain">/, "plain line comes first");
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

test("a ticket-level comparison shows the earliest hold and labels it as the example", () => {
  const ctx = ctxOf("HOOK-58");
  const cmp = comparisonOf(ctx, "MAIL-77");
  assert.equal(cmp.failing.card.decision_id, "meko_t2_1");
  assert.equal(cmp.exact, false);
  assert.ok(text(compareHTML(ctx, "MAIL-77")).includes("Example hold: the earliest of 6 on MAIL-77"));
  assert.ok(text(compareHTML(ctxOf("PAGE-9"), "AUDIT-88")).includes("Example hold: the earliest of 8 on AUDIT-88"));
  assert.equal(cmp.spared.card.decision_id, "d3_postorig_claude");
  assert.equal(cmp.failing.receipt.outcome, "fail");
  assert.equal(cmp.spared.receipt.outcome, "pass");
  assert.equal(comparisonOf(ctx, "NOTIF-204"), null);
  assert.equal(comparisonOf(ctx, "NOPE-1"), null);
  const html = compareHTML(ctx, "MAIL-77");
  const t = text(html);
  for (const s of [
    "Recorded run 7 Dec 2026, replayed from the AMP ledger",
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
    "Opening this comparison runs no SQL.",
  ]) assert.ok(t.includes(s), `comparison missing: ${s}`);
  assert.match(html, /<s>Each tenant is drained by exactly one relay worker/);
  assert.match(html, /<span class="add">SELECT pg_try_advisory_xact_lock\(7707, \$1\);<\/span>/);
  assert.match(html, /<span class="bad">FOR UPDATE;<\/span>/);
  assert.match(html, /aria-label="One memory id, 3 versions: v1 101b540d, v2 f6eec264, v3 f7dd5c4b\. The failed decision read v1; the spared agent read v2\."/);
  const page = compareHTML(ctxOf("PAGE-9"), "AUDIT-88");
  assert.ok(text(page).includes("on AUDIT-94") && text(page).includes("50,676"));
});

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
      assert.ok(t.includes("This hold") && !t.includes("Example hold"), id);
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
  assert.ok(t.includes("Live ledger 7 Dec 2026, read from the AMP ledger"));
  assert.doesNotMatch(t, /Recorded run 7 Dec|replayed from|Opening this comparison runs no SQL/i);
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
      const verdict = html.slice(0, html.indexOf('class="mores"'));
      const marks = [...verdict.matchAll(/<span class="outcome (\w+)">/g)].map((m) => m[1]);
      assert.deepEqual(marks, [r.outcome], `${r.decision_id} verdict`);
      assert.ok(text(verdict).includes(OUTCOME[r.outcome]), r.decision_id);
      const word = r.new_verdict === "hold" ? (r.card.flipped_by_recall_id == null ? "Held at submission" : "Hold") : { pass: "Passed", not_applicable: "No applicable test" }[r.outcome];
      assert.ok(html.includes(`<div class="state">${word}</div>`), `${r.decision_id} header word`);
      seen[r.outcome]++;
      if (r.outcome !== "not_applicable") continue;
      const t = text(html);
      for (const bad of [OUTCOME.pass, "The same rerun passed it", "Passed the same rerun"]) assert.ok(!t.includes(bad), `${r.decision_id} says “${bad}” with no rerun`);
      assert.ok(t.includes("no applicable test, nothing was rerun") || t.includes("Its YugabyteDB rerun passed."), r.decision_id);
    }
  }
  assert.deepEqual(seen, { fail: 14, pass: 11, not_applicable: 13 });
});

test("every receipt, tag and mini tag takes the memory id, hash, query, rank and score from one lineage row", () => {
  let seen = 0;
  const moved = [];
  for (const key of ["HOOK-58", "PAGE-9"]) {
    const ctx = ctxOf(key);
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
      if (r.new_verdict !== "hold") continue;
      const fixSql = stored(ctx.fix.card.decision_id);
      const shownFix = pres(section(receipt, 'class="sec fix"', 'class="mores"'))[0];
      assert.equal(shownFix, (guardedClaim(fixSql) || fixSql).replace(/\s+$/, ""), `${r.decision_id} tested fix SQL`);
      if (guardedClaim(fixSql)) assert.equal(pres(receipt.slice(receipt.indexOf("Agent’s candidate SQL")))[0], fixSql, `${r.decision_id} agent's raw fix SQL`);
    }
  }
});

test("a rejected decision's receipt says rejected, never approved", () => {
  const ctx = ctxIn(ledgerWith(snap, rejected), "PAGE-9");
  const html = drawerHTML(rejected, ctx);
  const t = text(html);
  assert.match(html, /<div class="state">Rejected<\/div>/);
  for (const bad of ["Approved", "Passed", "submitted SQL that passes", "nded approved", "stays approved", "Copy SQL"]) assert.ok(!t.includes(bad), `a rejected receipt says “${bad}”`);
  assert.ok(!html.includes("data-copy"), "a rejected receipt offers nothing to copy");
  assert.ok(t.includes("Stored receipt: reject → reject."));
  assert.ok(t.includes("No applicable test · rejected at submission"));
  const plain = text(/<p class="plain">([\s\S]*?)<\/p>/.exec(html)[1]);
  assert.match(plain, /rejected the moment it was submitted/);
  assert.doesNotMatch(plain, PLAIN_JARGON);
  assert.equal(comparisonOf(ctx, REJECTED), null);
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
  for (const [name, html] of Object.entries({ receipt, cmp })) assert.doesNotMatch(text(html), /undefined|vnull|null|NaN/, name);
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

const TITLES = ["What the agent read in Meko", "Recall history", "Lab setup"];

test("the pane reads top to bottom: verdict header, plain English, database test, SQL, tested fix, then three collapsed sections", () => {
  for (const key of ["HOOK-58", "PAGE-9"]) {
    const ctx = ctxOf(key);
    for (const r of ctx.part.rows) {
      const html = renderDrawer({ ...ctx, id: r.decision_id, detail: details.get(r.decision_id) });
      assert.equal(html, drawerHTML(details.get(r.decision_id), ctx));
      const held = r.new_verdict === "hold";
      const order = ['<header class="dhead', 'class="plain"', 'class="sec verdict"', 'class="sec sql"', ...(held ? ['class="sec fix"'] : []), 'class="mores"'].map((mark) => html.indexOf(mark));
      assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), `${r.decision_id} order ${order}`);
      assert.equal(html.includes('class="sec fix"'), held, `${r.decision_id} tested fix`);
      const sections = [...html.matchAll(/<details class="more"( open)?><summary>[\s\S]*?<span>([^<]*)<\/span><\/summary>/g)];
      assert.deepEqual(sections.map((m) => m[2]), TITLES, r.decision_id);
      assert.ok(sections.every((m) => !m[1]), `${r.decision_id} opens a section by default`);
      assert.equal((html.match(/<details/g) || []).length, 3, r.decision_id);
      assert.match(html, /<button class="close" data-close aria-label="Close evidence">/);
    }
  }
});

test("reviewer notes about timing and storage sit in Lab setup, not in the body copy", () => {
  const html = drawerHTML(details.get("meko_t2_1"), ctxOf("HOOK-58"));
  const body = text(html.slice(0, html.indexOf("<span>Lab setup</span>")));
  const lab = text(html.slice(html.indexOf("<span>Lab setup</span>")));
  for (const note of ["Meko searches carry no time of their own", "Times are UTC and come from stored rows", "not a time per search", "not drawn to time", "recall.lineage"]) {
    assert.ok(lab.includes(note), `Lab setup misses: ${note}`);
    assert.ok(!body.includes(note), `body copy repeats: ${note}`);
  }
});

test("the comparison is two columns, failed and fixed, under the lesson history", () => {
  for (const [key, ref] of [["HOOK-58", "MAIL-77"], ["HOOK-58", "d3_postorig_codex"], ["PAGE-9", "AUDIT-88"]]) {
    const ctx = ctxOf(key);
    const html = renderCompare({ ...ctx, id: ref });
    assert.equal(html, compareHTML(ctx, ref));
    const list = /<ol class="cmp">([\s\S]*?)<\/ol>/.exec(html)[1];
    assert.deepEqual([...list.matchAll(/<li class="cp (\w+)">/g)].map((m) => m[1]), ["fail", "fix"], ref);
    assert.ok(html.indexOf("<h3>Lesson history</h3>") > html.indexOf('class="cscroll"') && html.indexOf("<h3>Lesson history</h3>") < html.indexOf('<ol class="cmp">'), ref);
    assert.deepEqual([...list.matchAll(/<div class="cph (\w+)"><span class="state">([^<]*)<\/span>/g)].map((m) => m.slice(1)), [["hold", ref === "d3_postorig_codex" ? "This hold" : "Example hold"], ["ok", "Tested fix"]], ref);
    assert.match(html, /<button class="close" data-close aria-label="Close comparison">/);
  }
  const page = compareHTML(ctxOf("PAGE-9"), "AUDIT-88");
  const widths = [...page.matchAll(/<span class="viz"><svg class="mbar"[^>]*aria-label="([\d,]+) rows scanned versus[^>]*>.*?<rect x="0\.00" width="([\d.]+)" height="8" fill="var\((--[\w-]+)\)"\/><\/svg>/g)].map((m) => [m[1], Number(m[2]), m[3]]);
  assert.deepEqual(widths.map((w) => [w[0], w[2]]), [["50,676", "--dot-hold"], ["501", "--dot-passed"]]);
  assert.ok(widths[0][1] === 240 && widths[1][1] < 3, `the two scans share one scale: ${widths}`);
});

test("every drawn colour is a design token", () => {
  const hook = ctxOf("HOOK-58");
  const audit = ctxOf("PAGE-9");
  const pages = [drawerHTML(details.get("meko_t2_1"), hook), drawerHTML(details.get(audit.part.held[0].decision_id), audit), compareHTML(hook, "MAIL-77"), compareHTML(audit, "AUDIT-88")];
  for (const html of pages) {
    assert.doesNotMatch(html, /#[0-9A-Fa-f]{6}\b|#[0-9A-Fa-f]{3}\b|rgb\(|--red-deep|--ok-strong/);
    const fills = new Set([...html.matchAll(/fill="([^"]*)"/g)].map((m) => m[1]));
    for (const fill of fills) assert.match(fill, /^(none|var\(--(ink|line|recall|dot-hold|dot-passed)\))$/, fill);
  }
});

function click(root, marks, { meta = false } = {}) {
  const event = { button: 0, metaKey: meta, ctrlKey: false, shiftKey: false, prevented: false, target: { closest: (selector) => marks[selector] || null }, preventDefault() { this.prevented = true; } };
  root.onclick(event);
  return event;
}

const button = (dataset) => ({ dataset, innerHTML: "label", offsetWidth: 180, style: {} });

test("Copy puts the tested fix on the clipboard and says so; Compare, Full receipt and Close call the pane's actions", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const written = [];
  const had = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
  Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: async (s) => void written.push(s) } });
  t.after(() => (had ? Object.defineProperty(globalThis.navigator, "clipboard", had) : delete globalThis.navigator.clipboard));
  const calls = [];
  const base = ctxOf("HOOK-58");
  const ctx = { ...base, id: "meko_t2_1", detail: details.get("meko_t2_1"), toast: (m) => calls.push(["toast", m]), openCompare: (ref) => calls.push(["openCompare", ref]), openCard: (id) => calls.push(["openCard", id]), closeCard: () => calls.push(["closeCard"]) };
  const root = {};
  bindDrawer(root, ctx);
  bindDrawer(root, ctx);

  const fix = button({ copy: "fix" });
  assert.equal(click(root, { "[data-copy]": fix }).prevented, true);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(written, [readFileSync(new URL("../examples/mail-77-outbox.sql", import.meta.url), "utf8")]);
  assert.deepEqual(calls, [["toast", "Guarded transaction copied."]]);
  assert.equal(fix.dataset.done, "1");
  assert.match(fix.innerHTML, /<span>Copied<\/span>/);
  t.mock.timers.tick(2000);
  assert.deepEqual([fix.dataset.done, fix.innerHTML], [undefined, "label"]);

  click(root, { "[data-copy]": button({ copy: "raw" }) });
  click(root, { "[data-copy]": button({ copy: "self" }) });
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(written.slice(1), [`${base.fix.detail.candidate_sql.trim()}\n`, `${details.get("meko_t2_1").candidate_sql.trim()}\n`]);

  calls.length = 0;
  const link = { dataset: { hold: "meko_t2_1" } };
  assert.equal(click(root, { "[data-hold]": link }, { meta: true }).prevented, false, "a modified click keeps the link's own behaviour");
  assert.equal(click(root, { "[data-hold]": link }).prevented, true);
  click(root, { "[data-card]": { dataset: { card: "d3_postorig_claude" } } });
  click(root, { "[data-close]": {} });
  assert.deepEqual(calls, [["openCompare", "meko_t2_1"], ["openCard", "d3_postorig_claude"], ["closeCard"]]);
  assert.equal(bindCompare, bindDrawer);

  Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("denied"); } } });
  const refused = button({ copy: "fix" });
  click(root, { "[data-copy]": refused });
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(calls.at(-1), ["toast", "Copy failed: denied"]);
  assert.equal(refused.dataset.done, undefined);
});
