import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { BASE, checkCloseAtEnd, measure, open, rig, settle } from "./kit.mjs";

rig();

const columns = (page) => page.locator(".rx-cols span").evaluateAll((els) => els.map((el) => {
  const r = el.getBoundingClientRect();
  return [r.left - el.parentElement.getBoundingClientRect().left, r.width];
}));

async function settledRow(page, row) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().map((a) => a.finished));
  });
  return row.boundingBox();
}

for (const [width, height] of [[1440, 900], [1280, 800]]) {
  for (const state of ["empty", "hold"]) {
    test(`${width}×${height} with Check ${state}: opening evidence keeps the same decision under a second click`, async () => {
      const { page, context, problems } = await open("desktop 1440", "/", { viewport: { width, height } });
      if (state === "hold") {
        await page.locator('[data-starter="PAGE-9"]').click();
        await page.locator('.chk-v[data-verdict="hold"] [data-evidence]').waitFor();
      }
      const row = page.locator('.rx-group[data-group="hold"] .rx-row[data-card]').nth(4);
      const id = await row.getAttribute("data-card");
      await row.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      const before = await settledRow(page, row);
      const x = before.x + before.width / 4;
      const y = before.y + before.height / 2;
      const underPointer = () => page.evaluate(([x, y]) =>
        document.elementFromPoint(x, y)?.closest(".rx-row")?.dataset.card, [x, y]);
      assert.equal(await underPointer(), id);
      const pane = page.locator("#pane");
      await page.mouse.click(x, y);
      await pane.locator(".dscroll").waitFor();
      assert.equal(await pane.getAttribute("data-shown"), id);
      const after = await settledRow(page, row);
      assert.ok(Math.abs(after.y - before.y) <= 2, `${id} moved from ${before.y} to ${after.y} px`);
      assert.equal(await underPointer(), id);
      await page.mouse.click(x, y);
      await settledRow(page, row);
      assert.equal(await pane.getAttribute("data-shown"), id);
      assert.equal(await row.getAttribute("aria-current"), "true");
      await page.keyboard.press("Escape");
      await pane.waitFor({ state: "hidden" });
      const closed = await settledRow(page, row);
      assert.ok(Math.abs(closed.y - before.y) <= 2, `${id} returned to ${closed.y} instead of ${before.y} px`);
      await settle(page, problems, context);
    });
  }
}

