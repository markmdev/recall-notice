import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { latestRecalls, makeCtx, partition, tallyOf } from "../web-data/js/model.js";
import { arrivalTag, renderBoard, tallyBlock } from "../web-data/js/board.js";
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

test("the copy action is labelled as the tested candidate SQL and states the lab's transaction contract", () => {
  const ctx = ctxOf("HOOK-58");
  const t = text(drawerHTML(details.get("meko_t2_1"), ctx));
  assert.ok(t.includes("Copy tested candidate SQL"));
  assert.ok(!t.includes("Copy verified fix") && !t.includes("ran this exact SQL"));
  for (const s of ["BEGIN", "pg_try_advisory_xact_lock(7707, tenant)", "ROLLBACK", "COMMIT", "not that loop"]) assert.ok(t.includes(s), s);
  assert.ok(t.includes("This SQL takes no lease"), "the plain claim's own rerun must not claim a lease step");
});

test("board and results copy claims approvals, not shipped releases, with real denominators", () => {
  const ctxs = recalls.map((r) => makeCtx({ results: snap.results, board: snap.board, sweep: sweepOf(r), details, recall: r }));
  const board = text(renderBoard(ctxs[0]));
  const results = text(renderResults({ results: snap.results, board: snap.board, details, recalls, sweeps: new Map(ctxs.map((c) => [c.recall.recall_id, c.part.rows])) }));
  const all = board + results;
  for (const bad of ["already shipped", "a rerun confirmed it", "Shipped to the release board", "nearly every lesson", "superseded docs deleted", "Learnings"]) assert.ok(!all.includes(bad), `still says ${bad}`);
  assert.ok(board.includes("fixes what was already approved"));
  assert.ok(board.includes("9 passed the YugabyteDB rerun") && board.includes("12 had no applicable database test"));
  for (const s of ["6 fail · 9 pass · 13 not applicable", "14 recall holds", "15 holds", "Self-learning loop", "3 delete calls", "2 recorded as successful", "4 artifact uploads", "7 lessons carry an artifact hash", "HOOK-58 31/38", "FEED-33 14/38", "PAGE-9 10/38", "CNT-5 4/38", "SPLIT-8 2/38", "held when its YugabyteDB rerun fails"]) assert.ok(results.includes(s), `results missing ${s}`);
});

test("partition still covers every sweep row exactly once", () => {
  for (const r of recalls) {
    const p = partition(snap.board, sweepOf(r));
    assert.equal(p.held.length + p.arrivals.length + p.spared.length + p.heldAtApproval.length, p.rows.length);
  }
});
