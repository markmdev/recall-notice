import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { FOLDS, chooseRecall, open, reload, rig, settle } from "./kit.mjs";

rig();

const look = (page) =>
  page.evaluate(() => {
    const B = document.body;
    const open = B.dataset.open === "1";
    const drawer = document.querySelector("#pane");
    const txt = (sel, root = document) => root.querySelector(sel)?.textContent.replace(/\s+/g, " ").trim() ?? null;
    return {
      url: location.pathname + location.search + location.hash,
      view: B.dataset.view,
      recall: txt('.rx-item[aria-current="true"] b'),
      board: txt(".rx-head h3")?.split(/[: ]/)[0] ?? null,
      hold: txt('#recalls [data-count="hold"]'),
      rows: document.querySelectorAll(".rx-group[data-group=hold] .rx-row").length,
      late: document.querySelectorAll(".rx-group[data-group=hold] .rx-row[data-after]").length,
      busy: document.querySelector("#recalls").getAttribute("aria-busy"),
      drawer: open ? { kind: drawer.dataset.kind, title: txt(".dhead .tk, .cintro h2", drawer), state: txt(".dhead .state", drawer), outcome: txt(".verdict .outcome", drawer) } : null,
    };
  });

const slow = (page, ms = 420) =>
  page.route("**/api/**", async (route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.continue();
  });

async function sameAsReload(page, what) {
  const before = await look(page);
  await reload(page);
  assert.deepEqual(await look(page), before, what);
}

const HOOK = { recall: "HOOK-58", board: "HOOK-58", hold: "6", rows: 6, late: 2 };
const PAGE = { recall: "PAGE-9", board: "PAGE-9", hold: "8", rows: 8, late: 0 };

