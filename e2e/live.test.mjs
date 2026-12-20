import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { BASE, open, rig, settle } from "./kit.mjs";
import { freshLedger, knowledgeOnly, rejectedRun, sweepRows } from "../web-tests/fixtures.mjs";

rig();

const snap = JSON.parse(await readFile(new URL("../web-data/snapshot.json", import.meta.url), "utf8"));
const GUARDED = await readFile(new URL("../examples/mail-77-outbox.sql", import.meta.url), "utf8");
const LATE_CODEX = "d3_postorig2_codex";
const REJECTED = "audit-94-claude_code-20261220T104827-b2bc";
const UNSWEPT = "audit-88-claude_code-20261220T104826-63b1";
const squash = (s) => s.replace(/\s+/g, " ").trim();
const pageErrors = (problems) => problems.filter((p) => p.startsWith("pageerror"));
const tally = (page) => page.evaluate(() => ["hold", "kept", "submit", "reject"].map((k) => Number(document.querySelector(`#board [data-count="${k}"]`)?.textContent ?? 0)).concat(Number(document.querySelector("#board .tally").dataset.total)));

function gate() {
  const g = {};
  g.wait = new Promise((r) => (g.open = r));
  g.reached = new Promise((r) => (g.hit = r));
  return g;
}

async function liveLedger(page, { run, later = [], made = [], reply = {} }) {
  const generated = new Map(made.map((d) => [d.card.decision_id, d]));
  const s = { ran: false, posts: [], post: gate(), broken: null, hold: null };
  const hidden = (id) => !s.ran && later.includes(id);
  const arrived = () => (s.ran ? [...generated.values()] : []);
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.split("/api/")[1];
    if (req.method() === "POST") {
      s.posts.push(req.postDataJSON());
      await s.post.wait;
      s.ran = true;
      return route.fulfill({ json: { mode: "live", replayed: false, swept: true, reason: null, ...reply, decisions: [generated.get(run) ?? snap.decisions[run]] } });
    }
    if (s.broken?.(path)) return route.fulfill({ status: 503, json: { detail: `interrupted ${path}` } });
    const held = s.hold?.(path, s.ran);
    if (held) {
      held.hit();
      await held.wait;
    }
    const id = decodeURIComponent(path.replace(/^decisions\//, ""));
    if (path.startsWith("decisions/") && generated.has(id)) return route.fulfill({ json: generated.get(id) });
    const res = await route.fetch();
    const body = await res.json();
    body.mode = "live";
    if (path === "board") body.cards = body.cards.filter((c) => !hidden(c.decision_id)).concat(arrived().map((d) => d.card));
    const recall = /^recalls\/(\d+)$/.exec(path);
    if (recall) body.sweep = body.sweep.filter((r) => !hidden(r.decision_id)).concat(arrived().flatMap(sweepRows).filter((r) => r.recall_id === Number(recall[1])));
    await route.fulfill({ response: res, json: body });
  });
  return s;
}

async function start(page, target) {
  await page.locator("#run").click();
  await page.locator("#opts .mi").filter({ hasText: target }).click();
  await page.waitForFunction(() => document.querySelector("#run")?.disabled);
}

async function live(path, options, extra = {}) {
  let ledger;
  const opened = await open("desktop 1440", path, { ...extra, setup: async (p) => (ledger = await liveLedger(p, options)) });
  return { ...opened, ledger };
}

