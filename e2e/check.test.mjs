import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { CLI_COMMAND, PR_WORKFLOW } from "../web-data/js/check.js";
import { BASE, checkContrast, measure, open, rig, settle } from "./kit.mjs";
import { ROOT } from "./server.mjs";

rig();

const run = promisify(execFile);
const GUARDED = await readFile(new URL("../examples/mail-77-outbox.sql", import.meta.url), "utf8");
const SIZES = {
  "1440×900": { fold: "desktop 1440×900", extra: {}, tap: 28 },
  "1280×800": { fold: "desktop 1440×900", extra: { viewport: { width: 1280, height: 800 } }, tap: 28 },
  "390×844": { fold: "phone 390×844", extra: {}, tap: 44 },
};
const OUTBOX = "meko_t2_1";
const AUDIT = "audit-88-claude_code-20261207T130555-97a1";
const PLACEHOLDER = "SELECT pg_try_advisory_xact_lock(<email relay key>, $1);\nSELECT msg_id FROM email_outbox WHERE tenant_id = $1 FOR UPDATE;";
const squash = (s) => s.replace(/\s+/g, " ").trim();
const decision = async (id) => (await fetch(`${BASE}/api/decisions/${encodeURIComponent(id)}`)).json();
const clipboard = (page) => page.evaluate(() => navigator.clipboard.readText());
const verdictText = async (page) => squash(await page.locator("#check .chk-verdict").innerText());

async function landed(page) {
  await page.waitForFunction(() => {
    const v = document.querySelector("#check .chk-verdict");
    return !v.hasAttribute("aria-busy") && v.getAnimations({ subtree: true }).every((a) => a.playState === "finished");
  });
  return page.locator("#check .chk-v").getAttribute("data-verdict");
}

async function check(page, sql) {
  await page.locator("#chk-sql").fill(sql);
  const answered = page.waitForResponse((r) => r.url().endsWith("/api/check-sql"));
  await page.locator("#chk-sql").press("ControlOrMeta+Enter");
  const response = await answered;
  assert.equal(response.status(), 200);
  assert.deepEqual(response.request().postDataJSON(), { sql });
  const result = await response.json();
  const verdict = await landed(page);
  assert.equal(verdict, result.verdict);
  return verdict;
}

