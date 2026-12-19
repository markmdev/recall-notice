import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { FOLDS, counted, menu, open, phase, reload, rig, settle } from "./kit.mjs";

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
      phase: B.dataset.phase,
      recall: txt('[data-recall][aria-pressed="true"] b'),
      board: txt(`#board .notice .${B.dataset.phase === "pre" ? "pre" : "post"} h1`)?.split(/[: ]/)[0] ?? null,
      hold: txt('#board [data-count="hold"]'),
      pending: txt('#board [data-count="pending"]'),
      arrivals: document.querySelectorAll("#board .tag.arrive").length,
      counting: !!document.querySelector("#board .tally[data-counting]"),
      seq: B.dataset.seq,
      busy: document.querySelector("#board").getAttribute("aria-busy"),
      drawer: open ? { kind: drawer.dataset.kind, title: txt(".dhead .tk, .chead h2", drawer), state: txt(".dhead .state", drawer), outcome: txt(".dhead .outcome", drawer) } : null,
    };
  });

const startCounting = async (page) => {
  await page.locator('[data-act="replay"]').click();
  await page.waitForFunction(() => document.querySelector("#board .tally[data-counting]"));
};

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

for (const name of Object.keys(FOLDS)) {
  describe(name, () => {
    test("Replay interrupted by Results and Back settles on the board its address names", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator(".tag.arrive").first().waitFor();
      await startCounting(page);
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "board");
      await page.waitForTimeout(4800);
      const got = await look(page);
      assert.deepEqual({ counting: got.counting, seq: got.seq, hold: got.hold, pending: got.pending, arrivals: got.arrivals, url: got.url }, { counting: false, seq: "0", hold: "6", pending: null, arrivals: 2, url: "/" });
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#board [data-sum]")).opacity), "1");
      await sameAsReload(page, "Back after an interrupted Replay is not the board a reload shows");
      await settle(page, problems, context);
    });

    test("a second Replay during the count never shows a negative or stale hold count", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator(".tag.arrive").first().waitFor();
      await startCounting(page);
      await page.locator('[data-act="replay"]').click();
      const seen = [];
      for (let k = 0; k < 60; k++) {
        seen.push(await page.evaluate(() => ({ phase: document.body.dataset.phase, hold: Number(document.querySelector('#board [data-count="hold"]').textContent), flipped: [...document.querySelectorAll("#board .tag.flip .tin")].filter((t) => new DOMMatrixReadOnly(getComputedStyle(t).transform).m11 < 0).length })));
        await page.waitForTimeout(50);
      }
      for (const x of seen) assert.ok(x.hold >= 0 && x.hold <= 6, `hold count ${x.hold} during the second replay`);
      for (const x of seen.filter((y) => y.phase === "recalled")) assert.ok(x.hold <= x.flipped + 1, `tally ${x.hold} ahead of ${x.flipped} flipped tags`);
      await page.locator(".tag.arrive").first().waitFor({ timeout: 8000 });
      await page.waitForFunction(() => !document.querySelector('#board [data-count="pending"]'));
      const got = await look(page);
      assert.deepEqual({ hold: got.hold, arrivals: got.arrivals, counting: got.counting, url: got.url }, { hold: "6", arrivals: 2, counting: false, url: "/" });
      await settle(page, problems, context);
    });

    test("Reset then Issue recall during a Replay counts to the four real holds", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator(".tag.arrive").first().waitFor();
      await startCounting(page);
      await menu(page, "reset");
      assert.equal(await phase(page), "pre");
      assert.deepEqual(await page.evaluate(() => [document.querySelector('#board [data-count="hold"]').textContent, !!document.querySelector("#board .tally[data-counting]"), document.body.dataset.seq]), ["4", false, "0"], "Reset left a half-counted tally behind");
      await page.locator('[data-act="issue"]').click();
      await page.waitForFunction(() => document.body.dataset.phase === "recalled");
      await counted(page);
      const got = await look(page);
      assert.deepEqual({ hold: got.hold, pending: got.pending, arrivals: got.arrivals, counting: got.counting, url: got.url }, { hold: "4", pending: "2", arrivals: 0, counting: false, url: "/?state=recalled" });
      assert.match(await page.locator("#board [data-sum]").innerText(), /4 first holds/i);
      await page.waitForTimeout(3400);
      await sameAsReload(page, "the board after Reset and Issue is not the board a reload shows");
      await settle(page, problems, context);
    });

    test("a receipt opened mid-Replay stays the receipt a reload of its address shows", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator(".tag.arrive").first().waitFor();
      await page.locator('[data-act="replay"]').click();
      await page.locator(".tag.flip").first().click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await page.waitForTimeout(4600);
      const early = await look(page);
      assert.deepEqual({ url: early.url, phase: early.phase, arrivals: early.arrivals, state: early.drawer.state, outcome: early.drawer.outcome }, { url: "/?state=pre&open=meko_t2_1", phase: "pre", arrivals: 0, state: "Approved", outcome: null });
      await sameAsReload(page, "a receipt opened before the recall drifted from its address");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");

      await startCounting(page);
      await page.locator(".tag.flip").first().click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await page.waitForTimeout(4600);
      const mid = await look(page);
      assert.deepEqual({ phase: mid.phase, counting: mid.counting, seq: mid.seq, state: mid.drawer.state, outcome: mid.drawer.outcome }, { phase: "recalled", counting: false, seq: "0", state: "Hold", outcome: "Failed the YugabyteDB rerun" });
      assert.equal(mid.hold, mid.url.includes("state=recalled") ? "4" : "6");
      await sameAsReload(page, "a receipt opened during the count drifted from its address");
      await settle(page, problems, context);
    });

    test("Back to the board after reloading Results restores the board that entry named", async () => {
      const { page, context, problems } = await open(name, "/?state=pre");
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      await page.reload();
      await page.waitForSelector('body[data-ready="1"]');
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "board" && document.querySelector("#board .tag.flip"));
      await page.waitForTimeout(2200);
      const got = await look(page);
      assert.deepEqual({ url: got.url, phase: got.phase, recall: got.recall, hold: got.hold, pending: got.pending, arrivals: got.arrivals }, { url: "/?state=pre", phase: "pre", recall: "HOOK-58", hold: "4", pending: "2", arrivals: 0 });
      await page.goForward();
      await page.waitForFunction(() => document.body.dataset.view === "results");
      assert.equal(await page.evaluate(() => location.pathname), "/results");
      await settle(page, problems, context);
    });

    test("Back and Forward across a recall switch restore each entry's own recall and phase", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator(".tag.arrive").first().waitFor();
      await menu(page, "reset");
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      await page.locator('.views a[href="/"]').click();
      await page.locator(".tag.flip").first().waitFor();
      await menu(page, "simulate");
      await page.locator(".tag.arrive").first().waitFor();
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await page.locator(".notice .post h1").filter({ hasText: "PAGE-9" }).waitFor();
      await page.locator(".tag.arrive").nth(1).waitFor({ timeout: 8000 });
      await page.waitForTimeout(400);
      await page.goBack();
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "board" && document.body.dataset.phase === "pre");
      await page.waitForTimeout(600);
      const older = await look(page);
      assert.deepEqual({ url: older.url, recall: older.recall, board: older.board, phase: older.phase, arrivals: older.arrivals }, { url: "/?state=pre", recall: "HOOK-58", board: "HOOK-58", phase: "pre", arrivals: 0 });
      await page.goForward();
      await page.goForward();
      await page.locator(".notice .post h1").filter({ hasText: "PAGE-9" }).waitFor();
      await page.locator(".tag.arrive").nth(1).waitFor();
      const newer = await look(page);
      assert.deepEqual({ url: newer.url, recall: newer.recall, board: newer.board, phase: newer.phase, hold: newer.hold, arrivals: newer.arrivals }, { url: "/?recall=PAGE-9", recall: "PAGE-9", board: "PAGE-9", phase: "recalled", hold: "8", arrivals: 2 });
      await settle(page, problems, context);
    });

    test("Back and Forward across a receipt opened mid-Replay bring the receipt and a settled board back", async () => {
      const { page, context, problems } = await open(name, "/results");
      await page.locator('.views a[href="/"]').click();
      await page.locator(".tag.flip").first().waitFor();
      await startCounting(page);
      await page.locator(".tag.flip").first().click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await page.waitForTimeout(2600);
      const before = await look(page);
      assert.equal(before.drawer.title, "MAIL-77 · HOOK-58");
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "results");
      assert.equal(await page.evaluate(() => document.body.dataset.open), "0");
      await page.goForward();
      await page.waitForFunction(() => document.body.dataset.view === "board" && document.body.dataset.open === "1");
      await page.waitForTimeout(4600);
      const after = await look(page);
      assert.deepEqual(after, before, "Forward did not bring back the receipt and board that entry named");
      assert.ok(Number(after.hold) > 0 && !after.counting);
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

    test("under latency, a tag clicked right after a recall tab opens on its own recall, never the other one's", async () => {
      const { page, context, problems } = await open(name, "/?state=beat2");
      await page.locator(".tag.arrive").first().waitFor();
      await slow(page);
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await page.locator(".tag.flip").first().click();
      await page.waitForTimeout(3200);
      const got = await look(page);
      assert.deepEqual({ url: got.url, recall: got.recall, board: got.board, busy: got.busy, drawer: got.drawer?.title }, { url: "/?open=meko_t2_1", recall: "HOOK-58", board: "HOOK-58", busy: null, drawer: "MAIL-77 · HOOK-58" });
      assert.doesNotMatch(await page.locator("#drawer").innerText(), /No\. 003|PAGE-9/);
      await settle(page, problems, context);
    });

    test("under latency, Reset right after a recall tab keeps the tab, the board and the address on one recall", async () => {
      const { page, context, problems } = await open(name, "/?state=beat2");
      await page.locator(".tag.arrive").first().waitFor();
      await slow(page);
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await menu(page, "reset");
      await page.waitForTimeout(3200);
      const got = await look(page);
      assert.deepEqual({ url: got.url, recall: got.recall, board: got.board, phase: got.phase, busy: got.busy }, { url: "/?state=pre", recall: "HOOK-58", board: "HOOK-58", phase: "pre", busy: null });
      await settle(page, problems, context);
    });

    test("under latency, a drawer still loading never opens once the reader has moved to Results", async () => {
      const cold = await open(name, "/?state=recalled&open=meko_t1_1", { ready: false, setup: (p) => slow(p, 500) });
      await cold.page.locator("#ctl .rtab").first().waitFor();
      await cold.page.locator('.views a[href="/results"]').click();
      await cold.page.locator("#results .sec").first().waitFor({ timeout: 15000 });
      await cold.page.waitForTimeout(2600);
      const first = await look(cold.page);
      assert.deepEqual({ view: first.view, url: first.url, drawer: first.drawer }, { view: "results", url: "/results", drawer: null }, "a deep-linked receipt opened over Results");
      await settle(cold.page, cold.problems, cold.context);

      const { page, context, problems } = await open(name, "/?state=recalled");
      await slow(page);
      await page.evaluate(() => { location.hash = "#hold=AUDIT-88"; });
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor({ timeout: 15000 });
      await page.waitForTimeout(2600);
      const second = await look(page);
      assert.deepEqual({ view: second.view, url: second.url, drawer: second.drawer }, { view: "results", url: "/results", drawer: null }, "a comparison for another recall opened over Results");
      await page.locator('.views a[href="/"]').click();
      await page.locator(".tag.flip").first().waitFor();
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
        await page.waitForTimeout(2200);
        const got = await look(page);
        assert.deepEqual({ url: got.url, recall: got.recall, board: got.board, drawer: got.drawer?.title }, { url, recall, board: recall, drawer: title }, path);
        assert.doesNotMatch(await page.locator("#drawer .dhead").innerText(), never, path);
        assert.doesNotMatch(await page.locator("#drawer .onesent").innerText(), never, path);
        await settle(page, problems, context);
      }
    });

    test("malformed or unknown route parameters are dropped and the board still loads", async () => {
      for (const path of ["/#hold=%", "/#hold=%E0%A4%A", "/#hold=NOPE-1", "/?open=bad-id", "/?open=%E0%A4%A", "/?state=%ZZ", "/?state=other", "/?recall=NOPE-9&open=bad-id#hold=%"]) {
        const { page, context, problems } = await open(name, path);
        await page.locator(".tag.arrive").nth(1).waitFor({ timeout: 8000 });
        const got = await look(page);
        assert.deepEqual({ url: got.url, recall: got.recall, phase: got.phase, hold: got.hold, arrivals: got.arrivals, drawer: got.drawer }, { url: "/", recall: "HOOK-58", phase: "recalled", hold: "6", arrivals: 2, drawer: null }, path);
        await settle(page, problems, context);
      }
      const { page, context, problems } = await open(name, "/");
      await page.locator(".tag.arrive").nth(1).waitFor({ timeout: 8000 });
      for (const hash of ["#hold=%", "#hold=%E0%A4%A", "#hold=NOPE-1"]) {
        await page.evaluate((h) => { location.hash = h; }, hash);
        await page.waitForTimeout(400);
        const got = await look(page);
        assert.deepEqual({ url: got.url, hold: got.hold, arrivals: got.arrivals, drawer: got.drawer }, { url: "/", hold: "6", arrivals: 2, drawer: null }, hash);
      }
      await page.locator(".tag.flip").first().click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await page.keyboard.press("Escape");
      await settle(page, problems, context);
    });
  });
}