for (const name of Object.keys(FOLDS)) {
  describe(name, () => {
    test("Back to the board after reloading Results restores the board that entry named", async () => {
      const { page, context, problems } = await open(name, "/?recall=PAGE-9");
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      await page.reload();
      await page.waitForSelector('body[data-ready="1"]');
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "board" && document.querySelector(".rx-group[data-group=hold] .rx-row"));
      assert.deepEqual(await look(page), { url: "/", view: "board", ...PAGE, busy: null, drawer: null });
      await page.goForward();
      await page.waitForFunction(() => document.body.dataset.view === "results");
      assert.equal(await page.evaluate(() => location.pathname), "/results");
      await settle(page, problems, context);
    });

    test("Back and Forward across a recall switch restore each entry's own recall", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      await page.locator('.views a[href="/"]').click();
      await page.locator(".rx-group[data-group=hold] .rx-row").first().waitFor();
      await chooseRecall(page, 3);
      await page.locator(".rx-head h3").filter({ hasText: "PAGE-9" }).waitFor();
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "results");
      await page.goBack();
      await page.locator(".rx-head h3").filter({ hasText: "HOOK-58" }).waitFor();
      assert.deepEqual(await look(page), { url: "/?recall=HOOK-58", view: "board", ...HOOK, busy: null, drawer: null });
      await page.goForward();
      await page.goForward();
      await page.locator(".rx-head h3").filter({ hasText: "PAGE-9" }).waitFor();
      assert.deepEqual(await look(page), { url: "/", view: "board", ...PAGE, busy: null, drawer: null });
      await sameAsReload(page, "the restored recall is not what a reload shows");
      await settle(page, problems, context);
    });

    test("Back and Forward across an open receipt bring the receipt and its board back", async () => {
      const { page, context, problems } = await open(name, "/results");
      await page.locator('.views a[href="/"]').click();
      await page.locator(".rx-group[data-group=hold] .rx-row").first().waitFor();
      await chooseRecall(page, 2);
      await page.locator('.rx-row[data-card="codexmeko_t2_2"]').click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      const before = await look(page);
      assert.deepEqual(before, { url: "/?recall=HOOK-58&open=codexmeko_t2_2", view: "board", ...HOOK, busy: null, drawer: { kind: "receipt", title: "MAIL-77", state: "Hold", outcome: "Failed the YugabyteDB rerun" } });
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.open === "0");
      assert.deepEqual(await look(page), { url: "/?recall=HOOK-58", view: "board", ...HOOK, busy: null, drawer: null });
      await page.waitForFunction(() => Math.abs(scrollY - history.state.scrollY) <= 2);
      await page.goForward();
      await page.waitForFunction(() => document.body.dataset.view === "board" && document.body.dataset.open === "1");
      assert.deepEqual(await look(page), before, "Forward did not bring back the receipt and board that entry named");
      await sameAsReload(page, "the restored entry is not what a reload shows");
      await settle(page, problems, context);
    });

    test("changing #hold in place moves to that hold's recall and leaves the earlier entry intact", async () => {
      const { page, context, problems } = await open(name, "/#hold=MAIL-77");
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await page.evaluate(() => { location.hash = "#hold=AUDIT-88"; });
      await page.waitForFunction(() => /AUDIT-88/.test(document.querySelector("#pane .cintro h2")?.textContent || ""));
      const audit = await look(page);
      assert.deepEqual({ url: audit.url, recall: audit.recall, board: audit.board, kind: audit.drawer?.kind }, { url: "/#hold=AUDIT-88", recall: "PAGE-9", board: "PAGE-9", kind: "compare" });
      await page.goBack();
      await page.waitForFunction(() => /MAIL-77/.test(document.querySelector("#pane .cintro h2")?.textContent || ""));
      const mail = await look(page);
      assert.deepEqual({ url: mail.url, recall: mail.recall, board: mail.board, kind: mail.drawer?.kind }, { url: "/?recall=HOOK-58#hold=MAIL-77", recall: "HOOK-58", board: "HOOK-58", kind: "compare" });
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");
      assert.equal((await look(page)).url, "/?recall=HOOK-58");
      await settle(page, problems, context);
    });

    test("a comparison link that names one hold opens that hold on the recall that swept it, whatever recall the link names", async () => {
      const cases = [
        ["/?recall=HOOK-58#hold=audit-88-codex-20261207T130630-e6d1", "/#hold=audit-88-codex-20261207T130630-e6d1", "PAGE-9", /Codex · 7 Dec · 13:06:30 UTC[\s\S]*verification #49/],
        ["/?recall=PAGE-9#hold=d3_postorig2_codex", "/?recall=HOOK-58#hold=d3_postorig2_codex", "HOOK-58", /Codex · 7 Dec · 12:26:10 UTC[\s\S]*verification #42/],
      ];
      for (const [path, url, recall, panel] of cases) {
        const { page, context, problems } = await open(name, path);
        await page.waitForFunction(() => document.body.dataset.open === "1");
        const got = await look(page);
        assert.deepEqual({ url: got.url, recall: got.recall, board: got.board, kind: got.drawer?.kind }, { url, recall, board: recall, kind: "compare" }, path);
        assert.match((await page.locator("#pane .cmp > .cp.fail").innerText()).replace(/\s+/g, " "), panel, path);
        await sameAsReload(page, `${path} is not what a reload of its own address shows`);
        await settle(page, problems, context);
      }
    });

    test("under latency, a row clicked right after a recall change opens on its own recall, never the other one's", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      await slow(page);
      await chooseRecall(page, 3);
      await page.locator(".rx-group[data-group=hold] .rx-row").first().click();
      await page.waitForTimeout(3200);
      const got = await look(page);
      assert.deepEqual({ url: got.url, recall: got.recall, board: got.board, busy: got.busy, drawer: got.drawer?.title }, { url: "/?recall=HOOK-58&open=meko_t2_1", recall: "HOOK-58", board: "HOOK-58", busy: null, drawer: "MAIL-77" });
      assert.doesNotMatch(await page.locator("#pane").innerText(), /No\. 003|PAGE-9/);
      await settle(page, problems, context);
    });

    test("under latency, switching recalls quickly settles on the last one with the board no longer busy", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      await slow(page);
      await chooseRecall(page, 3);
      await chooseRecall(page, 2);
      await chooseRecall(page, 3);
      await page.locator(".rx-head h3").filter({ hasText: "PAGE-9" }).waitFor({ timeout: 15000 });
      assert.deepEqual(await look(page), { url: "/", view: "board", ...PAGE, busy: null, drawer: null });
      await settle(page, problems, context);
    });

    test("under latency, a drawer still loading never opens once the reader has moved to Results", async () => {
      let loaded;
      const cold = await open(name, "/?open=meko_t1_1", {
        ready: false,
        setup: async (p) => {
          await slow(p, 500);
          loaded = Promise.all(["/api/board", "/api/results"].map((path) => p.waitForResponse((r) => new URL(r.url()).pathname === path)));
        },
      });
      await loaded;
      assert.equal(await cold.page.evaluate(() => document.body.dataset.open), "0", "the receipt was already open before the reader moved");
      await cold.page.locator('.views a[href="/results"]').click();
      await cold.page.locator("#results .sec").first().waitFor({ timeout: 15000 });
      await cold.page.waitForTimeout(2600);
      const first = await look(cold.page);
      assert.deepEqual({ view: first.view, url: first.url, drawer: first.drawer }, { view: "results", url: "/results", drawer: null }, "a deep-linked receipt opened over Results");
      await settle(cold.page, cold.problems, cold.context);

      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      await slow(page);
      await page.evaluate(() => { location.hash = "#hold=AUDIT-88"; });
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor({ timeout: 15000 });
      await page.waitForTimeout(2600);
      const second = await look(page);
      assert.deepEqual({ view: second.view, url: second.url, drawer: second.drawer }, { view: "results", url: "/results", drawer: null }, "a comparison for another recall opened over Results");
      await page.locator('.views a[href="/"]').click();
      await page.locator(".rx-group[data-group=hold] .rx-row").first().waitFor();
      const back = await look(page);
      assert.deepEqual({ recall: back.recall, board: back.board, drawer: back.drawer, busy: back.busy }, { recall: "HOOK-58", board: "HOOK-58", drawer: null, busy: null });
      await settle(page, problems, context);
    });

    test("a failed navigation says so and stops being busy, and Try again loads it with the SQL in Check intact", async () => {
      for (const [go, arrived] of [
        [(page) => page.locator('.views a[href="/results"]').click(), "#results .sec"],
        [(page) => chooseRecall(page, 2), '.rx-group[data-group=hold] .rx-row[data-card="meko_t2_1"]'],
      ]) {
        let down = true;
        const { page, context, problems } = await open(name, "/", { setup: (p) => p.route("**/api/recalls/2", (route) => (down ? route.fulfill({ status: 503, json: { detail: "unavailable" } }) : route.continue())) });
        await page.locator("#chk-sql").fill("SELECT 5 AS draft");
        await go(page);
        const failed = page.locator('[data-state="error"]');
        await failed.waitFor();
        assert.match(await failed.innerText(), /Couldn’t load this page[\s\S]*API 503: unavailable/);
        assert.equal(await page.locator('[aria-busy="true"]').count(), 0);
        down = false;
        await failed.locator("[data-retry]").click();
        await page.locator(arrived).first().waitFor();
        assert.equal(await page.locator('[data-state="error"]').count(), 0);
        assert.equal(await page.locator("#chk-sql").inputValue(), "SELECT 5 AS draft");
        assert.deepEqual(problems.filter((p) => p.startsWith("pageerror")), []);
        await context.close();
      }
    });

    test("a deep link to a decision opens it on the recall that swept it, whatever recall the link names", async () => {
      const cases = [
        ["/?recall=PAGE-9&open=meko_t2_1", "/?recall=HOOK-58&open=meko_t2_1", "HOOK-58", "MAIL-77", /No\. 003|PAGE-9|audit/i],
        ["/?recall=HOOK-58&open=audit-88-claude_code-20261207T130555-97a1", "/?open=audit-88-claude_code-20261207T130555-97a1", "PAGE-9", "AUDIT-88", /No\. 002|HOOK-58|relay worker/i],
      ];
      for (const [path, url, recall, title, never] of cases) {
        const { page, context, problems } = await open(name, path);
        await page.waitForFunction(() => document.body.dataset.open === "1");
        const got = await look(page);
        assert.deepEqual({ url: got.url, recall: got.recall, board: got.board, drawer: got.drawer?.title }, { url, recall, board: recall, drawer: title }, path);
        assert.doesNotMatch(await page.locator("#pane .dhead").innerText(), never, path);
        assert.doesNotMatch(await page.locator("#pane .plain").innerText(), never, path);
        await settle(page, problems, context);
      }
    });

    test("malformed, unknown and retired route parameters are dropped and the whole board still loads", async () => {
      for (const path of ["/#hold=%", "/#hold=%E0%A4%A", "/#hold=NOPE-1", "/#hold=d3_postorig_claude", "/?open=bad-id", "/?open=%E0%A4%A", "/?state=%ZZ", "/?state=pre", "/?state=recalled", "/?recall=NOPE-9&open=bad-id#hold=%"]) {
        const { page, context, problems } = await open(name, path);
        assert.deepEqual(await look(page), { url: "/", view: "board", ...PAGE, busy: null, drawer: null }, path);
        await settle(page, problems, context);
      }
      const { page, context, problems } = await open(name, "/");
      for (const hash of ["#hold=%", "#hold=%E0%A4%A", "#hold=NOPE-1"]) {
        await page.evaluate((h) => { location.hash = h; }, hash);
        await page.waitForURL((u) => !u.hash);
        assert.deepEqual(await look(page), { url: "/", view: "board", ...PAGE, busy: null, drawer: null }, hash);
      }
      await page.locator(".rx-group[data-group=hold] .rx-row").first().click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await page.keyboard.press("Escape");
      await settle(page, problems, context);
    });
  });
}
