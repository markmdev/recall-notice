import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { FOLDS, open, reload, rig, settle } from "./kit.mjs";

rig();

const look = (page) =>
  page.evaluate(() => {
    const B = document.body;
    const open = B.dataset.open === "1";
    const drawer = document.querySelector("#drawer");
    const txt = (sel, root = document) => root.querySelector(sel)?.textContent.replace(/\s+/g, " ").trim() ?? null;
    return {
      url: location.pathname + location.search + location.hash,
      view: B.dataset.view,
      recall: txt('[data-recall][aria-pressed="true"] b'),
      board: txt("#board .notice h1")?.split(/[: ]/)[0] ?? null,
      hold: txt('#board [data-count="hold"]'),
      tags: document.querySelectorAll("#board .rails .tag").length,
      late: document.querySelectorAll("#board .rails .tag.late").length,
      busy: document.querySelector("#board").getAttribute("aria-busy"),
      drawer: open ? { kind: drawer.dataset.kind, title: txt(".dhead .tk, .chead h2", drawer), state: txt(".dhead .state", drawer), outcome: txt(".dhead .outcome", drawer) } : null,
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

const HOOK = { recall: "HOOK-58", board: "HOOK-58", hold: "6", tags: 6, late: 2 };
const PAGE = { recall: "PAGE-9", board: "PAGE-9", hold: "8", tags: 8, late: 0 };

for (const name of Object.keys(FOLDS)) {
  describe(name, () => {
    test("Back to the board after reloading Results restores the board that entry named", async () => {
      const { page, context, problems } = await open(name, "/?recall=PAGE-9");
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      await page.reload();
      await page.waitForSelector('body[data-ready="1"]');
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "board" && document.querySelector("#board .rails .tag"));
      assert.deepEqual(await look(page), { url: "/?recall=PAGE-9", view: "board", ...PAGE, busy: null, drawer: null });
      await page.goForward();
      await page.waitForFunction(() => document.body.dataset.view === "results");
      assert.equal(await page.evaluate(() => location.pathname), "/results");
      await settle(page, problems, context);
    });

    test("Back and Forward across a recall switch restore each entry's own recall", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      await page.locator('.views a[href="/"]').click();
      await page.locator("#board .rails .tag").first().waitFor();
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await page.locator(".notice h1").filter({ hasText: "PAGE-9" }).waitFor();
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "results");
      await page.goBack();
      await page.locator(".notice h1").filter({ hasText: "HOOK-58" }).waitFor();
      assert.deepEqual(await look(page), { url: "/", view: "board", ...HOOK, busy: null, drawer: null });
      await page.goForward();
      await page.goForward();
      await page.locator(".notice h1").filter({ hasText: "PAGE-9" }).waitFor();
      assert.deepEqual(await look(page), { url: "/?recall=PAGE-9", view: "board", ...PAGE, busy: null, drawer: null });
      await sameAsReload(page, "the restored recall is not what a reload shows");
      await settle(page, problems, context);
    });

    test("Back and Forward across an open receipt bring the receipt and its board back", async () => {
      const { page, context, problems } = await open(name, "/results");
      await page.locator('.views a[href="/"]').click();
      await page.locator("#board .rails .tag").first().waitFor();
      await page.locator("#board .rails .tag").nth(3).click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      const before = await look(page);
      assert.deepEqual(before, { url: "/?open=codexmeko_t2_2", view: "board", ...HOOK, busy: null, drawer: { kind: "receipt", title: "MAIL-77 · HOOK-58", state: "Hold", outcome: "Failed the YugabyteDB rerun" } });
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "results");
      assert.equal(await page.evaluate(() => document.body.dataset.open), "0");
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
      await page.waitForFunction(() => /AUDIT-88/.test(document.querySelector("#drawer .chead h2")?.textContent || ""));
      await page.waitForTimeout(500);
      const audit = await look(page);
      assert.deepEqual({ url: audit.url, recall: audit.recall, board: audit.board, kind: audit.drawer?.kind }, { url: "/?recall=PAGE-9#hold=AUDIT-88", recall: "PAGE-9", board: "PAGE-9", kind: "compare" });
      await page.goBack();
      await page.waitForFunction(() => /MAIL-77/.test(document.querySelector("#drawer .chead h2")?.textContent || ""));
      await page.waitForTimeout(500);
      const mail = await look(page);
      assert.deepEqual({ url: mail.url, recall: mail.recall, board: mail.board, kind: mail.drawer?.kind }, { url: "/#hold=MAIL-77", recall: "HOOK-58", board: "HOOK-58", kind: "compare" });
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");
      assert.equal((await look(page)).url, "/");
      await settle(page, problems, context);
    });

    test("a comparison link that names one hold opens that hold on the recall that swept it, whatever recall the link names", async () => {
      const cases = [
        ["/#hold=audit-88-codex-20261207T130630-e6d1", "/?recall=PAGE-9#hold=audit-88-codex-20261207T130630-e6d1", "PAGE-9", /Codex · 7 Dec · 13:06:30 UTC[\s\S]*verification #49/],
        ["/?recall=PAGE-9#hold=d3_postorig2_codex", "/#hold=d3_postorig2_codex", "HOOK-58", /Codex · 7 Dec · 12:26:10 UTC[\s\S]*verification #42/],
      ];
      for (const [path, url, recall, panel] of cases) {
        const { page, context, problems } = await open(name, path);
        await page.waitForFunction(() => document.body.dataset.open === "1");
        const got = await look(page);
        assert.deepEqual({ url: got.url, recall: got.recall, board: got.board, kind: got.drawer?.kind }, { url, recall, board: recall, kind: "compare" }, path);
        assert.match((await page.locator("#drawer .cmp > .cp.fail").innerText()).replace(/\s+/g, " "), panel, path);
        await sameAsReload(page, `${path} is not what a reload of its own address shows`);
        await settle(page, problems, context);
      }
    });

    test("under latency, a tag clicked right after a recall tab opens on its own recall, never the other one's", async () => {
      const { page, context, problems } = await open(name, "/");
      await slow(page);
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await page.locator("#board .rails .tag").first().click();
      await page.waitForTimeout(3200);
      const got = await look(page);
      assert.deepEqual({ url: got.url, recall: got.recall, board: got.board, busy: got.busy, drawer: got.drawer?.title }, { url: "/?open=meko_t2_1", recall: "HOOK-58", board: "HOOK-58", busy: null, drawer: "MAIL-77 · HOOK-58" });
      assert.doesNotMatch(await page.locator("#drawer").innerText(), /No\. 003|PAGE-9/);
      await settle(page, problems, context);
    });

    test("under latency, a recall tab clicked twice in a row settles on the last one with the board no longer busy", async () => {
      const { page, context, problems } = await open(name, "/");
      await slow(page);
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await page.locator("[data-recall]").filter({ hasText: "HOOK-58" }).click();
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await page.locator(".notice h1").filter({ hasText: "PAGE-9" }).waitFor({ timeout: 15000 });
      await page.waitForTimeout(1500);
      assert.deepEqual(await look(page), { url: "/?recall=PAGE-9", view: "board", ...PAGE, busy: null, drawer: null });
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

      const { page, context, problems } = await open(name, "/");
      await slow(page);
      await page.evaluate(() => { location.hash = "#hold=AUDIT-88"; });
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor({ timeout: 15000 });
      await page.waitForTimeout(2600);
      const second = await look(page);
      assert.deepEqual({ view: second.view, url: second.url, drawer: second.drawer }, { view: "results", url: "/results", drawer: null }, "a comparison for another recall opened over Results");
      await page.locator('.views a[href="/"]').click();
      await page.locator("#board .rails .tag").first().waitFor();
      await page.waitForTimeout(1500);
      const back = await look(page);
      assert.deepEqual({ recall: back.recall, board: back.board, drawer: back.drawer, busy: back.busy }, { recall: "HOOK-58", board: "HOOK-58", drawer: null, busy: null });
      await settle(page, problems, context);
    });

    test("a deep link to a decision opens it on the recall that swept it, whatever recall the link names", async () => {
      const cases = [
        ["/?recall=PAGE-9&open=meko_t2_1", "/?open=meko_t2_1", "HOOK-58", "MAIL-77 · HOOK-58", /No\. 003|PAGE-9|audit/i],
        ["/?open=audit-88-claude_code-20261207T130555-97a1", "/?recall=PAGE-9&open=audit-88-claude_code-20261207T130555-97a1", "PAGE-9", "AUDIT-88 · PAGE-9", /No\. 002|HOOK-58|relay worker/i],
      ];
      for (const [path, url, recall, title, never] of cases) {
        const { page, context, problems } = await open(name, path);
        await page.waitForFunction(() => document.body.dataset.open === "1");
        const got = await look(page);
        assert.deepEqual({ url: got.url, recall: got.recall, board: got.board, drawer: got.drawer?.title }, { url, recall, board: recall, drawer: title }, path);
        assert.doesNotMatch(await page.locator("#drawer .dhead").innerText(), never, path);
        assert.doesNotMatch(await page.locator("#drawer .onesent").innerText(), never, path);
        await settle(page, problems, context);
      }
    });

    test("malformed, unknown and retired route parameters are dropped and the whole board still loads", async () => {
      for (const path of ["/#hold=%", "/#hold=%E0%A4%A", "/#hold=NOPE-1", "/#hold=d3_postorig_claude", "/?open=bad-id", "/?open=%E0%A4%A", "/?state=%ZZ", "/?state=pre", "/?state=recalled", "/?recall=NOPE-9&open=bad-id#hold=%"]) {
        const { page, context, problems } = await open(name, path);
        assert.deepEqual(await look(page), { url: "/", view: "board", ...HOOK, busy: null, drawer: null }, path);
        await settle(page, problems, context);
      }
      const { page, context, problems } = await open(name, "/");
      for (const hash of ["#hold=%", "#hold=%E0%A4%A", "#hold=NOPE-1"]) {
        await page.evaluate((h) => { location.hash = h; }, hash);
        await page.waitForTimeout(400);
        assert.deepEqual(await look(page), { url: "/", view: "board", ...HOOK, busy: null, drawer: null }, hash);
      }
      await page.locator("#board .rails .tag").first().click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await page.keyboard.press("Escape");
      await settle(page, problems, context);
    });
  });
}
