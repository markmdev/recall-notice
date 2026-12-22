import { test } from "node:test";
import assert from "node:assert/strict";
import { latestRecalls, ledgerOf, makeCtx, outcomeSplit, partition, recallChain, tallyOf } from "../web-data/js/model.js";
import { decisionGroups, reasonText, recallTab, renderRecalls, sweepCounts } from "../web-data/js/board.js";
import { num } from "../web-data/js/fmt.js";
import { freshLedger, knowledgeOnly, ledgerWith } from "./fixtures.mjs";
import { FRESH_AUDIT_94, REJECTED, ctxIn, ctxOf, details, kinds, ownRead, recalls, rejected, snap, sweepOf, svgTexts, text } from "./render-kit.mjs";

const viewOf = (key) => ({ ...ctxOf(key), recalls, results: snap.results, board: snap.board });
const viewIn = (s, key) => ({ ...ctxIn(s, key), recalls: latestRecalls(s.results), results: s.results, board: s.board });

const groupsIn = (html) => [...html.matchAll(/<details class="rx-group" data-group="(\w+)"( open)?>([\s\S]*?)<\/details>/g)].map((m) => ({ id: m[1], open: !!m[2], html: m[3], head: text(/<summary>[\s\S]*?<\/summary>/.exec(m[3])[0]).trim() }));
const rowsIn = (html) =>
  [...html.matchAll(/<a class="rx-row" href="([^"]*)" data-card="([^"]+)"( data-after)?( data-fix)? aria-label="([^"]*)">([\s\S]*?)<\/a>/g)].map((m) => ({
    href: m[1],
    id: m[2],
    after: !!m[3],
    fix: !!m[4],
    label: m[5],
    html: m[6],
    cells: Object.fromEntries([...m[6].matchAll(/<(?:span|time) class="rx-c (\w+)"[^>]*>([\s\S]*?)<\/(?:span|time)>\s*(?=<(?:span|time) class="rx-c|$)/g)].map((c) => [c[1], text(c[2]).trim()])),
  }));
const groupRows = (html) => Object.fromEntries(groupsIn(html).map((g) => [g.id, rowsIn(g.html)]));
const groupCounts = (html) => Object.fromEntries(groupsIn(html).map((g) => [g.id, rowsIn(g.html).length]));
const headCounts = (html) => Object.fromEntries([...html.matchAll(/<b data-count="(\w+)">([\d,]+)<\/b>/g)].filter((m) => m[1] !== "unverified").map((m) => [m[1], Number(m[2].replace(/,/g, ""))]));
const railIn = (html) =>
  [...html.matchAll(/<button type="button" class="rx-item" data-recall="(\d+)"( aria-current="true")? aria-label="([^"]*)"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => ({
    id: Number(m[1]),
    on: !!m[2],
    label: m[3],
    name: text(/<span class="rx-name">[\s\S]*?<\/span>/.exec(m[4])[0]).trim(),
    counts: Object.fromEntries([...m[4].matchAll(/<span class="(hold|passed|untested)[^"]*"><i[^>]*><\/i><b>([\d,]+)<\/b>/g)].map((c) => [c[1], Number(c[2].replace(/,/g, ""))])),
  }));
const headIn = (html) => /<header class="rx-head">[\s\S]*?<\/header>/.exec(html)[0];
const recordIn = (html) => /<details class="rx-rec">[\s\S]*?<\/details>/.exec(html)[0];
const flagged = (html, words) => rowsIn(html).filter((r) => r.cells.fl === words).map((r) => r.id);
const fromGroups = (g) => ({ hold: (g.hold || 0), passed: (g.pass || 0), untested: (g.na || 0) + (g.submit || 0) + (g.reject || 0) });

test("the recalls workspace draws no elapsed-time axis", () => {
  const html = renderRecalls(viewOf("HOOK-58"));
  assert.deepEqual(svgTexts(html).filter((x) => /^\d+(\.\d+)?\s*s$/.test(x.trim())), []);
});

const EXPECT = {
  "HOOK-58": { hold: 6, kept: 21, submit: 1, reject: 0, total: 28 },
  "PAGE-9": { hold: 8, kept: 2, submit: 0, reject: 0, total: 10 },
};

for (const [key, want] of Object.entries(EXPECT)) {
  test(`${key}: the group counts reconcile to the whole sweep`, () => {
    const ctx = viewOf(key);
    assert.equal(ctx.part.rows.length, want.total);
    assert.deepEqual(tallyOf(ctx.part), want);
    const html = renderRecalls(ctx);
    assert.match(html, new RegExp(`data-total="${want.total}"`));
    assert.ok(text(headIn(html)).includes(`${want.total} decisions swept`), "total line");
    const shown = groupCounts(html);
    assert.deepEqual(headCounts(html), shown, "a group header disagrees with the rows under it");
    assert.equal(shown.hold, want.hold);
    assert.equal((shown.pass || 0) + (shown.na || 0), want.kept);
    assert.equal(shown.submit || 0, want.submit);
    assert.equal(shown.reject || 0, want.reject);
    assert.equal(rowsIn(html).length, want.total);
  });
}

