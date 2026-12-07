import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, devices } from "playwright";
import { readFile } from "node:fs/promises";
import { startServer } from "./server.mjs";

const PORT = Number(process.env.E2E_PORT || 8799);
const KIND = process.env.E2E_SERVER || "fastapi";
const BASE = `http://127.0.0.1:${PORT}`;
const VIEWPORTS = {
  "desktop 1440": { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  "iPhone 13": { ...devices["iPhone 13"], defaultBrowserType: undefined },
};

let server;
let browser;

before(async () => {
  server = await startServer({ port: PORT, kind: KIND });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.stop();
});

async function open(name, path, { setup } = {}) {
  const context = await browser.newContext({ ...VIEWPORTS[name], permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  if (setup) await setup(page);
  const problems = [];
  page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => problems.push(`failed: ${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => r.status() >= 400 && problems.push(`${r.status()}: ${r.url()}`));
  await page.goto(BASE + path);
  await page.waitForSelector('body[data-ready="1"]');
  return { page, context, problems };
}

const phase = (page) => page.evaluate(() => document.body.dataset.phase);
const GUARDED = await readFile(new URL("../examples/mail-77-outbox.sql", import.meta.url), "utf8");
const DECK = "When shared agent advice turns out wrong, Recall Notice reopens every approval built on it — and catches any agent that ignores the fix.";
const counted = (page) => page.waitForFunction(() => !document.querySelector("#board .tally[data-counting]"));
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

async function settle(page, problems, context) {
  await page.waitForTimeout(300);
  assert.equal(await overflow(page), 0, "page scrolls sideways");
  assert.deepEqual(problems, []);
  await context.close();
}

for (const name of Object.keys(VIEWPORTS)) {
  describe(name, () => {
    test("HOOK-58 opens recalled, holds tags and brings in the post-recall agent", async () => {
      const { page, context, problems } = await open(name, "/");
      assert.equal(await phase(page), "recalled");
      await page.locator(".notice h1").filter({ hasText: "HOOK-58 recalled" }).waitFor();
      assert.ok((await page.locator(".tag.flip").count()) > 0);
      await page.locator(".tag.arrive").first().waitFor();
      const arrivals = await page.locator(".tag.arrive").allInnerTexts();
      assert.ok(arrivals.some((x) => /0\.996|0\.968/.test(x)), "arrival tags show the exact rerank");
      assert.match(await page.locator("#mode").innerText(), /Recorded AMP \+ Meko run · 7 Dec 2026/i);
      await settle(page, problems, context);
    });

    test("switching to PAGE-9 reissues that recall and back again", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await page.waitForURL(/recall=PAGE-9/);
      await page.locator(".notice h1").filter({ hasText: "PAGE-9 recalled" }).waitFor();
      await page.waitForFunction(() => document.body.dataset.phase === "recalled");
      await page.locator(".tag.arrive").first().waitFor();
      assert.match(await page.locator(".tag.flip").first().innerText(), /50,676|rows/i);
      await page.locator("[data-recall]").filter({ hasText: "HOOK-58" }).click();
      await page.locator(".notice h1").filter({ hasText: "HOOK-58 recalled" }).waitFor();
      assert.equal(await page.locator('[data-recall][aria-pressed="true"]').filter({ hasText: "HOOK-58" }).count(), 1);
      await settle(page, problems, context);
    });

    test("Reset and Replay walk pre → recalled → agent arrives", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator(".tag.arrive").first().waitFor();
      await page.locator('[data-act="reset"]').click();
      assert.equal(await phase(page), "pre");
      assert.equal(await page.locator(".tag.arrive").count(), 0);
      await page.locator('[data-act="replay"]').click();
      assert.equal(await phase(page), "pre");
      await page.waitForFunction(() => document.body.dataset.phase === "recalled");
      await page.locator(".tag.arrive").first().waitFor({ timeout: 8000 });
      assert.equal(await page.locator('[data-act="simulate"]').getAttribute("aria-pressed"), "true");
      await page.locator('[data-act="simulate"]').click();
      await page.waitForFunction(() => !document.querySelector(".tag.arrive"));
      await settle(page, problems, context);
    });

    test("a held tag opens its five-step receipt and copies the tested candidate SQL", async () => {
      const { page, context, problems } = await open(name, "/?state=recalled");
      const tag = page.locator(".tag.flip").first();
      const id = await tag.getAttribute("data-card");
      await tag.click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.match(page.url(), new RegExp(`open=${encodeURIComponent(id)}`));
      const drawer = page.locator("#drawer");
      assert.equal(await drawer.locator(".steps time").count(), 5);
      assert.match(await drawer.innerText(), /UTC/);
      const fixId = await drawer.locator(".fixrow code").first().innerText();
      const fix = await (await fetch(`${BASE}/api/decisions/${encodeURIComponent(fixId)}`)).json();
      assert.equal((await drawer.locator('[data-copy="fix"]').innerText()).trim().toLowerCase(), "copy guarded transaction");
      const contract = await drawer.locator("p.contract").innerText();
      for (const s of ["BEGIN", "pg_try_advisory_xact_lock(7707, tenant)", "ROLLBACK", "COMMIT"]) assert.ok(contract.includes(s), `contract missing ${s}`);
      assert.match(await drawer.locator("p.plain").innerText(), /^Plain English: .*300 of 600 emails twice/i);
      assert.match(await drawer.innerText(), /Batch-count schematic/i);
      assert.doesNotMatch(await drawer.locator(".trace svg").first().innerHTML(), />\d+s</);
      await drawer.locator('[data-copy="fix"]').click();
      await drawer.locator('[data-copy="fix"][data-done="1"]').waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), GUARDED);
      await drawer.locator('[data-copy="raw"]').click();
      await drawer.locator('[data-copy="raw"][data-done="1"]').waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), fix.candidate_sql.trim() + "\n");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");
      assert.doesNotMatch(page.url(), /open=/);
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.card), id);
      await settle(page, problems, context);
    });

    test("/results shows the recorded Day-4 numbers", async () => {
      const { page, context, problems } = await open(name, "/results");
      await page.locator("#results .sec").first().waitFor();
      const text = await page.locator("#results").innerText();
      for (const n of ["21.4%", "80%", "100%", "50,676", "501", "0.996", "0.968", "8%", "20%", "191.1", "96.9", "340", "500–501 rows · 1–2 req", "6 fail · 9 pass · 13 not applicable", "Self-learning loop", "PAGE-9 10/38", "3 recalls in AMP · 2 verified on YugabyteDB", "Score up · stale rank 0", "7cb956c3", "+0.006 (mid → mid)", "window share", "21.4% (6/28 swept; 25.0%, 6/24 pre-recall)", "01 · Conversations"]) assert.ok(text.toLowerCase().includes(n.toLowerCase()), `missing ${n}`);
      assert.equal(await page.locator("#deck").isVisible(), false);
      const waffle = page.locator(".pcard").first().locator(".dots").first();
      assert.deepEqual([await waffle.locator("i.y").count(), await waffle.locator("i.pass").count(), await waffle.locator("i.na").count()], [6, 9, 13]);
      assert.equal(await page.locator(".views a[aria-current]").innerText(), await page.locator('.views a[href="/results"]').innerText());
      await page.locator('.views a[href="/"]').click();
      await page.waitForURL(`${BASE}/`);
      await page.locator(".tag.flip").first().waitFor();
      await settle(page, problems, context);
    });

    test("the hero tally reconciles to each sweep before, during and after the arrivals", async () => {
      const want = { "HOOK-58": [[4, 2, 21, 1, 28], [6, 0, 21, 1, 28]], "PAGE-9": [[8, 2, 0, 0, 10], [8, 0, 2, 0, 10]] };
      for (const [key, [pre, post]] of Object.entries(want)) {
        const { page, context, problems } = await open(name, `/?recall=${key}&state=pre`);
        const read = () => page.evaluate(() => {
          const n = (k) => Number(document.querySelector(`#board [data-count="${k}"]`)?.textContent ?? 0);
          return [n("hold"), n("pending"), n("kept"), n("submit"), Number(document.querySelector("#board .tally").dataset.total)];
        });
        const sum = () => page.locator("#board [data-sum]").innerText();
        assert.equal(await phase(page), "pre");
        assert.deepEqual(await read(), pre, `${key} reset`);
        await page.locator('[data-act="issue"]').click();
        await page.waitForFunction(() => document.body.dataset.phase === "recalled");
        await counted(page);
        assert.deepEqual(await read(), pre, `${key} recalled before Simulate`);
        assert.match(await sum(), new RegExp(`= ${pre[4]} decisions`));
        assert.ok(await page.locator("#board .tally").isVisible());
        await page.locator('[data-act="simulate"]').click();
        await page.locator(".tag.arrive").first().waitFor();
        await page.waitForFunction(() => !document.querySelector('#board [data-count="pending"]'));
        assert.deepEqual(await read(), post, `${key} after Simulate`);
        assert.match(await sum(), new RegExp(`= ${post[4]} decisions`));
        await page.locator('[data-act="reset"]').click();
        assert.deepEqual(await read(), pre, `${key} after Reset`);
        await settle(page, problems, context);
      }
    });

    test("the three disputed drawers name their revisions and verdict history", async () => {
      const { page, context, problems } = await open(name, "/?state=recalled");
      const drawer = page.locator("#drawer");
      const openTrace = async (id) => {
        await page.evaluate((x) => document.querySelector(`[data-card="${x}"]`).click(), id);
        await page.waitForFunction((x) => document.body.dataset.open === "1" && location.search.includes(x), id);
        const t = await drawer.innerText();
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.body.dataset.open === "0");
        return t;
      };
      for (const id of ["d3_pre_codex", "d3_presilent_codex"]) {
        const t = await openTrace(id);
        assert.match(t, /reject → approve/);
        assert.match(t, /Ended approved/);
        assert.match(t, /Source conflict/);
        assert.doesNotMatch(t, /It stays approved/);
      }
      const held = await openTrace("d3_postorig2_claude");
      assert.match(held, /after No\. 001 · HOOK-58 v2 and before No\. 002 · HOOK-58 v3/);
      assert.match(await page.locator(".minicap").innerText(), /held at submission, after No\. 001 \(v2\) and before No\. 002 \(v3\)/i);
      await page.locator('[data-act="simulate"]').click();
      await page.locator('.tag.arrive[data-card="d3_postorig_codex"]').waitFor();
      assert.match(await page.locator('.tag.arrive[data-card="d3_postorig_codex"]').innerText(), /After No\. 001 · v2/i);
      const late = await openTrace("d3_postorig_codex");
      assert.match(late, /Decided after No\. 001 · HOOK-58 v2/i);
      assert.match(late, /held 7 Dec · 13:04:04 UTC by No\. 002 · HOOK-58 v3/);
      const early = await openTrace("meko_t2_1");
      assert.match(early, /first held 7 Dec · 12:42:35 UTC by No\. 001 · HOOK-58 v2/);
      await settle(page, problems, context);
    });

    test("Reset wins over a replay response that lands late", async () => {
      let release;
      const gate = new Promise((r) => (release = r));
      let seen = 0;
      const { page, context, problems } = await open(name, "/?state=pre", {
        setup: (p) =>
          p.route("**/api/simulate-post-recall", async (route) => {
            seen++;
            const res = await route.fetch();
            await gate;
            await route.fulfill({ response: res });
          }),
      });
      await page.locator('[data-act="simulate"]').click();
      await page.waitForFunction(() => document.body.dataset.phase === "recalled");
      await page.waitForFunction(() => document.querySelector('[data-act="simulate"]').disabled);
      await page.locator('[data-act="reset"]').click({ force: true });
      release();
      await page.waitForTimeout(800);
      assert.ok(seen > 0);
      assert.equal(await phase(page), "pre");
      assert.equal(await page.locator(".tag.arrive").count(), 0);
      assert.equal(await page.locator('[data-act="simulate"]').getAttribute("aria-pressed"), "false");
      assert.equal(await page.locator('[data-act="simulate"]').isDisabled(), false);
      assert.equal(await page.locator('#board [data-count="pending"]').textContent(), "2");
      await settle(page, problems, context);
    });

    test("a replay response that lands after a recall switch never reaches the new board", async () => {
      let release;
      const gate = new Promise((r) => (release = r));
      const { page, context, problems } = await open(name, "/?state=pre", {
        setup: (p) =>
          p.route("**/api/simulate-post-recall", async (route) => {
            const body = route.request().postDataJSON();
            const res = await route.fetch();
            if (body.ticket === "MAIL-77") await gate;
            await route.fulfill({ response: res });
          }),
      });
      await page.locator('[data-act="simulate"]').click();
      await page.waitForFunction(() => document.querySelector('[data-act="simulate"]').disabled);
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await page.locator(".notice .post h1").filter({ hasText: "PAGE-9" }).waitFor();
      release();
      await page.locator(".tag.arrive").first().waitFor({ timeout: 8000 });
      await page.waitForTimeout(500);
      assert.equal(await page.locator('.tag.arrive[data-card^="d3_"]').count(), 0);
      assert.equal(await page.locator('.tag.arrive[data-card^="audit-94"]').count(), 2);
      await settle(page, problems, context);
    });

    test("the first screen states the product above the controls and gets to the holds fast", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator(".tag.arrive").first().waitFor();
      const deck = page.locator("#deck");
      assert.equal((await deck.innerText()).trim(), DECK);
      const [d, c, bar] = await Promise.all([deck.boundingBox(), page.locator("#ctl").boundingBox(), page.locator("header.bar").boundingBox()]);
      assert.ok(d.y >= bar.y + bar.height - 1 && d.y + d.height <= c.y + 1, "deck sits between the top bar and the controls");
      assert.doesNotMatch(await page.locator(".kicker").innerText(), /fixes what was already approved|reopens every approval/);
      const vh = page.viewportSize().height;
      const tally = await page.locator("#board .tally").boundingBox();
      assert.ok(tally.y + tally.height <= vh, `tally ends at ${tally.y + tally.height}, below the ${vh}px fold`);
      const tag = await page.locator(".tag.flip").first().boundingBox();
      assert.ok(tag.y < (name === "iPhone 13" ? 1000 : 900), `first hold tag starts at ${tag.y}`);
      await settle(page, problems, context);
    });

    test("Reset shows the board before No. 002 and a green tag opens an approved receipt with a look ahead", async () => {
      const { page, context, problems } = await open(name, "/?state=pre");
      assert.equal((await page.locator("#board > .rowhead h2").innerText()).trim().toUpperCase(), "BEFORE RECALL NO. 002 · HOOK-58");
      assert.match(await page.locator(".notice .hist").innerText(), /No\. 001 \(v2, 12:23 UTC\) first held 4 decisions on the usage test alone/);
      assert.match(await page.locator(".notice .pre .sub").innerText(), /24 agent decisions had read it by 13:00 UTC; 4 more, decided after the recall, join its sweep/);
      assert.equal(await page.locator(".mtag.later").count(), 4);
      const tag = page.locator(".tag.flip").first();
      assert.match(await tag.locator(".face.ok .state").innerText(), /approved/i);
      await tag.click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      const drawer = page.locator("#drawer");
      assert.match(await drawer.locator(".state").innerText(), /approved/i);
      assert.match(await drawer.locator(".phase").innerText(), /before recall no\. 002/i);
      assert.match(await drawer.innerText(), /What happened when recalled →/i);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");
      await settle(page, problems, context);
    });

    test("Simulate names what it will do and the rail copy follows the arrivals", async () => {
      const { page, context, problems } = await open(name, "/?state=pre");
      const sim = page.locator('[data-act="simulate"]');
      assert.match(await sim.innerText(), /simulate post-recall codex/i);
      const waits = page.locator("#board > .rowhead .arr-wait");
      const arrived = page.locator("#board > .rowhead .arr-in");
      await sim.click();
      await page.locator(".tag.arrive").first().waitFor();
      await page.waitForFunction(() => !document.querySelector('[data-act="simulate"]').disabled);
      assert.match(await sim.innerText(), /hide post-recall runs/i);
      assert.equal(await waits.isVisible(), false);
      assert.match(await arrived.innerText(), /Both post-recall runs are shown on the rail below/);
      await sim.click();
      await page.waitForFunction(() => !document.querySelector(".tag.arrive"));
      assert.match(await sim.innerText(), /simulate post-recall codex/i);
      assert.equal(await arrived.isVisible(), false);
      await settle(page, problems, context);
    });

    test("the hero hold count never runs ahead of the flipping tags", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator(".tag.arrive").first().waitFor();
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      const samples = [];
      for (let k = 0; k < 45; k++) {
        samples.push(await page.evaluate(() => {
          if (document.body.dataset.phase !== "recalled" || !document.querySelector("#board .notice .post h1")?.textContent.startsWith("PAGE-9")) return null;
          const flipped = [...document.querySelectorAll("#board .tag.flip .tin")].filter((t) => new DOMMatrixReadOnly(getComputedStyle(t).transform).m11 < 0).length;
          const tally = document.querySelector("#board .tally");
          return { hold: Number(tally.querySelector('[data-count="hold"]').textContent), flipped, sum: getComputedStyle(tally.parentElement.querySelector(".sum")).opacity };
        }));
        await page.waitForTimeout(50);
      }
      const seen = samples.filter(Boolean);
      assert.ok(seen.some((x) => x.hold > 0 && x.hold < 8), "the count climbs with the flips");
      for (const x of seen) assert.ok(x.hold <= x.flipped + 1, `tally ${x.hold} ahead of ${x.flipped} flipped tags`);
      await counted(page);
      assert.equal(await page.locator('#board [data-count="hold"]').textContent(), "8");
      await settle(page, problems, context);
    });

    test("the receipt drawer keeps keyboard focus inside and the board inert", async () => {
      const { page, context, problems } = await open(name, "/?state=recalled");
      const tag = page.locator(".tag.flip").first();
      await tag.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.body.dataset.open === "1");
      for (const sel of ["header.bar", "#ctl", "#board", "#deck"]) assert.equal(await page.locator(sel).getAttribute("inert"), "", `${sel} not inert`);
      for (const key of ["Tab", "Tab", "Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"]) {
        await page.keyboard.press(key);
        assert.ok(await page.evaluate(() => document.querySelector("#drawer").contains(document.activeElement)), `${key} left the drawer`);
      }
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");
      assert.equal(await page.locator("#board").getAttribute("inert"), null);
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.card), await tag.getAttribute("data-card"));
      await settle(page, problems, context);
    });

    test("arrival and held-at-submission drawers neither scroll sideways nor tuck the flag under the close button", async () => {
      const { page, context, problems } = await open(name, "/?state=recalled");
      await page.locator('[data-act="simulate"]').click();
      await page.locator('.tag.arrive[data-card="d3_postorig_codex"]').waitFor();
      for (const id of ["d3_postorig_codex", "d3_postorig2_claude"]) {
        await page.evaluate((x) => document.querySelector(`[data-card="${x}"]`).click(), id);
        await page.waitForFunction(() => document.body.dataset.open === "1");
        await page.waitForTimeout(500);
        const m = await page.evaluate(() => {
          const d = document.querySelector("#drawer");
          const box = (el) => el.getBoundingClientRect().toJSON();
          return { sw: d.scrollWidth, cw: d.clientWidth, flag: box(d.querySelector(".flag")), close: box(d.querySelector(".close")) };
        });
        assert.ok(m.sw <= m.cw, `${id}: drawer scrollWidth ${m.sw} > clientWidth ${m.cw}`);
        const overlap = m.flag.left < m.close.right && m.close.left < m.flag.right && m.flag.top < m.close.bottom && m.close.top < m.flag.bottom;
        assert.ok(!overlap, `${id}: close button overlaps the flag`);
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.body.dataset.open === "0");
      }
      await settle(page, problems, context);
    });

    test("live mode starts no agent and issues no recall until a click", async () => {
      const posts = [];
      const { page, context, problems } = await open(name, "/", {
        setup: async (p) => {
          for (const path of ["**/api/board", "**/api/results"]) {
            await p.route(path, async (route) => {
              const res = await route.fetch();
              const body = await res.json();
              await route.fulfill({ response: res, json: { ...body, mode: "live" } });
            });
          }
          await p.route("**/api/simulate-post-recall", (route) => {
            posts.push(`simulate ${route.request().postData()}`);
            return route.fulfill({ status: 503, json: { detail: "blocked in test" } });
          });
          await p.route("**/api/recalls", (route) => {
            if (route.request().method() === "POST") posts.push(`recall ${route.request().postData()}`);
            return route.fulfill({ status: 503, json: { detail: "blocked in test" } });
          });
        },
      });
      assert.match(await page.locator("#mode").innerText(), /Live AMP \+ Meko/);
      assert.match(await page.locator(".dlabel").innerText(), /live/i);
      assert.match(await page.locator('[data-act="simulate"]').innerText(), /run live/i);
      await page.waitForTimeout(5000);
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await page.locator(".notice .post h1").filter({ hasText: "PAGE-9" }).waitFor();
      await page.waitForTimeout(4500);
      await page.locator("[data-recall]").filter({ hasText: "HOOK-58" }).click();
      await page.waitForTimeout(1000);
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      await page.waitForTimeout(4500);
      await page.goto(`${BASE}/results`);
      await page.waitForSelector('body[data-ready="1"]');
      await page.waitForTimeout(4500);
      assert.deepEqual(posts, []);
      assert.equal(await page.locator(".tag.arrive").count(), 0);
      await page.goto(`${BASE}/`);
      await page.waitForSelector('body[data-ready="1"]');
      await page.locator('[data-act="simulate"]').click();
      await page.waitForTimeout(500);
      assert.equal(posts.filter((x) => x.startsWith("simulate")).length, 1);
      problems.length = 0;
      await context.close();
    });
  });
}