describe("a live run", () => {
  test("a rejected run opens a receipt that says rejected, and the board and the report count it as a rejection", async () => {
    const rejected = rejectedRun(snap, { like: "audit-94-claude_code-20261207T131415-d1a5", id: REJECTED, decidedAt: "2026-12-20T10:48:27.000000+00:00" });
        const { page, context, problems, ledger } = await live("/?recall=PAGE-9", { run: REJECTED, made: [rejected] });
    assert.deepEqual(await tally(page), [8, 2, 0, 0, 10]);
    await start(page, /claude code on audit-94/i);
    ledger.post.open();
    await page.waitForFunction(() => document.body.dataset.open === "1");
    const drawer = page.locator("#drawer");
    assert.ok((await drawer.locator(".srcs").innerText()).includes(`Decision ${REJECTED}`));
    assert.match(await drawer.locator(".dhead .state").innerText(), /^rejected$/i);
    assert.match(await drawer.locator(".dhead .outcome").innerText(), /No applicable test · rejected at submission/i);
    assert.doesNotMatch(await drawer.locator(".dhead").innerText(), /approved/i);
    assert.doesNotMatch(await drawer.innerText(), /ended approved|stays approved|SQL that passes/i);
    assert.match(squash(await drawer.innerText()), /Stored receipt: reject → reject\. Rejected at submission/);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.body.dataset.open === "0");
    assert.deepEqual(await tally(page), [8, 2, 0, 1, 11]);
    assert.match(squash(await page.locator("#board [data-sum]").innerText()), /8 first holds · 2 passed the rerun · 1 rejected at submit = 11 decisions/i);
    assert.equal(await page.locator(`#board .mtag.rej[data-card="${REJECTED}"]`).count(), 1);
    await page.locator('.views a[href="/results"]').click();
    await page.locator("#results .sec").first().waitFor();
    const report = await page.locator("#results").innerText();
    assert.doesNotMatch(report, /∞|Infinity|NaN|undefined/);
    const row = page.locator("#results tr").filter({ has: page.locator(`a.rlink[href*="${REJECTED}"]`) });
    assert.match(await row.locator(".pill").innerText(), /^rejected$/i);
    await settle(page, problems, context);
  });

  test("a run that never retrieved the lesson says no sweep applied, and opens nothing", async () => {
    const unswept = structuredClone(snap.decisions["audit-94-codex-20261207T131415-47ff"]);
    unswept.card = { ...unswept.card, decision_id: UNSWEPT, ticket: "AUDIT-88", tool: "claude_code", after_recall: false };
    unswept.reruns = [];
    unswept.verifications = [];
    const reason = "the run never retrieved PAGE-9 from Meko, so recall No. 003 had nothing to rerun";
    const { page, context, problems, ledger } = await live("/?recall=PAGE-9", { run: UNSWEPT, made: [unswept], reply: { swept: false, reason } });
    await start(page, /claude code on audit-88/i);
    ledger.post.open();
    await page.locator("#toast.on").waitFor();
    const toast = await page.locator("#toast").innerText();
    assert.equal(toast, `Claude Code on AUDIT-88 finished, but no recall sweep applied: ${reason}.`);
    assert.doesNotMatch(toast, /was swept/);
    await page.waitForFunction(() => !document.querySelector("#run").disabled);
    assert.equal(await page.evaluate(() => document.body.dataset.open), "0");
    assert.equal(await page.evaluate(() => location.pathname + location.search + location.hash), "/?recall=PAGE-9");
    assert.deepEqual(await tally(page), [8, 2, 0, 0, 10]);
    await settle(page, problems, context);
  });

  for (const broken of ["board", "results", "recalls/2", `decisions/${LATE_CODEX}`]) {
    test(`when ${broken} fails after the run, the board stays usable and one reload shows the run`, async () => {
      const { page, context, problems, ledger } = await live("/", { run: LATE_CODEX, later: [LATE_CODEX] });
      assert.deepEqual(await tally(page), [5, 21, 1, 0, 27]);
      await start(page, /codex on mail-77/i);
      ledger.broken = (path) => path === broken;
      ledger.post.open();
      await page.locator("#ctl .runmsg").waitFor();
      assert.match(await page.locator("#toast").innerText(), /Codex on MAIL-77 finished, but the board couldn’t reload: API 503: interrupted/);
      assert.match(squash(await page.locator("#ctl .runmsg").innerText()), /Codex on MAIL-77 finished, but the board couldn’t reload: API 503: interrupted .*Reload the board/i);
      assert.deepEqual(pageErrors(problems), []);
      const run = page.locator("#run");
      assert.equal(await run.isDisabled(), false);
      assert.match(await run.innerText(), /run live agent/i);
      await run.click();
      assert.equal(await page.locator("#opts .mi").count(), 4);
      await page.keyboard.press("Escape");
      assert.deepEqual(await tally(page), [5, 21, 1, 0, 27]);
      assert.equal(await page.locator("#board .rails .tag").count(), 5);

      ledger.broken = null;
      await page.locator("#ctl [data-reload]").click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.equal(await page.evaluate(() => location.pathname + location.search), `/?open=${LATE_CODEX}`);
      assert.equal(await page.locator("#ctl .runmsg").count(), 0);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");
      assert.deepEqual(await tally(page), [6, 21, 1, 0, 28]);
      assert.equal(ledger.posts.length, 1, "reloading the board started another run");
      assert.deepEqual(pageErrors(problems), []);
      await context.close();
    });
  }

  test("Copy guarded transaction still copies while the finished run's sweep is loading", async () => {
    const { page, context, problems, ledger } = await live("/", { run: LATE_CODEX, later: [LATE_CODEX] });
    await start(page, /codex on mail-77/i);
    await page.locator('#board [data-card="codexmeko_t2_2"]').click();
    await page.waitForFunction(() => document.body.dataset.open === "1");
    const sweep = gate();
    ledger.hold = (path, ran) => (ran && path === "recalls/2" ? sweep : null);
    ledger.post.open();
    await sweep.reached;
    await page.locator('#drawer [data-copy="fix"]').click();
    await page.locator('#drawer [data-copy="fix"][data-done="1"]').waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), GUARDED);
    sweep.open();
    await page.locator("#toast").filter({ hasText: "finished and was swept" }).waitFor();
    assert.equal(await page.evaluate(() => location.search), "?open=codexmeko_t2_2");
    await settle(page, problems, context);
  });

  for (const kind of ["receipt", "compare"]) {
    test(`a ${kind} opened while the run was in flight keeps its place, scroll and focus when the board reloads`, async () => {
      const { page, context, problems, ledger } = await live("/", { run: LATE_CODEX, later: [LATE_CODEX] });
      await start(page, /codex on mail-77/i);
      await page.locator('#board [data-card="codexmeko_t2_2"]').click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      if (kind === "compare") {
        await page.locator("#drawer a.cmplink").click();
        await page.waitForFunction(() => document.querySelector("#drawer").dataset.kind === "compare");
      }
      const scroller = page.locator("#drawer .dscroll, #drawer .cscroll");
      await scroller.evaluate((el) => (el.scrollTop = 300));
      await page.locator("#drawer .close").focus();
      const place = () => page.evaluate(() => ({ url: location.pathname + location.search + location.hash, kind: document.querySelector("#drawer").dataset.kind, top: document.querySelector("#drawer .dscroll, #drawer .cscroll").scrollTop, focus: document.activeElement.className }));
      const before = await place();
      assert.equal(before.top, 300);
      ledger.post.open();
      await page.locator("#toast").filter({ hasText: "finished and was swept" }).waitFor();
      await page.waitForFunction(() => document.querySelector("#board .tally").dataset.total === "28");
      assert.deepEqual(await place(), before, "the reload moved the reader");
      await settle(page, problems, context);
    });
  }

  test("a navigation still loading when the run returns is where the reader lands, not the new receipt", async () => {
    const { page, context, problems, ledger } = await live("/", { run: LATE_CODEX, later: [LATE_CODEX] });
    await start(page, /codex on mail-77/i);
    const page9 = gate();
    ledger.hold = (path, ran) => (!ran && path === "recalls/3" ? page9 : null);
    await page.evaluate(() => (location.hash = "hold=AUDIT-88"));
    await page9.reached;
    ledger.post.open();
    await page.locator("#toast.on").waitFor();
    page9.open();
    await page.waitForFunction(() => document.body.dataset.open === "1" && document.querySelector("#drawer").dataset.kind === "compare");
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => location.pathname + location.search + location.hash), "/?recall=PAGE-9#hold=AUDIT-88");
    assert.match(await page.locator("#drawer .chead h2").innerText(), /AUDIT-88/);
    assert.equal(await page.locator("#drawer").getAttribute("data-kind"), "compare");
    assert.deepEqual(pageErrors(problems), []);
    await settle(page, problems, context);
  });

  test("on a 390 px phone a running agent's status takes its own row and the recall tabs keep their labels", async () => {
    let ledger;
    const { page, context, problems } = await open("phone 390×844", "/", { setup: async (p) => (ledger = await liveLedger(p, { run: LATE_CODEX, later: [LATE_CODEX] })) });
    const measure = () =>
      page.evaluate(() => {
        const box = (el) => el.getBoundingClientRect();
        const run = box(document.querySelector("#run"));
        const tabs = [...document.querySelectorAll("#ctl .rtab")].map((t) => {
          const [r, no, name] = [box(t), box(t.querySelector(".no")), box(t.querySelector("b"))];
          return { clipped: t.scrollWidth - t.clientWidth, labelsCollide: no.right > name.left + 0.5, nameOutside: name.right > r.right + 0.5, underRun: r.left < run.right && run.left < r.right && r.top < run.bottom && run.top < r.bottom };
        });
        return { tabs, runOutside: run.right > innerWidth || run.left < 0, sideways: document.documentElement.scrollWidth - innerWidth };
      });
    const clean = { tabs: [0, 1].map(() => ({ clipped: 0, labelsCollide: false, nameOutside: false, underRun: false })), runOutside: false, sideways: 0 };
    assert.deepEqual(await measure(), clean, "idle");
    await page.locator("#run").tap();
    await page.locator("#opts .mi").filter({ hasText: /claude code on mail-77/i }).tap();
    await page.waitForFunction(() => document.querySelector("#run")?.disabled);
    assert.match(await page.locator("#run").innerText(), /running claude code on mail-77/i);
    assert.deepEqual(await measure(), clean, "with a run pending");
    ledger.post.open();
    await page.waitForFunction(() => document.body.dataset.open === "1");
    await settle(page, problems, context);
  });
});