for (const [name, { fold, extra, tap }] of Object.entries(SIZES)) {
  describe(`check ${name}`, () => {
    test("the editor, its button and the starter chips are on the first screen, with the waiting card beside or under them", async () => {
      const { page, context, problems } = await open(fold, "/", extra);
      assert.equal(squash(await page.locator("#check h1").innerText()), "Is this SQL built on advice that was recalled?");
      assert.deepEqual(await page.locator("#check [role=tab]").allInnerTexts(), ["Paste SQL", "CLI", "Pull-request check"]);
      const height = page.viewportSize().height;
      for (const part of ["#chk-sql", "[data-check]", "[data-starter]"]) {
        const box = await page.locator(`#check ${part}`).first().boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= height, `${part} is below the first screen`);
      }
      const rows = await page.locator("#chk-sql").evaluate((el) => {
        const cs = getComputedStyle(el);
        return (el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight);
      });
      if (tap === 44) assert.equal(rows, 6);
      else assert.ok(rows >= 8, `the desktop editor shows ${rows} lines`);
      const [ask, card] = await Promise.all([page.locator("#check .chk-ask").boundingBox(), page.locator("#check .chk-verdict").boundingBox()]);
      if (tap === 44) assert.ok(card.y >= ask.y + ask.height && Math.abs(card.x - ask.x) < 1, "the phone verdict is not stacked under the input");
      else assert.ok(card.x >= ask.x + ask.width && Math.abs(card.y - ask.y) < 1, "the desktop verdict is not beside the input");
      assert.equal(await page.locator("#check .chk-v").getAttribute("data-verdict"), "none");
      assert.equal(await page.locator("#check .chk-state").count(), 3);
      await measure(page, "waiting");
      await settle(page, problems, context);
    });

    test("a starter chip loads the recorded SQL and holds it with its database test, the tested fix and its evidence", async () => {
      const { page, context, problems } = await open(fold, "/", extra);
      await page.locator("#check [data-starter]").filter({ hasText: "Outbox claim" }).click();
      assert.equal(await landed(page), "hold");
      assert.equal(await page.locator("#chk-sql").inputValue(), (await decision(OUTBOX)).candidate_sql.trimEnd());
      const head = squash(await page.locator("#check .chk-vhead").innerText());
      assert.equal(head, "Hold Built on advice that was recalled on 7 Dec.");
      const said = await verdictText(page);
      for (const fact of ["300 of 600 sends duplicated on YugabyteDB", "0 of 600 sends duplicated with lease 7707 taken first", "6 approved changes were reopened for it", "This exact SQL was approved in MAIL-77, then reopened."]) assert.ok(said.includes(fact), fact);
      await page.waitForFunction(() => {
        const card = document.querySelector("#check .chk-verdict").getBoundingClientRect();
        return card.top >= 0 && card.bottom <= innerHeight;
      });
      await measure(page, "hold");
      await page.locator("#check .chk-verdict button").filter({ hasText: "Copy guarded transaction" }).click();
      assert.equal(await clipboard(page), GUARDED);
      await page.locator("#toast.on").filter({ hasText: "Guarded transaction copied." }).waitFor();
      const evidence = page.locator("#check [data-evidence]");
      await evidence.scrollIntoViewIfNeeded();
      const scrolled = await page.evaluate(() => scrollY);
      await evidence.click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.equal(new URL(page.url()).hash, `#hold=${OUTBOX}`);
      assert.match(await page.locator("#pane").innerText(), /MAIL-77/);
      if (tap === 28) {
        const [ask, card, button] = await Promise.all([".chk-ask", ".chk-verdict", "[data-evidence]"].map((part) => page.locator(`#check ${part}`).boundingBox()));
        assert.ok(card.x >= ask.x + ask.width && Math.abs(card.y - ask.y) < 1, "the Check block restacked when the evidence opened");
        assert.ok(button.y >= 0 && button.y + button.height <= page.viewportSize().height, "Open evidence left the screen when the evidence opened");
        assert.equal(await page.evaluate(() => scrollY), scrolled, "the page scrolled when the evidence opened");
      }
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");
      assert.ok(await evidence.evaluate((el) => el === document.activeElement), "focus did not return to Open evidence");
      await page.waitForFunction((y) => Math.abs(scrollY - y) <= 2, scrolled);
      assert.equal(await page.locator("#check .chk-v").getAttribute("data-verdict"), "hold");
      await settle(page, problems, context);
    });

    test("the second chip holds the audit cursor, and the fix it copies checks clear", async () => {
      const { page, context, problems } = await open(fold, "/", extra);
      await page.locator("#check [data-starter]").filter({ hasText: "Audit export" }).click();
      assert.equal(await landed(page), "hold");
      assert.equal(await page.locator("#chk-sql").inputValue(), (await decision(AUDIT)).candidate_sql.trimEnd());
      assert.equal(await page.locator("#check .chk-v").getAttribute("data-lesson"), "PAGE-9");
      const said = await verdictText(page);
      for (const fact of ["50,676 rows read for a 500-row page on YugabyteDB", "8 approved changes were reopened for it", "This exact SQL was approved in AUDIT-88, then reopened."]) assert.ok(said.includes(fact), fact);
      await measure(page, "hold on the cursor");
      await page.locator("#check .chk-verdict button").filter({ hasText: "Copy tested fix" }).click();
      await page.locator("#toast.on").filter({ hasText: "Tested fix copied." }).waitFor();
      const fix = await clipboard(page);
      assert.match(fix, /audit_events/i);
      assert.equal(await check(page, fix), "clear");
      assert.equal(await check(page, GUARDED), "clear");
      const said2 = await verdictText(page);
      assert.ok(said2.startsWith("Clear None of the recalled lessons apply to this SQL."), said2);
      assert.ok(said2.includes("uv run recall-notice check-sql query.sql --verify"));
      await measure(page, "clear");
      await settle(page, problems, context);
    });

    test("no SQL, a placeholder lease and plain prose each get inline guidance and no failed request", async () => {
      const posts = [];
      const { page, context, problems } = await open(fold, "/", { ...extra, setup: (p) => p.on("request", (r) => r.method() === "POST" && posts.push(r.postDataJSON().sql)) });
      await page.locator("#check [data-check]").click();
      await page.locator('#check .chk-v[data-verdict="cant_check"]').waitFor();
      assert.ok((await verdictText(page)).startsWith("Can’t check There’s no SQL to check yet."));
      assert.equal(await check(page, PLACEHOLDER), "cant_check");
      const lease = await verdictText(page);
      assert.ok(lease.startsWith("Can’t check A lease in this SQL can’t be evaluated."), lease);
      assert.ok(lease.includes("Lease key left as '<email relay key>'; a reviewer must pick it before this can run."), lease);
      await measure(page, "can't check");
      assert.deepEqual(posts, ["", PLACEHOLDER]);
      assert.equal(await check(page, "hello world"), "cant_check");
      assert.match(await verdictText(page), /^Can’t check That doesn['’]t look like a SQL statement to check\./);
      assert.deepEqual(posts, ["", PLACEHOLDER, "hello world"]);
      assert.equal(await page.locator("#check .chk-verdict button").count(), 0);
      await settle(page, problems, context);
    });

    test("a 20,000-character paste is checked without the page or the card growing sideways", async () => {
      const { page, context, problems } = await open(fold, "/", extra);
      const start = "SELECT msg_id, template, to_addr, payload FROM email_outbox WHERE tenant_id = $1 AND note IN (\n";
      const list = `'${"x".repeat(400)}',\n`.repeat(48);
      const end = "') FOR UPDATE";
      const sql = (start + list + "'").padEnd(20000 - end.length, "x") + end;
      assert.equal(sql.length, 20000);
      const started = Date.now();
      assert.equal(await check(page, sql), "hold");
      assert.ok(Date.now() - started < 3000, `the check took ${Date.now() - started} ms`);
      assert.equal((await page.locator("#chk-sql").inputValue()).length, 20000);
      const shape = await page.evaluate(() => {
        const editor = document.querySelector("#chk-sql");
        const gutter = document.querySelector("#check .chk-gutter");
        editor.scrollTop = editor.scrollHeight;
        editor.dispatchEvent(new Event("scroll"));
        return { lines: gutter.textContent.split("\n").length, inside: editor.scrollWidth > editor.clientWidth, follows: Math.abs(gutter.scrollTop - editor.scrollTop) <= 1 };
      });
      assert.deepEqual(shape, { lines: sql.split("\n").length, inside: true, follows: true });
      const unsupported = `SELECT pg_try_advisory_xact_lock(${"k".repeat(19000)}); SELECT 1 FROM email_outbox FOR UPDATE`;
      assert.equal(await check(page, unsupported), "cant_check");
      await measure(page, "20,000 characters");
      await settle(page, problems, context);
    });

    test("the tabs work from the keyboard and each Copy puts the printed text on the clipboard", async () => {
      const { page, context, problems } = await open(fold, "/", extra);
      await page.locator("#chk-tab-paste").focus();
      const order = [];
      for (let i = 0; i < 4; i += 1) {
        await page.keyboard.press("Tab");
        order.push(await page.evaluate(() => document.activeElement.id || document.activeElement.textContent.replace(/\s+/g, " ").trim()));
      }
      assert.deepEqual(order, ["chk-sql", squash(await page.locator("#check [data-check]").evaluate((el) => el.textContent)), "Outbox claim", "Audit export"]);
      await page.locator("#chk-tab-paste").focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(await page.evaluate(() => document.activeElement.id), "chk-tab-cli");
      assert.deepEqual(await page.locator("#check [role=tabpanel]").evaluateAll((els) => els.map((el) => el.hidden)), [true, false, true]);
      assert.equal(await page.locator("#chk-panel-cli .chk-in").innerText(), CLI_COMMAND);
      await measure(page, "CLI tab");
      await page.locator('#check [data-check-copy="cli"]').click();
      assert.equal(await clipboard(page), `${CLI_COMMAND}\n`);
      await page.locator("#toast.on").filter({ hasText: "Command copied." }).waitFor();
      await page.locator("#chk-tab-cli").focus();
      await page.keyboard.press("End");
      assert.equal(await page.evaluate(() => document.activeElement.id), "chk-tab-pr");
      assert.equal(await page.locator("#chk-panel-pr pre").evaluate((el) => el.textContent), PR_WORKFLOW);
      await measure(page, "pull-request tab");
      await page.locator('#check [data-check-copy="pr"]').click();
      assert.equal(await clipboard(page), PR_WORKFLOW);
      await page.locator("#toast.on").filter({ hasText: "Workflow copied." }).waitFor();
      await page.locator("#chk-tab-pr").focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(await page.evaluate(() => document.activeElement.id), "chk-tab-paste");
      assert.equal(await page.locator("#chk-sql").isVisible(), true);
      await settle(page, problems, context);
    });
  });
}

describe("an edited statement", () => {
  const CLAIM = "SELECT msg_id FROM email_outbox WHERE tenant_id=$1 FOR UPDATE";
  const stale = (page) => page.locator("#check .chk-verdict").evaluate((el) => el.hasAttribute("data-stale"));

  test("marks the earlier verdict out of date, stops its actions, and restores both when the SQL goes back", async () => {
    const { page, context, problems } = await open("desktop 1440×900", "/");
    assert.equal(await check(page, CLAIM), "hold");
    const actions = page.locator("#check .chk-verdict button");
    await actions.first().waitFor();
    await page.locator("#chk-sql").fill("SELECT 1");
    assert.equal(await stale(page), true);
    assert.match(await verdictText(page), /^SQL edited — run Check SQL to update/);
    assert.equal(await page.locator("#check .chk-state").isVisible(), false);
    assert.equal(await page.locator("#check .chk-facts").isVisible(), false);
    assert.ok((await actions.evaluateAll((els) => els.map((el) => el.disabled))).every(Boolean));
    await page.locator("#chk-sql").fill(CLAIM);
    assert.equal(await stale(page), false);
    assert.ok((await actions.evaluateAll((els) => els.map((el) => el.disabled))).every((off) => !off));
    await settle(page, problems, context);
  });

  test("a verdict still on its way never lands on SQL it did not read", async () => {
    let release;
    const held = new Promise((r) => (release = r));
    const { page, context } = await open("desktop 1440×900", "/", { setup: (p) => p.route("**/api/check-sql", async (route) => {
      const res = await route.fetch();
      await held;
      await route.fulfill({ response: res }).catch((err) => {
        if (!/target closed|context closed|aborted|disposed/i.test(String(err))) throw err;
      });
    }) });
    await page.locator("#chk-sql").fill("SELECT 1");
    await page.locator("#check [data-check]").click();
    await page.locator('#check .chk-verdict[aria-busy="true"]').waitFor();
    await page.locator("#chk-sql").fill(CLAIM);
    release();
    await page.waitForTimeout(300);
    assert.equal(await page.locator("#check .chk-v").getAttribute("data-verdict"), "none");
    assert.equal(await page.locator("#check .chk-verdict").getAttribute("aria-busy"), null);
    await context.close();
  });

  test("an example still loading never replaces SQL typed since", async () => {
    const posts = [];
    let release;
    const held = new Promise((r) => (release = r));
    const { page, context, problems } = await open("desktop 1440×900", "/", { setup: async (p) => {
      p.on("request", (r) => r.method() === "POST" && posts.push(r.url()));
      await p.route("**/api/recalls/2", async (route) => {
        await held;
        await route.continue();
      });
    } });
    await page.locator("#check [data-starter]").filter({ hasText: "Outbox claim" }).click();
    await page.locator("#chk-sql").fill("SELECT 43210 AS my_unsaved_change");
    const loaded = page.waitForResponse((r) => r.url().endsWith("/api/recalls/2"));
    release();
    await loaded;
    await page.waitForTimeout(300);
    assert.equal(await page.locator("#chk-sql").inputValue(), "SELECT 43210 AS my_unsaved_change");
    assert.deepEqual(posts, []);
    await settle(page, problems, context);
  });
});

describe("SQL on a table the lab does not have", () => {
  const COVERS = "The YugabyteDB lab can rerun only row-lock claims on email_outbox and webhook_outbox, and reads of audit_events.";
  const COMMAND = "uv run recall-notice check-sql query.sql --verify";
  const BANK = "BEGIN;\nSELECT balance_cents FROM bank_accounts WHERE account_id = $1 FOR UPDATE;\nUPDATE bank_accounts SET balance_cents = balance_cents - $2 WHERE account_id = $1;\nCOMMIT;";
  const INVOICES = "SELECT * FROM invoices WHERE (org_id, issued_at, invoice_id) < ($1, $2, $3) ORDER BY org_id DESC, issued_at DESC, invoice_id DESC LIMIT 100;";

  test("an ordinary row lock is clear, with no rerun promised", async () => {
    const { page, context, problems } = await open("desktop 1440×900", "/");
    assert.equal(await check(page, BANK), "clear");
    const said = await verdictText(page);
    assert.ok(said.includes(COVERS) && !said.includes(COMMAND), said);
    await settle(page, problems, context);
  });

  test("a three-column cursor is held, and its numbers and its fix are named as the recorded change's", async () => {
    const { page, context, problems } = await open("desktop 1440×900", "/");
    assert.equal(await check(page, INVOICES), "hold");
    const copy = page.locator("#check .chk-verdict button").filter({ hasText: "Copy AUDIT-94 fix" });
    await copy.waitFor();
    const said = await verdictText(page);
    for (const fact of ["AUDIT-88 test", "AUDIT-94 fix", "Your SQL was not run.", COVERS]) assert.ok(said.includes(fact), said);
    assert.ok(!said.includes(COMMAND) && !said.includes("Database test"), said);
    await copy.click();
    await page.locator("#toast.on").filter({ hasText: "AUDIT-94 fix copied." }).waitFor();
    await measure(page, "hold on another table");
    await settle(page, problems, context);
  });

  test("a claim or a cursor on a lab table is offered the rerun command", async () => {
    const { page, context, problems } = await open("desktop 1440×900", "/");
    for (const sql of ["SELECT msg_id FROM email_outbox WHERE tenant_id = $1 LIMIT 100 FOR UPDATE", "SELECT event_id FROM audit_events WHERE (occurred_at, event_id) < ($2, $3) LIMIT 500"]) {
      assert.equal(await check(page, sql), "hold");
      const said = await verdictText(page);
      assert.ok(said.includes(COMMAND) && !said.includes(COVERS), said);
    }
    await settle(page, problems, context);
  });
});

for (const fold of ["desktop 1440×900", "phone 390×844"]) {
  test(`text is at least 4.5:1 against its background, ${fold}`, async () => {
    const { page, context, problems } = await open(fold, "/");
    await checkContrast(page, "waiting");
    await page.locator('[data-starter="HOOK-58"]').click();
    assert.equal(await landed(page), "hold");
    await page.locator("#chk-sql").evaluate((el) => {
      el.value = "-- note\n" + el.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await checkContrast(page, "edited, with a comment in the editor");
    await page.locator("#recalls details").evaluateAll((els) => els.forEach((el) => (el.open = true)));
    await page.locator(".rx-row[data-card]").first().click();
    await page.locator("#pane .dscroll").waitFor();
    await page.locator("#pane details").evaluateAll((els) => els.forEach((el) => (el.open = true)));
    await checkContrast(page, "evidence");
    await page.locator("#pane [data-hold]").click();
    await page.locator("#pane .cp.fix").waitFor();
    await checkContrast(page, "comparison");
    await page.goto(`${BASE}/results`);
    await page.locator("#results .sec").first().waitFor();
    await checkContrast(page, "results");
    await settle(page, problems, context);
  });
}

describe("check truth", () => {
  test("the page gives every shared case the verdict the API and the CLI give it", async () => {
    const cases = JSON.parse(execFileSync("uv", ["run", "--frozen", "python", "tests/test_check_sql_parity.py"], { cwd: ROOT, encoding: "utf8" })).filter((c) => !c.body.lesson);
    assert.ok(cases.some((c) => c.body.sql === "hello world"));
    const { page, context, problems } = await open("desktop 1440×900", "/");
    for (const { name, body, expected } of cases) {
      assert.equal(await check(page, body.sql), expected.verdict, name);
      assert.equal(await page.locator("#check .chk-v").getAttribute("data-lesson"), expected.lesson, name);
    }
    await settle(page, problems, context);
  });

  test("the command on the CLI tab runs as printed and prints what the tab shows", async () => {
    const { page, context, problems } = await open("desktop 1440×900", "/");
    await page.locator("#chk-tab-cli").click();
    const [command, output] = await Promise.all([page.locator("#chk-panel-cli .chk-in").innerText(), page.locator("#chk-panel-cli .chk-out").evaluate((el) => el.textContent)]);
    const [bin, ...args] = command.split(" ");
    const { stdout } = await run(bin, args, { cwd: ROOT });
    assert.equal(stdout, output);
    assert.equal(JSON.parse(stdout).verdict, "clear");
    await settle(page, problems, context);
  });

  test("reduced motion turns off the verdict's entrance and the card's fade", async () => {
    const { page, context, problems } = await open("desktop 1440×900", "/", { reducedMotion: "reduce" });
    assert.equal(await check(page, GUARDED), "clear");
    const motion = await page.evaluate(() => {
      const card = document.querySelector("#check .chk-verdict");
      return card.getAnimations({ subtree: true }).length;
    });
    assert.equal(motion, 0);
    await settle(page, problems, context);
  });
});