for (const [width, height] of [[1440, 900], [1280, 800], [390, 844]]) {
  const phone = width === 390;
  const name = phone ? "phone 390×844" : "desktop 1440×900";
  const options = { viewport: { width, height } };
  describe(width + "×" + height, () => {
    test("Check, recalls, evidence and comparison keep controls reachable and content inside their scrollers", async () => {
      const { page, context, problems } = await open(name, "/", options);
      await measure(page, "initial");
      await page.locator("#chk-sql").fill("SELECT id FROM deliveries WHERE state = $1 LIMIT 100 FOR UPDATE");
      await page.locator("[data-check]").click();
      await page.locator('.chk-v[data-verdict="hold"] [data-evidence]').waitFor();
      await measure(page, "verdict");
      await page.locator('.views a[href="/#recalls"]').click();
      await page.locator("#recalls details").evaluateAll((els) => els.forEach((el) => el.open = true));
      await measure(page, "all groups");
      const before = await columns(page);
      const rows = page.locator('.rx-group[data-group="hold"] .rx-row[data-card]');
      await rows.first().evaluate((el) => {
        el.addEventListener("click", () => {
          const start = performance.now();
          const pane = document.querySelector("#pane");
          const observer = new MutationObserver(() => {
            if (!pane.getBoundingClientRect().height) return;
            observer.disconnect();
            performance.measure("open evidence", { start });
          });
          observer.observe(pane, { attributes: true });
        }, { once: true });
      });
      await rows.first().click();
      await page.locator("#pane .dscroll").waitFor();
      const elapsed = await page.evaluate(() => performance.getEntriesByName("open evidence")[0].duration);
      assert.ok(elapsed <= 100, "pane frame took " + elapsed + " ms");
      if (!phone) {
        await checkCloseAtEnd(page);
        const after = await columns(page);
        assert.equal(before.length, 6);
        assert.deepEqual(after.slice(0, -1), before.slice(0, -1));
        assert.equal(after.at(-1)[0], before.at(-1)[0]);
        assert.ok(after.at(-1)[1] > 0);
        const [board, pane] = await Promise.all([".rx-table", "#pane"].map((s) => page.locator(s).boundingBox()));
        assert.ok(board.x + board.width <= pane.x);
        await rows.nth(1).click();
        const id = await rows.nth(1).getAttribute("data-card");
        await page.locator('#pane[data-shown="' + id + '"]').waitFor();
        assert.equal(await rows.nth(1).getAttribute("aria-current"), "true");
      }
      await page.locator("#pane details").evaluateAll((els) => els.forEach((el) => el.open = true));
      await measure(page, "evidence");
      await page.locator("#pane [data-hold]").click();
      await page.locator("#pane .cp.fix").waitFor();
      if (!phone) await checkCloseAtEnd(page);
      await measure(page, "comparison");
      await settle(page, problems, context);
    });

    test("Tab and Enter open the row, Back restores scroll, Forward reopens, Escape restores row focus at #recalls", async () => {
      const { page, context, problems } = await open(name, "/#recalls", options);
      const row = page.locator(".rx-row[data-card]").first();
      await page.locator('.rx-group[data-group="hold"] summary').focus();
      await page.keyboard.press("Tab");
      assert.ok(await row.evaluate((el) => el === document.activeElement));
      const y = await page.evaluate(() => scrollY);
      await page.keyboard.press("Enter");
      const pane = page.locator("#pane");
      await pane.waitFor();
      assert.equal(await pane.getAttribute("aria-modal"), phone ? "true" : null);
      assert.equal(await row.evaluate((el) => Boolean(el.closest("[inert]"))), phone);
      if (phone) assert.ok((await pane.locator(".dscroll").boundingBox()).height >= height * 0.6);
      await page.goBack();
      await pane.waitFor({ state: "hidden" });
      assert.equal(page.url(), BASE + "/#recalls");
      await page.waitForFunction((y) => Math.abs(scrollY - y) <= 2 && document.activeElement === document.querySelector(".rx-row"), y);
      await page.goForward();
      await pane.waitFor();
      await page.keyboard.press("Escape");
      await pane.waitFor({ state: "hidden" });
      await page.locator(".rx-row:focus").waitFor();
      assert.equal(page.url(), BASE + "/#recalls");
      assert.ok(await row.evaluate((el) => el === document.activeElement));
      await settle(page, problems, context);
    });

    test("results links work as hit targets below the fold", async () => {
      const { page, context, problems } = await open(name, "/results", options);
      await page.locator("#results a.rlink").first().waitFor();
      await measure(page, "results");
      await settle(page, problems, context);
    });

    test("a missing document returns 404 with a reachable way back", async () => {
      const path = "/missing/document";
      const { page, context, problems } = await open(name, path, { ...options, expectedStatus: 404 });
      const missing = page.locator('[data-state="not-found"]');
      await missing.locator("h1").waitFor();
      await measure(page, "404");
      await missing.locator('a[href="/"]').click();
      await page.locator("#chk-sql").waitFor();
      assert.equal(page.url(), BASE + "/");
      await settle(page, problems, context);
    });
  });
}

test("resizing an open pane across the dock boundary changes keyboard access immediately", async () => {
  const { page, context, problems } = await open("desktop 1440", "/#recalls");
  const rows = page.locator(".rx-row");
  await rows.first().click();
  await page.locator("#pane").waitFor();
  await rows.nth(1).focus();
  await page.setViewportSize({ width: 1179, height: 800 });
  await page.locator('#pane[aria-modal="true"]:focus').waitFor();
  await page.setViewportSize({ width: 1180, height: 800 });
  await page.locator("#pane:not([aria-modal])").waitFor();
  await rows.nth(1).click();
  await page.keyboard.press("Escape");
  await page.locator(".rx-row:focus").waitFor();
  assert.ok(await rows.nth(1).evaluate((el) => el === document.activeElement));
  await settle(page, problems, context);
});