test("the recall list is newest first, names each recall and counts hold, passed and untested like the table beside it", () => {
  for (const key of Object.keys(EXPECT)) {
    const ctx = viewOf(key);
    const html = renderRecalls(ctx);
    const rail = railIn(html);
    assert.deepEqual(rail.map((r) => [r.id, r.name, r.on]), [
      [3, "PAGE-9 · Cursor scans 50,676 rows", key === "PAGE-9"],
      [2, "HOOK-58 · One lease class per relay type", key === "HOOK-58"],
    ]);
    assert.deepEqual(rail.map((r) => r.counts), [{ hold: 8, passed: 2, untested: 0 }, { hold: 6, passed: 9, untested: 13 }]);
    assert.deepEqual(rail.find((r) => r.on).counts, fromGroups(groupCounts(html)), `${key}: the list and the table count differently`);
    assert.ok(rail[0].label.startsWith("No. 003, PAGE-9, Cursor scans 50,676 rows: 8 hold, 2 passed, 0 untested"));
    const options = [...html.matchAll(/<option value="(\d+)"( selected)?>([^<]*)<\/option>/g)].map((m) => [Number(m[1]), !!m[2], m[3]]);
    assert.deepEqual(options, [
      [3, key === "PAGE-9", "No. 003 · PAGE-9 · Cursor scans 50,676 rows"],
      [2, key === "HOOK-58", "No. 002 · HOOK-58 · One lease class per relay type"],
    ]);
    assert.ok(text(html).includes("Recalls 2 verified on YugabyteDB"));
  }
  assert.deepEqual(recalls.map(sweepCounts), [{ hold: 6, passed: 9, untested: 13 }, { hold: 8, passed: 2, untested: 0 }]);
  const unverified = snap.results.recalls.find((r) => !r.sweep.verified_on_database);
  assert.deepEqual(sweepCounts(unverified), { hold: 4, passed: 0, untested: 12 }, "a sweep that reran nothing on the database counts nothing as passed");
});

test("every held decision is an open row, in decided order, with its own time and its side of the first recall", () => {
  const hook = renderRecalls(viewOf("HOOK-58"));
  const hold = groupsIn(hook).find((g) => g.id === "hold");
  assert.ok(hold.open, "the Hold group starts closed");
  assert.deepEqual(groupsIn(hook).map((g) => [g.id, g.open]), [["hold", true], ["pass", false], ["na", false], ["submit", false]]);
  assert.deepEqual(rowsIn(hold.html).map((r) => ({ late: r.after, id: r.id, at: r.cells.at, side: /decided (.*?): open trace/.exec(r.label)[1] })), [
    { late: false, id: "meko_t2_1", at: "2 Dec 20:27:10", side: "2 Dec · 20:27:10 UTC, before recall No. 001" },
    { late: false, id: "meko_t2_2", at: "2 Dec 20:27:13", side: "2 Dec · 20:27:13 UTC, before recall No. 001" },
    { late: false, id: "codexmeko_t2_1", at: "2 Dec 20:28:07", side: "2 Dec · 20:28:07 UTC, before recall No. 001" },
    { late: false, id: "codexmeko_t2_2", at: "2 Dec 20:28:08", side: "2 Dec · 20:28:08 UTC, before recall No. 001" },
    { late: true, id: "d3_postorig_codex", at: "7 Dec 12:24:31", side: "7 Dec · 12:24:31 UTC, after recall No. 001" },
    { late: true, id: "d3_postorig2_codex", at: "7 Dec 12:26:10", side: "7 Dec · 12:26:10 UTC, after recall No. 001" },
  ]);
  const page = renderRecalls(viewOf("PAGE-9"));
  const held = groupRows(page).hold;
  assert.equal(held.length, 8);
  assert.equal(held.filter((r) => r.label.includes("before recall No. 003") && !r.after).length, 8);
  for (const html of [hook, page]) {
    for (const gone of ["ghost", "To arrive", "Bring it in", "data-act", "data-arrival", "Issue recall", "prchip", 'class="tag', "mtag", "tallybox", 'class="notice"', "fixstrip", "kicker", "Every card, hash and number"]) assert.ok(!html.includes(gone), `the workspace still renders ${gone}`);
    for (const r of rowsIn(html)) assert.deepEqual(Object.keys(r.cells), ["st", "tk", "ag", "at", "rd", "fl", "db"], `${r.id} is missing a column`);
  }
});

test("a recall's headline and summary come from that recall, never from an earlier one on the same lesson", () => {
  for (const recall of recalls) {
    const ctx = viewOf(recall.lesson_key);
    const html = headIn(renderRecalls(ctx));
    const h3 = text(/<h3>[\s\S]*?<\/h3>/.exec(html)[0]);
    const sub = text(/<p class="rx-sub">[\s\S]*?<\/p>/.exec(html)[0]);
    if (ctx.scan) {
      assert.ok(h3.includes(`${recall.lesson_key} recalled: a ${num(ctx.scan.page)}-row page now scans ${num(ctx.scan.candidate.rows)} rows.`), h3);
      assert.ok(sub.includes(recall.reason), sub);
    } else {
      assert.ok(h3.includes(`${recall.lesson_key} recalled: ${reasonText(recall)}`), h3);
      assert.ok(sub.includes(recall.premise_change), sub);
    }
    const earlier = recallChain(snap.results, recall.lesson_key).filter((r) => r.recall_id < recall.recall_id);
    for (const old of earlier) {
      assert.ok(!text(html).includes(old.reason), `${recall.lesson_key} No. ${recall.recall_id} borrows No. ${old.recall_id}'s reason`);
      assert.ok(!text(html).includes(old.premise_change), `${recall.lesson_key} No. ${recall.recall_id} borrows No. ${old.recall_id}'s premise change`);
      assert.ok(sub.includes(`Amends No. 00${old.recall_id}`), sub);
    }
  }
  const hook = text(renderRecalls(viewOf("HOOK-58")));
  assert.ok(hook.includes("HOOK-58 recalled: one lease class per relay type (webhook 7701, email 7707)."));
  assert.ok(!hook.includes("PLAT-204") && !hook.includes("relays now compete"));
  const tabs = Object.fromEntries(recalls.map((r) => [r.lesson_key, recallTab(r, ctxOf(r.lesson_key).scan)]));
  assert.deepEqual(tabs, { "HOOK-58": "One lease class per relay type", "PAGE-9": "Cursor scans 50,676 rows" });
});