describe("a fresh live ledger", () => {
  test("an issued recall with no receipts yet shows its notice and its run targets", async () => {
    const fresh = freshLedger(snap, "PAGE-9");
    const targets = ["AUDIT-88", "AUDIT-94"].flatMap((ticket) => ["claude_code", "codex"].map((tool) => ({ ticket, tool })));
    const served = {
      board: fresh.board,
      results: fresh.results,
      "recalls/1": { mode: "live", recall: fresh.recall, sweep: [], reconciliation: { board: { recall_holds: 0, ended_approved: 0, held_at_submission: 0, rejected_at_submission: 0, total: 0 }, summary_kept: 0, verdict_conflicts: [], note: "" }, run_targets: targets },
    };
    const { page, context, problems } = await open("desktop 1440", "/", {
      setup: (p) => p.route("**/api/**", (route) => route.fulfill({ json: served[new URL(route.request().url()).pathname.split("/api/")[1]] })),
    });
    assert.match(squash(await page.locator(".notice h1").innerText()), /^PAGE-9 recalled: /);
    const board = squash(await page.locator("#board").innerText());
    assert.match(board, /No decision has retrieved PAGE-9 yet/i);
    assert.doesNotMatch(board, /\bNaN\b|undefined|Infinity|couldn’t load|already approved/);
    await page.locator("#run").click();
    assert.deepEqual((await page.locator("#opts .mi > span").allInnerTexts()).map((x) => squash(x).toLowerCase()), ["claude code on audit-88", "codex on audit-88", "claude code on audit-94", "codex on audit-94"]);
    await page.keyboard.press("Escape");
    await settle(page, problems, context);
  });
});

