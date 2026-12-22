import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker/index.js";
import { CLI_COMMAND, PR_WORKFLOW, VERIFY_COMMAND, holdEvidence, renderCheck, renderFailure, renderPrompt, renderVerdict, starterSql, starters } from "../web-data/js/check.js";
import { comparisonOf, guardedClaim } from "../web-data/js/model.js";
import { ctxOf, details, recalls, snap, text } from "./render-kit.mjs";

const snapText = JSON.stringify(snap);
const env = { ASSETS: { fetch: async () => new Response(snapText, { headers: { "content-type": "application/json" } }) } };
const GUARDED = await readFile(new URL("../examples/mail-77-outbox.sql", import.meta.url), "utf8");
const surface = { board: snap.board, results: snap.results, details, recalls };
const PLACEHOLDER = "SELECT pg_try_advisory_xact_lock(<email relay key>, $1);\nSELECT msg_id FROM email_outbox WHERE tenant_id = $1 FOR UPDATE;";

async function verdictOf(sql) {
  const res = await worker.fetch(new Request("https://demo.example/api/check-sql", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sql }),
  }), env);
  assert.equal(res.status, 200);
  return res.json();
}

const attrs = (html, tag) => [...html.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, "g"))].map((m) => Object.fromEntries([...m[1].matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map((a) => [a[1], a[2] ?? true])));
const headOf = (html) => text(/<header class="chk-vhead">[\s\S]*?<\/header>/.exec(html)[0]).trim();
const stateOf = (html) => /<div class="chk-v" data-verdict="([^"]+)"/.exec(html)[1];
const buttons = (html) => [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map((m) => text(m[1]).trim());
const unescape = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const plain = (html) => unescape(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ");

test("the hero asks its question and offers one input with three tabs, each wired to its own panel", () => {
  const html = renderCheck(surface);
  assert.equal(text(/<h1[^>]*>[\s\S]*?<\/h1>/.exec(html)[0]).trim(), "Is this SQL built on advice that was recalled?");
  const tabs = attrs(html, "button").filter((b) => b.role === "tab");
  assert.deepEqual(tabs.map((t) => t["data-tab"]), ["paste", "cli", "pr"]);
  assert.deepEqual(tabs.map((t) => t["aria-selected"]), ["true", "false", "false"]);
  const panels = attrs(html, "div").filter((d) => d.role === "tabpanel");
  assert.deepEqual(panels.map((p) => p.id), tabs.map((t) => t["aria-controls"]));
  assert.deepEqual(panels.map((p) => p["aria-labelledby"]), tabs.map((t) => t.id));
  assert.deepEqual(panels.map((p) => Boolean(p.hidden)), [false, true, true]);
  assert.equal(attrs(html, "textarea").length, 1);
  assert.equal(attrs(html, "button").filter((b) => "data-check" in b).length, 1);
  assert.equal(stateOf(html), "none");
});

test("the CLI tab prints the command and the pull-request tab prints a workflow that runs that same command", () => {
  const html = renderCheck(surface);
  const panel = (id) => new RegExp(`id="chk-panel-${id}"[\\s\\S]*?<pre[^>]*>([\\s\\S]*?)</pre>`).exec(html)[1];
  assert.ok(unescape(panel("cli").replace(/<[^>]+>/g, "")).startsWith(`${CLI_COMMAND}\n`));
  assert.equal(unescape(panel("pr").replace(/<[^>]+>/g, "")), PR_WORKFLOW);
  assert.ok(PR_WORKFLOW.trimEnd().endsWith(`- run: ${CLI_COMMAND}`));
  assert.deepEqual(attrs(html, "button").filter((b) => b["data-check-copy"]).map((b) => b["data-check-copy"]), ["cli", "pr"]);
  assert.match(CLI_COMMAND, /^uv run recall-notice check-sql \S+$/);
  assert.match(VERIFY_COMMAND, /^uv run recall-notice check-sql \S+ --verify$/);
});

test("each starter chip is a recalled lesson and loads the SQL of the first approved change that recall reopened", () => {
  const chips = starters(surface);
  assert.deepEqual(chips, [
    { lesson: "HOOK-58", ticket: "MAIL-77", label: "Outbox claim" },
    { lesson: "PAGE-9", ticket: "AUDIT-88", label: "Audit export" },
  ]);
  const html = renderCheck(surface);
  assert.deepEqual(attrs(html, "button").filter((b) => b["data-starter"]).map((b) => b["data-starter"]), ["HOOK-58", "PAGE-9"]);
  for (const chip of chips) {
    const ctx = ctxOf(chip.lesson);
    const first = ctx.part.held[0];
    assert.equal(first.card.ticket, chip.ticket);
    assert.equal(starterSql(ctx), snap.decisions[first.decision_id].candidate_sql.trimEnd());
  }
});

test("a ledger with no reopened change offers no starter chip", () => {
  const empty = { ...surface, board: { ...snap.board, cards: snap.board.cards.map((c) => ({ ...c, flipped_by_recall_id: null })) } };
  assert.deepEqual(starters(empty), []);
  assert.equal(attrs(renderCheck(empty), "button").filter((b) => b["data-starter"]).length, 0);
});

test("hold: the outbox claim shows its own rerun, the tested fix, the reopened count and both actions", async () => {
  const ctx = ctxOf("HOOK-58");
  const sql = starterSql(ctx);
  const result = await verdictOf(sql);
  assert.equal(result.verdict, "hold");
  const evidence = holdEvidence(ctx, sql);
  const html = renderVerdict(result, { evidence, recalls });
  assert.equal(stateOf(html), "hold");
  const first = headOf(html);
  assert.equal(first, "Hold Built on advice that was recalled on 7 Dec.");
  assert.ok(!first.includes(result.lesson) && !first.includes(result.test));
  const body = text(html);
  assert.ok(body.includes("Row-locking claim with no lease: safe only if one relay drains each tenant."));
  assert.ok(body.includes("300 of 600 sends duplicated on YugabyteDB"));
  assert.ok(body.includes("0 of 600 sends duplicated with lease 7707 taken first"));
  assert.ok(body.includes("6 approved changes were reopened for it"));
  assert.ok(body.includes("This exact SQL was approved in MAIL-77, then reopened."));
  assert.ok(body.includes(VERIFY_COMMAND));
  assert.deepEqual(buttons(html), ["Copy guarded transaction", "Open evidence"]);
  assert.equal(evidence.fixSql, GUARDED);
  assert.deepEqual(evidence.open, { kind: "compare", ref: ctx.part.held[0].decision_id });
  assert.equal(comparisonOf(ctx, evidence.open.ref).exact, true);
  assert.deepEqual([...html.matchAll(/class="chk-bar (\w+)"[^>]*><i style="width:(\d+)%"/g)].map((m) => [m[1], Number(m[2])]), [["failed", 50], ["fixed", 0]]);
});

test("hold: the audit cursor shows the rows it read against the page it returned", async () => {
  const ctx = ctxOf("PAGE-9");
  const sql = starterSql(ctx);
  const result = await verdictOf(sql);
  assert.deepEqual([result.verdict, result.lesson], ["hold", "PAGE-9"]);
  const evidence = holdEvidence(ctx, sql);
  const html = renderVerdict(result, { evidence, recalls });
  const body = text(html);
  assert.ok(!headOf(html).includes("PAGE-9"));
  assert.ok(body.includes("50,676 rows read for a 500-row page on YugabyteDB"));
  assert.ok(body.includes("501 rows read for the same page, in 1 request"));
  assert.ok(body.includes("8 approved changes were reopened for it"));
  assert.ok(body.includes("This exact SQL was approved in AUDIT-88, then reopened."));
  assert.equal(guardedClaim(ctx.fix.detail.candidate_sql), null);
  assert.equal(evidence.fixSql, ctx.fix.detail.candidate_sql);
  assert.deepEqual(buttons(html), ["Copy tested fix", "Open evidence"]);
});

test("hold: SQL nobody recorded borrows the first reopened change as its example and says so", async () => {
  const ctx = ctxOf("HOOK-58");
  const sql = "select id from jobs where tenant_id = $1 for update";
  const result = await verdictOf(sql);
  assert.equal(result.verdict, "hold");
  const evidence = holdEvidence(ctx, sql);
  assert.deepEqual(evidence.example, { ticket: "MAIL-77", exact: false });
  assert.deepEqual(evidence.open, { kind: "compare", ref: "MAIL-77" });
  assert.equal(comparisonOf(ctx, "MAIL-77").exact, false);
  const html = renderVerdict(result, { evidence, recalls });
  const said = plain(html);
  assert.ok(said.includes("Numbers are from MAIL-77, the first approved change reopened for this mistake. Your SQL was not run."));
  assert.deepEqual([...html.matchAll(/<dt>([^<]*)<\/dt>/g)].map((m) => m[1]), ["Why", "MAIL-77 test", "MAIL-77 fix", "Same mistake"]);
  assert.deepEqual(buttons(html), ["Copy MAIL-77 fix", "Open evidence"]);
});

test("a fix is offered as a drop-in only for the table it was tested on", async () => {
  for (const [key, sql, label] of [
    ["HOOK-58", "select msg_id from public.\"email_outbox\" where tenant_id = $1 for update", "Copy guarded transaction"],
    ["HOOK-58", "select msg_id from webhook_outbox where tenant_id = $1 for update", "Copy MAIL-77 fix"],
    ["PAGE-9", "select * from audit_events where (occurred_at, event_id) < ($2, $3)", "Copy tested fix"],
    ["PAGE-9", "select * from invoices where (org_id, issued_at, invoice_id) < ($1, $2, $3)", "Copy AUDIT-94 fix"],
  ]) {
    const result = await verdictOf(sql);
    assert.deepEqual([result.verdict, result.lesson], ["hold", key], sql);
    assert.equal(buttons(renderVerdict(result, { evidence: holdEvidence(ctxOf(key), sql), recalls }))[0], label, sql);
  }
});

test("the rerun command appears only for SQL the lab can rerun; anything else is told what the lab covers", async () => {
  const COVERS = "The YugabyteDB lab can rerun only row-lock claims on email_outbox and webhook_outbox, and reads of audit_events.";
  for (const [sql, offered] of [
    ["select msg_id from email_outbox where tenant_id = $1 limit 100 for update", true],
    ["select * from audit_events where tenant_id = $1", true],
    ["select balance_cents from bank_accounts where account_id = $1 for update", false],
    ["select * from invoices where (org_id, issued_at, invoice_id) < ($1, $2, $3)", false],
  ]) {
    const said = plain(renderVerdict(await verdictOf(sql), { recalls }));
    assert.ok(said.includes("This check read the SQL without running it."), sql);
    assert.equal(said.includes(VERIFY_COMMAND), offered, sql);
    assert.equal(said.includes(COVERS), !offered, sql);
  }
});

test("hold: a recall that has reopened nothing still explains itself, with no numbers and no evidence button", async () => {
  const ctx = ctxOf("HOOK-58");
  const bare = { ...ctx, part: { ...ctx.part, held: [] }, fix: null };
  const result = await verdictOf("select 1 from jobs for update");
  const evidence = holdEvidence(bare, "select 1 from jobs for update");
  assert.deepEqual([evidence.example, evidence.test, evidence.fix, evidence.fixSql, evidence.open], [null, null, null, null, null]);
  const html = renderVerdict(result, { evidence, recalls });
  assert.equal(stateOf(html), "hold");
  assert.deepEqual(buttons(html), []);
  assert.ok(!/class="chk-bar/.test(html));
});

test("clear: the guarded transaction is told that no recalled lesson applies, with the command that reruns it", async () => {
  const result = await verdictOf(GUARDED);
  assert.equal(result.verdict, "clear");
  const html = renderVerdict(result, { recalls });
  assert.equal(stateOf(html), "clear");
  assert.equal(headOf(html), "Clear None of the recalled lessons apply to this SQL.");
  const body = plain(html);
  assert.ok(body.includes("Checked against 2 recalled lessons: HOOK-58 and PAGE-9."));
  assert.ok(body.includes(VERIFY_COMMAND));
  assert.deepEqual(buttons(html), []);
});

test("can't check: no SQL, and a lease key left as a placeholder, each get their own guidance", async () => {
  for (const sql of ["", "  \n\t", "-- only a comment\n"]) {
    const result = await verdictOf(sql);
    assert.equal(result.verdict, "cant_check");
    assert.equal(result.message, "Paste a SQL statement to check.");
    const html = renderVerdict(result, { recalls });
    assert.equal(stateOf(html), "cant_check");
    assert.equal(headOf(html), "Can’t check There’s no SQL to check yet.");
    assert.deepEqual(buttons(html), []);
  }
  const held = await verdictOf(PLACEHOLDER);
  assert.deepEqual([held.verdict, held.held_at_submission], ["cant_check", true]);
  const html = renderVerdict(held, { recalls });
  assert.equal(headOf(html), "Can’t check A lease in this SQL can’t be evaluated.");
  assert.ok(plain(html).includes("Lease key left as '<email relay key>'; a reviewer must pick it before this can run."));
  assert.ok(!html.includes("<email relay key>"));
});

test("the Worker refuses prose and the page renders its verdict", async () => {
  for (const prose of ["hello world", "asdf", '{"a": 1}', "12345", "hello /* SELECT */"]) {
    const result = await verdictOf(prose);
    assert.equal(result.verdict, "cant_check", prose);
    assert.equal(result.reason, "no SQL to check");
    assert.equal(result.message, "That doesn't look like a SQL statement to check.");
    assert.equal(headOf(renderVerdict(result)).replaceAll("’", "'"), "Can't check " + result.message);
  }
  assert.equal((await verdictOf("WHERE (a, b) < ($1, $2)")).verdict, "hold");
  assert.equal((await verdictOf("with x as (values (1)) table x")).verdict, "clear");
});

test("a failed request is reported in the verdict card with its reason, escaped", () => {
  const html = renderFailure('API 503: <unavailable>');
  assert.equal(stateOf(html), "failed");
  assert.ok(html.includes("API 503: &lt;unavailable&gt;."));
  assert.match(html, /role="alert"/);
});

test("the waiting card names the three answers a check can give", () => {
  const html = renderPrompt();
  assert.deepEqual([...html.matchAll(/class="chk-state" data-verdict="(\w+)"/g)].map((m) => m[1]), ["hold", "clear", "cant_check"]);
});

test("a 20,000-character reason from the API is escaped and stays inside the reason block", () => {
  const reason = `unsupported lease expression '${"<x>".repeat(6660)}'`;
  const html = renderVerdict({ verdict: "cant_check", held_at_submission: true, lesson: "HOOK-58", test: null, reason, relied_on_recalled_premise: false }, { recalls });
  assert.ok(!html.includes("<x>"));
  assert.equal((html.match(/&lt;x&gt;/g) || []).length, 6660);
  assert.match(html, /<p class="chk-body chk-reason">[^<]{20000,}<\/p>/);
});