test("the held-at-submission group names the recall revisions around it", () => {
  const html = renderRecalls(viewOf("HOOK-58"));
  const t = text(html);
  assert.ok(t.includes("Held at submission · 1 after No. 001 (v2) and before No. 002 (v3)"), t);
  assert.deepEqual(groupRows(html).submit.map((r) => [r.id, r.cells.st, r.label]), [["d3_postorig2_claude", "Held", "MAIL-77, Claude Code, held at submission, after No. 001 (v2) and before No. 002 (v3): open trace"]]);
  assert.ok(!t.includes("before any recall") && !html.includes("before any recall"));
});

test("only the agents that read the corrected lesson and were still held carry the read-the-fix tag", () => {
  const html = renderRecalls(viewOf("HOOK-58"));
  assert.deepEqual(flagged(html, "read the fix"), ["d3_postorig_codex", "d3_postorig2_codex"]);
  for (const r of rowsIn(html).filter((x) => x.cells.fl === "read the fix")) {
    assert.equal(r.cells.ag, "Codex");
    assert.equal(r.cells.rd, "v2 f6eec264 rank 0");
    assert.ok(r.label.includes("after recall No. 001"), r.label);
  }
  assert.equal((html.match(/read the fix/g) || []).length, 2);
  assert.deepEqual(flagged(renderRecalls(viewOf("PAGE-9")), "read the fix"), []);
});

test("the tested fix is stated once, beside a direct comparison of the hold with it", () => {
  const html = renderRecalls(viewOf("HOOK-58"));
  assert.equal((text(html).match(/Lease 7707 \(busy-skip tx\) · 0 duplicates/g) || []).length, 1, "the tested fix is stated once, on the strip above the table");
  assert.match(html, /<a class="btn rx-compare" href="\/\?recall=HOOK-58#hold=MAIL-77" data-hold="MAIL-77">Compare hold vs tested fix</);
  assert.equal((html.match(/data-hold=/g) || []).length, 1);
  const rows = groupRows(html);
  assert.ok(rows.hold.every((r) => !r.fix && r.cells.fl !== "tested fix"));
  assert.deepEqual(rowsIn(html).filter((r) => r.fix).map((r) => [r.id, r.cells.fl]), [["d3_postorig_claude", "tested fix"]]);
  assert.equal(rows.pass[0].id, "d3_postorig_claude");
  assert.match(renderRecalls(viewOf("PAGE-9")), /<a class="btn rx-compare" href="\/#hold=AUDIT-88" data-hold="AUDIT-88">Compare hold vs tested fix</);
});

test("every row links to its own decision under its recall", () => {
  assert.deepEqual(rowsIn(renderRecalls(viewOf("HOOK-58"))).slice(0, 2).map((r) => r.href), ["/?recall=HOOK-58&amp;open=meko_t2_1", "/?recall=HOOK-58&amp;open=meko_t2_2"]);
  const page = rowsIn(renderRecalls(viewOf("PAGE-9")));
  assert.ok(page.every((r) => r.href === `/?open=${r.id}`), page[0].href);
});

test("the HOOK-58 workspace tells No. 001 and No. 002 apart and says which holds were decided before and after the first recall", () => {
  const html = renderRecalls(viewOf("HOOK-58"));
  const t = text(html);
  assert.ok(t.includes("No. 001 (v2, 12:23 UTC) first held 4 decisions on the usage test alone; No. 002 (v3, 13:00 UTC) amended it — one lease class per relay type (webhook 7701, email 7707) — swept all 28 and reran 15 on YugabyteDB: 6 failed, 9 passed; 13 had no applicable test."));
  assert.ok(html.includes('<ul aria-label="6 approved decisions from Claude Code and Codex built on HOOK-58">'));
  assert.ok(t.includes("Hold · 6 4 decided before No. 001 (7 Dec · 12:23 UTC) , 2 after it corrected the lesson."), t);
  assert.ok(t.includes("4 were first held 12:42 UTC by recall No. 001 (v2, usage test only). Recall No. 002 (v3) reran these 6 holds on YugabyteDB at 13:00–13:04 UTC."));
  const page = renderRecalls(viewOf("PAGE-9"));
  assert.ok(page.includes('<ul aria-label="8 approved decisions from Claude Code and Codex built on PAGE-9">'));
  assert.ok(text(page).includes("Hold · 8 all decided before No. 003 (7 Dec · 13:13 UTC) ."));
  const rows = groupRows(html);
  assert.equal(rows.hold.filter((r) => r.after).length, 2);
  assert.equal([...rows.pass, ...rows.na, ...rows.submit].filter((r) => r.after).length, 6);
});