describe("a knowledge-only read", () => {
  test("a hold matched only through knowledge chunks opens its receipt and its comparison from a cold link", async () => {
    const kb = knowledgeOnly(snap.decisions[LATE_CODEX], "HOOK-58");
    const { page, context, problems } = await open("desktop 1440", `/?open=${LATE_CODEX}`, { setup: (p) => p.route(`**/api/decisions/${LATE_CODEX}`, (route) => route.fulfill({ json: kb })) });
    const drawer = page.locator("#drawer");
    assert.match(squash(await drawer.locator(".onesent").innerText()), /Codex retrieved HOOK-58 as knowledge chunk 3eb0df4b/);
    assert.doesNotMatch(await drawer.innerText(), /undefined|read the corrected lesson/);
    await drawer.locator("a.cmplink").click();
    await page.waitForFunction(() => document.querySelector("#drawer").dataset.kind === "compare");
    const fail = drawer.locator(".cmp > .cp.fail");
    assert.match(squash(await fail.innerText()), /knowledge chunk 3eb0df4b at rank 0, rerank 0\.968[\s\S]*no memory row[\s\S]*300 ?of 600 sends duplicated[\s\S]*verification #42/i);
    assert.equal(await fail.locator("pre").innerText(), kb.candidate_sql.replace(/\s+$/, ""));
    await page.goto(`${BASE}/#hold=${LATE_CODEX}`);
    await page.reload();
    await page.waitForSelector("body[data-ready]");
    assert.equal(await page.evaluate(() => document.body.dataset.ready), "1");
    assert.equal(await page.locator("#drawer").getAttribute("data-kind"), "compare");
    await settle(page, problems, context);
  });
});

describe("keyboard focus", () => {
  test("Enter on a recall tab keeps focus on that tab", async () => {
    const { page, context, problems } = await open("desktop 1440", "/");
    await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).focus();
    await page.keyboard.press("Enter");
    await page.locator(".notice h1").filter({ hasText: "PAGE-9 recalled" }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.querySelector("b")?.textContent), "PAGE-9");
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-pressed")), "true");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.closest("#ctl")), null, "Tab went back into the recall tabs");
    await settle(page, problems, context);
  });

  test("Escape on a receipt opened from the report puts focus on that decision's tag, scrolled into view", async () => {
    const { page, context, problems } = await open("desktop 1440", "/results");
    await page.locator("#results .sec").first().waitFor();
    const last = page.locator("#results a.rlink").last();
    const id = new URL(await last.evaluate((a) => a.href)).searchParams.get("open");
    await last.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.dataset.open === "1");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.body.dataset.open === "0");
    const at = await page.evaluate(() => {
      const r = document.activeElement.getBoundingClientRect();
      return { id: document.activeElement.dataset.card, top: r.top, bottom: r.bottom, vh: innerHeight };
    });
    assert.equal(at.id, id);
    assert.ok(at.top >= 0 && at.bottom <= at.vh, `focus landed at ${Math.round(at.top)}–${Math.round(at.bottom)} in a ${at.vh}px viewport`);
    await settle(page, problems, context);
  });
});