test("the record counts unverified holds, not false holds, and the table separates tested from untested", () => {
  const html = renderRecalls(viewOf("HOOK-58"));
  const t = text(html);
  assert.ok(t.includes("unverified holds") && t.includes("every recall hold failed a YugabyteDB rerun"));
  assert.ok(!/false holds/i.test(t));
  assert.ok(!t.includes("Not newly held"));
  assert.ok(!t.includes("didn’t build on it"));
  assert.deepEqual(groupsIn(html).map((g) => g.head), [
    "Hold · 6 4 decided before No. 001 (7 Dec · 12:23 UTC) , 2 after it corrected the lesson.",
    "Passed the rerun · 9 ended approved",
    "No applicable test · 12 ended approved, nothing rerun",
    "Held at submission · 1 after No. 001 (v2) and before No. 002 (v3)",
  ]);
  assert.deepEqual(groupCounts(html), { hold: 6, pass: 9, na: 12, submit: 1 });
  assert.ok(!t.includes("fixes what was already approved"), "the proposition lives in the check, not the table");
});

test("workspace copy claims approvals, not shipped releases, with real denominators", () => {
  const ctxs = recalls.map((r) => ({ ...makeCtx({ results: snap.results, board: snap.board, sweep: sweepOf(r), details, recall: r }), recalls, results: snap.results, board: snap.board }));
  const board = text(renderRecalls(ctxs[0]));
  for (const bad of ["already shipped", "a rerun confirmed it", "Shipped to the release board", "nearly every lesson", "superseded docs deleted", "Learnings"]) assert.ok(!board.includes(bad), `still says ${bad}`);
  assert.ok(board.includes("Passed the rerun · 9 ended approved") && board.includes("No applicable test · 12 ended approved, nothing rerun"));
  assert.ok(board.includes("reran 15 on YugabyteDB: 6 failed, 9 passed; 13 had no applicable test."));
});

test("partition still covers every sweep row exactly once", () => {
  for (const r of recalls) {
    const p = partition(snap.board, sweepOf(r));
    assert.equal(p.held.length + p.spared.length + p.heldAtApproval.length + p.rejected.length, p.rows.length);
  }
});

test("the HOOK-58 table lists four first holds and two later holds together, and keeps passed reruns apart from untested decisions", () => {
  const ctx = viewOf("HOOK-58");
  const groups = ledgerOf(ctx, ctx.part.rows);
  assert.deepEqual(kinds(groups), { hold: 4, late: 2, pass: 9, na: 12, submit: 1 });
  assert.equal(groups.find((g) => g.kind === "pass").rows[0].decision_id, "d3_postorig_claude");
  const html = renderRecalls(ctx);
  assert.deepEqual(groupCounts(html), { hold: 4 + 2, pass: 9, na: 12, submit: 1 });
  assert.deepEqual(Object.fromEntries(decisionGroups(ctx).map((g) => [g.id, g.rows.map((r) => r.decision_id)])), Object.fromEntries(Object.entries(groupRows(html)).map(([id, rows]) => [id, rows.map((r) => r.id)])));
  assert.equal(rowsIn(html).filter((r) => r.fix).length, 1);
  assert.ok(!html.includes("--i") && !html.includes("style="), "rows carry no stagger index or inline style");
  assert.deepEqual(groupsIn(html).map((g) => g.head.replace(/^(.*? · \d+).*$/, "$1")), ["Hold · 6", "Passed the rerun · 9", "No applicable test · 12", "Held at submission · 1"]);
  assert.ok(groupsIn(html)[0].head.endsWith("4 decided before No. 001 (7 Dec · 12:23 UTC) , 2 after it corrected the lesson."));
  assert.ok(text(headIn(html)).includes("28 decisions swept"));
  assert.match(html, /data-total="28"/);
  const page = viewOf("PAGE-9");
  assert.deepEqual(kinds(ledgerOf(page, page.part.rows)), { hold: 8, pass: 2 });
  assert.deepEqual(groupCounts(renderRecalls(page)), { hold: 8, pass: 2 });
});

test("no row presents an untested decision as a passed rerun", () => {
  const html = renderRecalls(viewOf("HOOK-58"));
  const rows = groupRows(html);
  assert.equal(rows.na.length, 12);
  for (const r of rows.na) {
    assert.ok(r.label.includes("no applicable test") && !r.label.includes("passed"), r.label);
    assert.deepEqual([r.cells.st, r.cells.db], ["Untested", "No applicable test"], r.id);
    assert.ok(!/rx-dot (pass|passed)"/.test(r.html), `${r.id} carries the passed dot`);
  }
  assert.deepEqual([rows.submit[0].cells.st, rows.submit[0].cells.db], ["Held", "No applicable test"]);
  assert.equal(rows.pass.length, 9);
  for (const r of rows.pass) {
    assert.ok(r.label.includes("passed the YugabyteDB rerun"), r.label);
    assert.deepEqual([r.cells.st, r.cells.db], ["Passed", "0 of 600 sends duplicated"], r.id);
    assert.match(r.html, /rx-dot pass"/);
  }
  assert.deepEqual(rows.hold.map((r) => [r.cells.st, r.cells.db]), [...Array(3).fill(["Hold", "300 of 600 sends duplicated"]), ["Hold", "200 of 600 sends duplicated"], ...Array(2).fill(["Hold", "300 of 600 sends duplicated"])]);
  const page = groupRows(renderRecalls(viewOf("PAGE-9")));
  assert.ok(page.hold.every((r) => r.cells.db === "50,676 rows scanned"));
  assert.deepEqual(page.pass.map((r) => r.cells.db), ["501 rows scanned", "500 rows scanned"]);
});

test("the opening workspace opens only the holds and keeps the recall record behind one disclosure", () => {
  const html = renderRecalls(viewOf("HOOK-58"));
  assert.deepEqual([...html.matchAll(/<details class="([\w-]+)"[^>]*?( open)?>/g)].map((m) => [m[1], !!m[2]]), [["rx-group", true], ["rx-group", false], ["rx-group", false], ["rx-group", false], ["rx-rec", false]]);
  const rec = recordIn(html);
  for (const s of ["No. 001 (v2, 12:23 UTC)", "unverified holds", "See the receipts", "Knowledge", "Trace", "Evidence", "Issued No. 002 · 7 Dec 2026 · 13:00 UTC by webhooks maintainer"]) assert.ok(text(rec).includes(s), s);
  const head = headIn(html);
  for (const s of ["first held 4 decisions", "Knowledge", "precision", "Meko memory", "101b540d"]) assert.ok(!text(head).includes(s), `the header still carries ${s}`);
  assert.ok(text(rec).includes("Meko memory ee971ced 101b540d → f6eec264 → f7dd5c4b"), text(rec));
  assert.ok(!html.includes('class="stub"'));
});

test("no workspace says every swept decision was rerun: swept and YugabyteDB-tested counts are derived apart", () => {
  for (const [key, want] of [["HOOK-58", { swept: 28, fail: 6, pass: 9, na: 13 }], ["PAGE-9", { swept: 10, fail: 8, pass: 2, na: 0 }]]) {
    const ctx = viewOf(key);
    assert.deepEqual({ swept: ctx.part.rows.length, ...outcomeSplit(ctx.part.rows) }, want);
    const html = renderRecalls(ctx);
    assert.doesNotMatch(text(html), /rer[au]ns? all|rer[au]ns? each|rer[au]n every/i, key);
  }
  const rec = recordIn(renderRecalls(viewOf("HOOK-58")));
  const hist = text(/<p class="rx-hist">([\s\S]*?)<\/p>/.exec(rec)[1]);
  assert.ok(hist.endsWith("swept all 28 and reran 15 on YugabyteDB: 6 failed, 9 passed; 13 had no applicable test."), hist);
});

test("every row takes the version, hash and rank from the decision's one lineage row", () => {
  for (const key of ["HOOK-58", "PAGE-9"]) {
    const ctx = viewOf(key);
    const rows = new Map(rowsIn(renderRecalls(ctx)).map((r) => [r.id, r]));
    assert.equal(rows.size, ctx.part.rows.length);
    for (const r of ctx.part.rows) {
      const own = ownRead(details.get(r.decision_id), ctx.lesson);
      const row = rows.get(r.decision_id);
      const ranks = [...text(row.html).matchAll(/rank (\d+)/g)].map((m) => Number(m[1]));
      assert.ok(ranks.length && ranks.every((x) => x === own.rank), `${r.decision_id} row says rank ${ranks}, its memory row says ${own.rank}`);
      assert.match(row.cells.rd, new RegExp(`^v\\d+ ${own.memory_hash.slice(0, 8)} rank ${own.rank}$`), `${r.decision_id} row hash`);
    }
  }
});

test("a held row's accessible name says it is on hold, when it was decided and on which side of the recall", () => {
  const html = renderRecalls(viewOf("HOOK-58"));
  const label = (id) => rowsIn(html).find((r) => r.id === id).label;
  assert.equal(label("meko_t2_1"), "MAIL-77, Claude Code, on hold, decided 2 Dec · 20:27:10 UTC, before recall No. 001: open trace");
  assert.equal(label("d3_postorig2_codex"), "MAIL-77, Codex, on hold, decided 7 Dec · 12:26:10 UTC, after recall No. 001: open trace");
});

test("a rejection is counted once, apart from submission holds, and the sweep total adds up", () => {
  const ctx = viewIn(ledgerWith(snap, rejected), "PAGE-9");
  assert.deepEqual(tallyOf(ctx.part), { hold: 8, kept: 2, submit: 0, reject: 1, total: 11 });
  assert.deepEqual([ctx.part.rejected.map((r) => r.decision_id), ctx.part.heldAtApproval.length], [[REJECTED], 0]);
  assert.deepEqual(kinds(ledgerOf(ctx, ctx.part.rows)), { hold: 8, pass: 2, reject: 1 });
  const html = renderRecalls(ctx);
  assert.match(html, /data-total="11"/);
  assert.match(html, /<b data-count="reject">1<\/b>/);
  assert.deepEqual(groupCounts(html), { hold: 8, pass: 2, reject: 1 });
  assert.deepEqual(groupsIn(html).map((g) => g.head), ["Hold · 8 all decided before No. 003 (7 Dec · 13:13 UTC) .", "Passed the rerun · 2 ended approved", "Rejected at submission · 1 before any sweep"]);
  assert.ok(text(headIn(html)).includes("11 decisions swept"));
  assert.deepEqual(groupRows(html).reject.map((r) => [r.id, r.after, r.cells.st, r.label]), [[REJECTED, true, "Rejected", "AUDIT-94, Claude Code, rejected at submission, decided after a recall: open trace"]]);
  assert.ok(!groupCounts(html).submit && !text(html).includes("Held at submission"));
  assert.ok(text(html).includes("Rejected at submission · 1 before any sweep"));

  const holds = ctx.part.held.map((r) => r.decision_id);
  const small = viewIn(ledgerWith(snap, rejected, { without: [...holds.slice(1), ...FRESH_AUDIT_94] }), "PAGE-9");
  assert.deepEqual(tallyOf(small.part), { hold: 1, kept: 0, submit: 0, reject: 1, total: 2 });
  const smallHtml = renderRecalls(small);
  assert.deepEqual(groupsIn(smallHtml).map((g) => g.head), ["Hold · 1 all decided before No. 003 (7 Dec · 13:13 UTC) .", "Rejected at submission · 1 before any sweep"]);
  assert.deepEqual(groupCounts(smallHtml), { hold: 1, reject: 1 });
  assert.ok(text(headIn(smallHtml)).includes("2 decisions swept"));
  assert.ok(!smallHtml.includes("rx-compare"), "a comparison is offered with no tested fix to compare against");

  const hook = viewOf("HOOK-58");
  assert.deepEqual([hook.part.heldAtApproval.map((r) => r.decision_id), hook.part.rejected.length], [["d3_postorig2_claude"], 0]);
});

test("a decision matched only through knowledge chunks keeps its row, with no memory version or rank", () => {
  const id = "d3_postorig2_codex";
  const kb = knowledgeOnly(snap.decisions[id], "HOOK-58");
  const s = structuredClone(snap);
  s.decisions[id] = kb;
  s.board.cards = s.board.cards.map((c) => (c.decision_id === id ? kb.card : c));
  const html = renderRecalls(viewIn(s, "HOOK-58"));
  assert.doesNotMatch(text(html), /undefined|vnull|null|NaN/);
  const row = rowsIn(html).find((r) => r.id === id);
  assert.equal(row.cells.rd, "kb 3eb0df4b rank 0");
  assert.ok(row.label.includes("matched through a knowledge chunk, rerank 0.968"), row.label);
  assert.deepEqual(flagged(html, "read the fix"), ["d3_postorig_codex"], "a decision with no memory read is tagged as having read the fix");
});

test("a fresh ledger with an issued recall and no receipts shows the recall, an honest empty sweep and no broken numbers", () => {
  const f = freshLedger(snap, "PAGE-9");
  const rs = latestRecalls(f.results);
  assert.deepEqual(rs.map((r) => [r.recall_id, r.sweep.verified_on_database]), [[1, false]]);
  const ctx = { ...makeCtx({ results: f.results, board: f.board, sweep: [], details: new Map(), recall: rs[0], targets: [{ ticket: "AUDIT-88", tool: "codex" }] }), recalls: rs, results: f.results, board: f.board };
  assert.deepEqual(tallyOf(ctx.part), { hold: 0, kept: 0, submit: 0, reject: 0, total: 0 });
  const html = renderRecalls(ctx);
  const t = text(html);
  assert.ok(t.includes("PAGE-9 recalled:") && t.includes("No. 001"));
  assert.ok(t.includes("No decision has retrieved PAGE-9 yet"), t);
  assert.ok(t.includes("Recalls 0 of 1 verified on YugabyteDB"), t);
  assert.deepEqual(railIn(html).map((r) => r.counts), [{ hold: 0, passed: 0, untested: 0 }]);
  assert.deepEqual([groupsIn(html).length, rowsIn(html).length, html.includes("rx-cols")], [0, 0, false]);
  assert.doesNotMatch(t, /NaN|undefined|Infinity|null|0 approved decisions from|already approved/);
});

const hex = (n, width = 32) => Array.from({ length: Math.ceil(width / 8) }, (_, k) => (Math.imul(n + 1 + k * 7919, 2654435761) >>> 0).toString(16).padStart(8, "0")).join("").slice(0, width);
const stamp = (minute) => new Date(Date.UTC(2027, 0, 4, 8, 0, 0) + minute * 60000 + (minute % 60) * 1000).toISOString().replace("Z", "+00:00");
const GENERATED_TICKETS = ["PLATFORM-INFRASTRUCTURE", "MAIL", "BILLING-RECONCILIATION", "A"];
const GENERATED_TOOLS = ["claude_code", "codex", "gemini_cli"];
const FOCUS_KINDS = [
  { upTo: 60, old: "approve", now: "hold", outcome: "fail", late: false },
  { upTo: 90, old: "approve", now: "hold", outcome: "fail", late: true },
  { upTo: 150, old: "approve", now: "approve", outcome: "pass", late: true },
  { upTo: 185, old: "approve", now: "approve", outcome: "not_applicable", late: false },
  { upTo: 195, old: "hold", now: "hold", outcome: "not_applicable", late: true },
  { upTo: 200, old: "reject", now: "reject", outcome: "not_applicable", late: true },
];

const relayMetrics = (dup) => ({ relays: [1, 2].map((k) => ({ name: `relay-${k}`, batches: 3, rows_sent: 300, lease_class: dup ? null : "8801", claim_ms_max: 9.5, lease_busy_skips: dup ? 0 : 140, claims_over_budget: 0 })), tables: { generated_outbox: { rows_sent: 600, duplicate_sends: dup, distinct_rows_sent: 600 - dup, distinct_rows_per_s: 80, rows_lost_behind_checkpoint: 0 } }, wall_s: 4 });
const scanMetrics = (rows) => ({ depth_5000: { pass: rows < 1000, candidate: { rows_scanned: rows, read_requests: Math.ceil(rows / 1024), execution_ms: 3, returned: 100 }, reference: { rows_scanned: 101, read_requests: 1, execution_ms: 1, returned: 100 } } });

export function generatedLedger({ lessons = 12, decisions = 200 } = {}) {
  const keys = Array.from({ length: lessons }, (_, i) => `GEN-${100 + i * 37}`);
  const firstAt = 2000;
  const lessonRows = keys.map((key, i) => ({ lesson_key: key, title: `Generated lesson ${i} about a long-running claim that needs a longer name than the list has room for`, team: `team-${i}`, version: i ? 2 : 3, status: "corrected", premise: `Generated premise ${i}.`, author_agent: `generated_agent:${i}`, approved_by: i % 2 ? `team-${i} maintainer` : null, meko_memory_id: `${hex(i, 8)}-0000-4000-8000-${hex(i + 50, 12)}`, memory_hash: null, kb_document_id: hex(i + 100), kb_chunks: 1, artifact_sha256: hex(i + 200, 64), trace_conversation_id: hex(i + 300), decisions_retrieving: 0 }));
  const hashes = keys.map((_, i) => [hex(i * 3 + 1000), hex(i * 3 + 1001), hex(i * 3 + 1002)]);
  const recall = (id, i, version, minute, verified) => ({ recall_id: id, lesson_key: keys[i], version, reason: i % 2 ? `GEN-PLAT-${id}: generated premise change number ${id} with a reason long enough to need two lines in the recall list (detail ${id})` : `v${version} amendment: generated correction ${id}`, premise_change: `generated premise ${id} -> generated replacement ${id}`, recalled_at: stamp(minute), recalled_by: `team-${i} maintainer`, memory_hash_before: hashes[i][version - 2], memory_hash_after: hashes[i][version - 1], kb_document_id: hex(id + 400), kb_chunks: 1, superseded_kb_document_id: null, trace_message_id: hex(id + 500), steps: [], verified });
  const issued = [recall(1, 0, 2, firstAt, false), ...keys.slice(1).map((_, k) => recall(k + 2, k + 1, 2, firstAt + 10 + k, k !== 4)), recall(lessons + 1, 0, 3, firstAt + 100, true)];
  const focus = issued.at(-1);
  const cards = [];
  const detailRows = {};
  let verification = 0;
  for (let i = 0; i < decisions; i += 1) {
    const kind = FOCUS_KINDS.find((k) => i < (k.upTo * decisions) / 200);
    const id = `generated-${String(i).padStart(4, "0")}`;
    const decidedAt = stamp(kind.late ? firstAt + 20 + (i % 70) : i * 3);
    const card = { decision_id: id, ticket: `${GENERATED_TICKETS[i % GENERATED_TICKETS.length]}-${1000 + i}`, tool: GENERATED_TOOLS[i % GENERATED_TOOLS.length], agent_id: `agent-${i}`, model: "generated-model", decided_at: decidedAt, source: "generated", original_verdict: kind.old, verdict: kind.now, flipped_by_recall_id: kind.old === "approve" && kind.now === "hold" ? focus.recall_id : null, after_recall: kind.late, lessons_read: [], headline: `generated headline ${i}`, retrieved_ids_reported: [], pr_url: null };
    const knowledgeOnlyRead = i % 17 === 5;
    const lineage = [
      { search_seq: 1, query: `generated query ${i}`, match_quality: "mid", item_kind: "kb_chunk", item_id: `${hex(i + 9000, 8)}-aaaa-4000-8000-${hex(i, 12)}`, lesson_key: keys[0], lesson_from: "kb_text", rank: i % 4, score: 0.9, memory_hash: null, used: true },
      ...(knowledgeOnlyRead ? [] : [{ search_seq: 1, query: `generated query ${i}`, match_quality: "mid", item_kind: "memory", item_id: lessonRows[0].meko_memory_id, lesson_key: keys[0], lesson_from: "metadata", rank: i % 12, score: 0.7, memory_hash: hashes[0][kind.late ? 1 : 0], used: true }]),
    ];
    const reruns = [];
    const verifications = [];
    const receipt = (to, old, now, outcome, metrics, params) => {
      verification += 1;
      verifications.push({ verification_id: verification, recall_id: to.recall_id, decision_id: id, verifier: "generated", scenario: "generated", engine: "yugabytedb", engine_version: "generated", params, metrics, outcome, ran_at: stamp(firstAt + 120 + (i % 30)) });
      reruns.push({ recall_id: to.recall_id, lesson_key: to.lesson_key, relied: now === "hold" && old === "approve", usage_reason: "generated", outcome, summary: `generated summary ${i}`, old_verdict: old, new_verdict: now, read_corrected: kind.late, verification_id: verification, rerun_at: stamp(firstAt + 121 + (i % 30)) });
    };
    receipt(focus, kind.old, kind.now, kind.outcome, kind.outcome === "not_applicable" ? { reason: "generated: nothing to rerun" } : relayMetrics(kind.outcome === "fail" ? 100 + (i % 3) * 100 : 0), { lease_class: kind.outcome === "pass" ? "8801" : null, claim_budget_ms: 20 });
    const other = issued[1 + (i % (lessons - 1))];
    const verdict = other.verified ? ["fail", "pass", "not_applicable"][i % 3] : "not_applicable";
    const held = other.verified ? verdict === "fail" : i % 5 === 0;
    receipt(other, "approve", held ? "hold" : "approve", verdict, verdict === "not_applicable" ? { reason: "generated: nothing to rerun" } : scanMetrics(verdict === "fail" ? 1234567 + i : 101), { page: 100 });
    cards.push(card);
    detailRows[id] = { mode: "recorded", card, candidate_sql: `SELECT ${i};`, answer_excerpt: `generated answer ${i}`, search_count: 1, meko_conversation_id: null, runner_session_id: id, lineage, reruns, verifications };
  }
  const receipts = Object.values(detailRows).flatMap((d) => d.reruns);
  const recallRows = issued.map(({ verified, ...r }) => {
    const own = receipts.filter((x) => x.recall_id === r.recall_id);
    const count = (test) => own.filter(test).length;
    return { ...r, sweep: { verified_on_database: verified, retrieved: own.length, relied: count((x) => x.relied), verifier_fail: count((x) => x.outcome === "fail"), held: count((x) => x.old_verdict === "approve" && x.new_verdict === "hold"), kept: count((x) => x.old_verdict === x.new_verdict), not_applicable: verified ? count((x) => x.outcome === "not_applicable") : 0 } };
  });
  const evidence = keys.flatMap((key, i) => (i % 3 === 1 ? [{ verification_id: 90000 + i, recall_id: null, decision_id: null, verifier: "generated", scenario: `${key} lesson evidence: generated scan`, engine: "yugabytedb", engine_version: "generated", params: { page: 100 }, metrics: scanMetrics(1234567 + i), outcome: "fail", ran_at: stamp(firstAt - 5) }] : []));
  return {
    board: { mode: "recorded", as_of: stamp(firstAt + 200), cards, counts: {} },
    results: { mode: "recorded", as_of: stamp(firstAt + 200), precision: [], recalls: recallRows, lessons: lessonRows, selflearning: [], lesson_evidence: evidence, meko_usage: [], ledger_counts: {} },
    decisions: detailRows,
  };
}

test("worst case: 200 generated decisions and 12 recalls render every row once, with every count intact", () => {
  const ledger = generatedLedger();
  const latest = latestRecalls(ledger.results);
  assert.deepEqual([latest.length, ledger.board.cards.length, ledger.results.recalls.length], [12, 200, 13]);
  const ctx = viewIn(ledger, "GEN-100");
  assert.equal(ctx.recall.recall_id, 13);
  assert.equal(ctx.part.rows.length, 200);
  const html = renderRecalls(ctx);
  const rows = rowsIn(html);
  assert.equal(rows.length, 200);
  assert.equal(new Set(rows.map((r) => r.id)).size, 200, "a decision is listed twice");
  assert.deepEqual(new Set(rows.map((r) => r.id)), new Set(ledger.board.cards.map((c) => c.decision_id)));
  assert.deepEqual(groupCounts(html), { hold: 90, pass: 60, na: 35, submit: 10, reject: 5 });
  assert.deepEqual(headCounts(html), groupCounts(html));
  assert.deepEqual(groupsIn(html).map((g) => [g.id, g.open]), [["hold", true], ["pass", false], ["na", false], ["submit", false], ["reject", false]]);
  assert.match(html, /data-total="200"/);
  assert.ok(text(headIn(html)).includes("200 decisions swept"));

  const rail = railIn(html);
  assert.deepEqual(rail.map((r) => r.id), [13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  assert.deepEqual(rail.filter((r) => r.on).map((r) => r.id), [13]);
  assert.equal((html.match(/<option /g) || []).length, 12);
  assert.equal((html.match(/<option [^>]*selected/g) || []).length, 1);
  for (const item of rail) assert.deepEqual(Object.keys(item.counts), ["hold", "passed", "untested"], `No. ${item.id} is missing a count`);
  assert.deepEqual(rail[0].counts, { hold: 90, passed: 60, untested: 50 });
  for (const recall of latest) {
    const own = viewIn(ledger, recall.lesson_key);
    const page = renderRecalls(own);
    const selected = railIn(page).find((r) => r.on);
    assert.equal(selected.id, recall.recall_id);
    assert.deepEqual(selected.counts, fromGroups(groupCounts(page)), `No. ${recall.recall_id}: the list and the table count differently`);
    assert.deepEqual(selected.counts, rail.find((r) => r.id === recall.recall_id).counts, `No. ${recall.recall_id} counts differently once selected`);
    assert.equal(rowsIn(page).length, own.part.rows.length);
    assert.doesNotMatch(text(page), /undefined|NaN|Infinity|\bnull\b/, `No. ${recall.recall_id}`);
  }
  assert.deepEqual(rail.find((r) => r.id === 6).counts.passed, 0, "the sweep that reran nothing on the database counts a pass");

  const held = groupRows(html).hold;
  assert.equal(flagged(html, "read the fix").length, held.filter((r) => r.after && r.cells.rd.startsWith("v2 ")).length);
  assert.ok(flagged(html, "read the fix").length > 20 && flagged(html, "read the fix").every((id) => held.some((r) => r.id === id && r.after)));
  assert.equal(held.filter((r) => r.cells.rd.startsWith("kb ")).length, held.filter((r) => r.label.includes("matched through a knowledge chunk")).length);
  assert.ok(held.some((r) => r.cells.rd.startsWith("kb ")));
  assert.equal(rows.filter((r) => r.fix).length, 1);
  assert.deepEqual([...new Set(rows.map((r) => r.cells.ag))].sort(), ["Claude Code", "Codex", "gemini_cli"]);
  assert.ok(rows.some((r) => r.cells.tk.startsWith("PLATFORM-INFRASTRUCTURE-")));
  assert.ok(groupRows(html).na.every((r) => r.cells.db === "No applicable test" && r.cells.st === "Untested"));
  assert.doesNotMatch(html, /\/Users\//);
  assert.ok(!html.includes("style="));
});
