import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { BASE, FOLDS, VIEWPORTS, counted, menu, open, phase, reload, rig, settle } from "./kit.mjs";

rig();

const GUARDED = await readFile(new URL("../examples/mail-77-outbox.sql", import.meta.url), "utf8");
const DECK = "When shared agent advice turns out wrong, Recall Notice reopens every approval built on it — and catches any agent that ignores the fix.";
const SIM = '#opts [data-act="simulate"]';

const replayState = (page) =>
  page.evaluate(() => ({
    url: location.pathname + location.search + location.hash,
    phase: document.body.dataset.phase,
    arrivals: document.querySelectorAll("#board .tag.arrive").length,
    hold: document.querySelector('#board [data-count="hold"]').textContent,
    pending: document.querySelector('#board [data-count="pending"]')?.textContent ?? null,
  }));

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
      await menu(page, "reset");
      assert.equal(await phase(page), "pre");
      assert.equal(await page.locator(".tag.arrive").count(), 0);
      await page.locator('[data-act="replay"]').click();
      assert.equal(await phase(page), "pre");
      await page.waitForFunction(() => document.body.dataset.phase === "recalled");
      await page.locator(".tag.arrive").first().waitFor({ timeout: 8000 });
      assert.equal(await page.locator(SIM).getAttribute("aria-pressed"), "true");
      await menu(page, "simulate");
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
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      assert.equal(copied, GUARDED);
      assert.equal(await drawer.locator("pre.guarded").innerText(), GUARDED.trimEnd(), "the transaction shown is not the one copied");
      assert.match(copied, /^BEGIN;\nSELECT pg_try_advisory_xact_lock\(7707, \$1\);\n-- [^\n]*false[^\n]*ROLLBACK[^\n]*\nSELECT ck_ts, ck_id\n/, "the lease must be its own first statement, with the false branch named");
      assert.equal(copied.match(/advisory/g).length, 1);
      assert.match(contract, /recorded run[\s\S]*verification #41/i);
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
        assert.match(await sum(), new RegExp(`= ${pre[4]} decisions`, "i"));
        assert.ok(await page.locator("#board .tally").isVisible());
        await menu(page, "simulate");
        await page.locator(".tag.arrive").first().waitFor();
        await page.waitForFunction(() => !document.querySelector('#board [data-count="pending"]'));
        assert.deepEqual(await read(), post, `${key} after Simulate`);
        assert.match(await sum(), new RegExp(`= ${post[4]} decisions`, "i"));
        await menu(page, "reset");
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
      await menu(page, "simulate");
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
      await menu(page, "simulate");
      await page.waitForFunction(() => document.body.dataset.phase === "recalled");
      await page.waitForFunction(() => document.querySelector('[data-act="simulate"]').disabled);
      await menu(page, "reset");
      release();
      await page.waitForTimeout(800);
      assert.ok(seen > 0);
      assert.equal(await phase(page), "pre");
      assert.equal(await page.locator(".tag.arrive").count(), 0);
      assert.equal(await page.locator(SIM).getAttribute("aria-pressed"), "false");
      assert.equal(await page.locator(SIM).isDisabled(), false);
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
      await menu(page, "simulate");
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
      const sum = await page.locator("#board [data-sum]").boundingBox();
      assert.ok(sum.y + sum.height <= vh, `ledger legend ends at ${sum.y + sum.height}, below the ${vh}px fold`);
      const tag = await page.locator(".tag.flip").first().boundingBox();
      assert.ok(tag.y < vh, `first hold tag starts at ${tag.y}, below the ${vh}px fold`);
      await settle(page, problems, context);
    });

    test("Reset shows the board before No. 002 and a green tag opens an approved receipt with a look ahead", async () => {
      const { page, context, problems } = await open(name, "/?state=pre");
      assert.equal((await page.locator("#board > .rowhead h2").innerText()).trim().toUpperCase(), "BEFORE RECALL NO. 002 · HOOK-58");
      assert.equal(await page.locator(".rec .hist").isVisible(), false);
      await page.locator(".rec > summary").click();
      assert.match(await page.locator(".rec .hist").innerText(), /No\. 001 \(v2, 12:23 UTC\) first held 4 decisions on the usage test alone/);
      assert.match(await page.locator(".notice .readby").innerText(), /24 agent decisions had read it by 13:00 UTC; 4 more, decided after the recall, join its sweep/);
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
      const sim = page.locator(SIM);
      assert.equal(await sim.isVisible(), false);
      await page.locator("#more").click();
      assert.match(await sim.innerText(), /simulate post-recall codex/i);
      const waits = page.locator("#board > .rowhead .arr-wait");
      const arrived = page.locator("#board > .rowhead .arr-in");
      await sim.click();
      await sim.waitFor({ state: "hidden" });
      await page.locator(".tag.arrive").first().waitFor();
      await page.waitForFunction(() => !document.querySelector('[data-act="simulate"]').disabled);
      await page.locator("#more").click();
      assert.match(await sim.innerText(), /hide post-recall runs/i);
      assert.equal(await waits.isVisible(), false);
      assert.match(await arrived.textContent(), /Both post-recall runs are shown on the rail below/);
      await sim.click();
      await page.waitForFunction(() => !document.querySelector(".tag.arrive"));
      assert.match(await sim.textContent(), /simulate post-recall codex/i);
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
      await page.locator('[data-act="arrive"]').first().click();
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
      assert.match(await page.locator(".dlabel").textContent(), /live/i);
      assert.match(await page.locator(SIM).textContent(), /run live/i);
      assert.equal(await page.locator('[data-act="arrive"]').count(), 0);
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
      await menu(page, "simulate");
      await page.waitForTimeout(500);
      assert.equal(posts.filter((x) => x.startsWith("simulate")).length, 1);
      problems.length = 0;
      await context.close();
    });

    test("replay state survives a receipt, the results page and a reload", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator(".tag.arrive").first().waitFor();
      const first = page.locator(".tag.flip").first();
      const visit = async () => {
        await first.click();
        await page.waitForFunction(() => document.body.dataset.open === "1");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.body.dataset.open === "0");
      };

      await menu(page, "simulate");
      await page.waitForFunction(() => !document.querySelector(".tag.arrive"));
      const recalled = await replayState(page);
      assert.deepEqual(recalled, { url: "/?state=recalled", phase: "recalled", arrivals: 0, hold: "4", pending: "2" });
      await visit();
      assert.deepEqual(await replayState(page), recalled);
      await first.click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await reload(page);
      assert.equal(await page.evaluate(() => document.body.dataset.open), "1");
      await page.keyboard.press("Escape");
      assert.deepEqual(await replayState(page), recalled, "a reload on an open receipt brought the post-recall runs back");

      await menu(page, "reset");
      const pre = await replayState(page);
      assert.deepEqual(pre, { url: "/?state=pre", phase: "pre", arrivals: 0, hold: "4", pending: "2" });
      await visit();
      assert.deepEqual(await replayState(page), pre);
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      await page.locator('.views a[href="/"]').click();
      await page.locator(".tag.flip").first().waitFor();
      assert.deepEqual(await replayState(page), pre, "returning from Results lost the replay state");
      await reload(page);
      assert.deepEqual(await replayState(page), pre, "a reload after Results reset the replay");

      await page.locator('[data-act="issue"]').click();
      await page.waitForFunction(() => document.body.dataset.phase === "recalled");
      await counted(page);
      await page.locator('[data-act="arrive"]').first().click();
      await page.locator(".tag.arrive").first().waitFor();
      await page.waitForFunction(() => !document.querySelector('#board [data-count="pending"]'));
      const arrived = await replayState(page);
      assert.deepEqual(arrived, { url: "/", phase: "recalled", arrivals: 2, hold: "6", pending: null });
      await visit();
      assert.deepEqual(await replayState(page), arrived);
      await settle(page, problems, context);
    });

    test("#hold=MAIL-77 opens one comparison: failing decision, recalled lesson, tested fix", async () => {
      const { page, context, problems } = await open(name, "/#hold=MAIL-77");
      await page.waitForFunction(() => document.body.dataset.open === "1");
      const drawer = page.locator("#drawer");
      assert.equal(await drawer.getAttribute("data-kind"), "compare");
      assert.equal(await page.evaluate(() => location.hash), "#hold=MAIL-77");
      const panels = drawer.locator(".cmp > .cp");
      assert.equal(await panels.count(), 3);
      assert.match(await panels.nth(0).innerText(), /failing decision[\s\S]*HOLD[\s\S]*Failed the YugabyteDB rerun[\s\S]*300\s*of 600 sends duplicated/i);
      assert.match(await panels.nth(1).innerText(), /lesson, recalled[\s\S]*Recall No\. 001[\s\S]*several relays may drain the same tenant[\s\S]*f6eec264 · read by the spared agent/i);
      assert.match(await panels.nth(2).innerText(), /tested fix[\s\S]*APPROVED[\s\S]*Passed the YugabyteDB rerun[\s\S]*0\s*duplicates of 600 sends/i);
      const stored = async (id) => (await (await fetch(`${BASE}/api/decisions/${id}`)).json()).candidate_sql.replace(/\s+$/, "");
      assert.equal(await panels.nth(0).locator("pre").innerText(), await stored("meko_t2_1"), "failing SQL is not the stored row");
      assert.equal(await panels.nth(2).locator("pre").innerText(), await stored("d3_postorig_claude"), "fix SQL is not the stored row");
      assert.match(await panels.nth(2).locator(".fine").innerText(), /recorded run, verification #41[\s\S]*ROLLBACK on false/i);
      const outs = await drawer.locator(".outs li").allInnerTexts();
      assert.equal(outs.length, 3);
      assert.match(outs[1], /Passed the YugabyteDB rerun\s*5\s*The SQL was rerun and passed/i);
      assert.match(outs[2], /No applicable test\s*1\s*Nothing was rerun, so this is not a pass/i);
      assert.match(await drawer.locator(".srcs").innerText(), /Replayed from the recorded AMP ledger[\s\S]*Nothing on this page runs live/);
      assert.match(await drawer.locator(".ck").innerText(), /recorded run 7 Dec 2026/i);
      const fit = await drawer.evaluate((d) => ({ sw: d.scrollWidth, cw: d.clientWidth, inner: d.querySelector(".cscroll").scrollWidth - d.querySelector(".cscroll").clientWidth }));
      assert.ok(fit.sw <= fit.cw && fit.inner <= 0, `comparison scrolls sideways: ${JSON.stringify(fit)}`);

      await drawer.locator('[data-copy="link"]').click();
      await drawer.locator('[data-copy="link"][data-done="1"]').waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `${BASE}/#hold=MAIL-77`);
      await drawer.locator('[data-copy="fix"]').click();
      await drawer.locator('[data-copy="fix"][data-done="1"]').waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), GUARDED);

      await drawer.locator('[data-card="d3_postorig_claude"]').click();
      await page.waitForFunction(() => document.querySelector("#drawer").dataset.kind === "receipt");
      assert.match(page.url(), /open=d3_postorig_claude$/);
      assert.match(await drawer.locator(".dhead .outcome").innerText(), /Passed the YugabyteDB rerun/i);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");

      await page.locator(".tag.arrive").first().waitFor();
      await page.locator("a.fixstrip").click();
      await page.waitForFunction(() => document.querySelector("#drawer").dataset.kind === "compare" && document.body.dataset.open === "1");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");
      assert.equal(page.url(), `${BASE}/`);
      assert.equal(await page.locator(".tag.arrive").count(), 2);

      await page.locator(".tag.flip").first().click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.match(await drawer.locator(".dhead .outcome").innerText(), /Failed the YugabyteDB rerun/i);
      await drawer.locator("a.cmplink").click();
      await page.waitForFunction(() => document.querySelector("#drawer").dataset.kind === "compare");
      assert.equal(await page.evaluate(() => location.hash), "#hold=MAIL-77");
      await page.keyboard.press("Escape");
      await settle(page, problems, context);
    });

    test("an untested decision's receipt says no applicable test, never a passed rerun", async () => {
      const { page, context, problems } = await open(name, "/?state=beat2");
      await page.locator(".tag.arrive").first().waitFor();
      const drawer = page.locator("#drawer");
      for (const [id, want, never] of [["meko_t1_1", /No applicable test/i, /Passed the YugabyteDB rerun/i], ["d3_postorig2_claude", /No applicable test · held at submission/i, /Passed the YugabyteDB rerun|The same rerun passed it/i], ["d3_pre_claude", /Passed the YugabyteDB rerun/i, /No applicable test/i]]) {
        await page.evaluate((x) => document.querySelector(`[data-card="${x}"]`).click(), id);
        await page.waitForFunction((x) => document.body.dataset.open === "1" && location.search.includes(x), id);
        assert.match(await drawer.locator(".dhead .outcome").innerText(), want, id);
        assert.doesNotMatch(await drawer.innerText(), never, id);
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.body.dataset.open === "0");
      }
      await settle(page, problems, context);
    });
  });
}

for (const name of Object.keys(FOLDS)) {
  describe(name, () => {
    test("Recorded, the change, the tally, Replay, the Meko evidence line and the first hold are all above the fold and tappable", async () => {
      const { page, context, problems } = await open(name, "/");
      await page.locator(".tag.arrive").first().waitFor();
      await page.waitForTimeout(700);
      const { width, height } = page.viewportSize();
      const must = { recorded: "#mode", proposition: "#deck p", change: "#board .notice .post h1", premise: "#board .notice .post .sub", evidence: "#board .ev", tally: "#board .tally", ledger: "#board .tallybox svg.lg", legend: "#board [data-sum]", replay: '[data-act="replay"]', menu: "#more", hold: "#board .tag.flip" };
      const boxes = {};
      for (const [key, sel] of Object.entries(must)) {
        const loc = page.locator(sel).first();
        assert.ok(await loc.isVisible(), `${key} is not visible`);
        const b = await loc.boundingBox();
        boxes[key] = b;
        assert.ok(b.y >= 0 && b.y + b.height <= height, `${key} spans ${Math.round(b.y)}–${Math.round(b.y + b.height)}, outside the ${height}px fold`);
        assert.ok(b.x >= 0 && b.x + b.width <= width, `${key} runs off the side`);
      }
      assert.match(await page.locator("#mode").innerText(), /Recorded AMP \+ Meko run · 7 Dec 2026/);
      assert.match(await page.locator("#board .ev").innerText(), /Meko memory[\s\S]*101b540d[\s\S]*f6eec264[\s\S]*f7dd5c4b/i);
      assert.deepEqual(await page.evaluate(() => ["hold", "kept", "submit"].map((k) => document.querySelector(`#board [data-count="${k}"]`).textContent)), ["6", "21", "1"]);
      assert.match(await page.locator("#board .tag.flip .face.hd").first().innerText(), /HOLD[\s\S]*MAIL-77[\s\S]*300\s*of 600 sends duplicated/i);
      for (const act of ["reset", "simulate"]) assert.equal(await page.locator(`#opts [data-act="${act}"]`).isVisible(), false, `${act} is on the first screen`);

      const small = await page.evaluate(() =>
        [...document.querySelectorAll("button, summary, [data-nav], a.fixstrip")]
          .map((el) => ({ el, r: el.getBoundingClientRect() }))
          .filter(({ el, r }) => r.width && r.height && r.top < innerHeight && getComputedStyle(el).visibility !== "hidden")
          .filter(({ r }) => r.width < 44 || r.height < 44)
          .map(({ el, r }) => `${el.className || el.tagName} ${Math.round(r.width)}×${Math.round(r.height)}`),
      );
      assert.deepEqual(small, [], "tap targets under 44 px above the fold");

      const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-card]")?.dataset.card, { x: boxes.hold.x + boxes.hold.width / 2, y: boxes.hold.y + boxes.hold.height / 2 });
      assert.equal(hit, await page.locator("#board .tag.flip").first().getAttribute("data-card"));
      await page.locator("#board .tag.flip").first().click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");

      await page.locator("#more").click();
      for (const act of ["reset", "simulate"]) {
        const b = await page.locator(`#opts [data-act="${act}"]`).boundingBox();
        assert.ok(b.height >= 44 && b.width >= 44 && b.x >= 0 && b.x + b.width <= width, `${act} menu item ${JSON.stringify(b)}`);
      }
      await page.keyboard.press("Escape");
      await page.locator("#opts").waitFor({ state: "hidden" });
      await settle(page, problems, context);
    });

    test("the comparison and the recalled board fit without sideways scroll, and reduced motion replays without animation", async () => {
      const { page, context, problems } = await open(name, "/?recall=PAGE-9#hold=AUDIT-88", { reducedMotion: "reduce" });
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.match(await page.locator("#drawer .chead h2").innerText(), /AUDIT-88/);
      assert.match(await page.locator("#drawer .cmp > .cp").nth(2).innerText(), /on AUDIT-94/);
      assert.equal(await page.evaluate(() => { const s = document.querySelector("#drawer .cscroll"); return s.scrollWidth - s.clientWidth; }), 0);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.body.dataset.open === "0");
      await page.evaluate(() => scrollTo(0, 0));
      await page.locator("#more").click();
      await page.locator("#opts").waitFor();
      const menuMotion = await page.evaluate(() => {
        const cs = getComputedStyle(document.querySelector("#opts"));
        return { open: document.querySelector("#opts").matches(":popover-open"), duration: Math.max(...cs.transitionDuration.split(",").map(parseFloat)), opacity: cs.opacity };
      });
      assert.deepEqual(menuMotion, { open: true, duration: 0, opacity: "1" }, "the open menu still animates under reduced motion");
      await page.keyboard.press("Escape");
      await page.locator("#opts").waitFor({ state: "hidden" });
      await page.locator('[data-act="replay"]').click();
      await page.waitForFunction(() => document.body.dataset.phase === "recalled");
      await counted(page);
      const motion = await page.evaluate(() => {
        const dur = (sel) => Math.max(...getComputedStyle(document.querySelector(sel)).transitionDuration.split(",").map(parseFloat));
        return { tin: dur("#board .tag.flip .tin"), cell: dur("#board .tallybox .lg .c.hold"), arc: dur("#board .tallybox .lg .arc"), strip: dur("#board .fixstrip"), hold: document.querySelector('#board [data-count="hold"]').textContent, counting: !!document.querySelector("#board .tally[data-counting]") };
      });
      assert.deepEqual(motion, { tin: 0, cell: 0, arc: 0, strip: 0, hold: "8", counting: false });
      await page.locator(".tag.arrive").first().waitFor({ timeout: 8000 });
      await settle(page, problems, context);
    });

    test("a held tag announces the verdict it shows, and the receipts link in Recall record is a full tap target", async () => {
      const { page, context, problems } = await open(name, "/?state=pre");
      const tag = page.locator("#board .tag.flip").first();
      assert.match(await tag.locator(".face.ok .state").innerText(), /approved/i);
      assert.equal(await tag.getAttribute("aria-label"), "MAIL-77, Claude Code, approved: open trace");
      await page.locator('[data-act="issue"]').click();
      await page.waitForFunction(() => document.body.dataset.phase === "recalled");
      assert.equal(await tag.getAttribute("aria-label"), "MAIL-77, Claude Code, on hold: open trace");
      await counted(page);
      await menu(page, "reset");
      assert.equal(await tag.getAttribute("aria-label"), "MAIL-77, Claude Code, approved: open trace");
      await page.locator(".rec > summary").click();
      const link = await page.locator(".rec .note a").boundingBox();
      assert.ok(link.height >= 44 && link.width >= 44, `See the receipts is ${Math.round(link.width)}×${Math.round(link.height)}`);
      await settle(page, problems, context);
    });
  });
}

describe("tag faces and receipt scrollers", () => {
  for (const width of [390, 1280, 1440]) {
    test(`PAGE-9's passing AUDIT-94 tags keep every line inside the tag face at ${width} px`, async () => {
      const { page, context, problems } = await open("desktop 1440", "/?recall=PAGE-9&state=beat2", { viewport: { width, height: 844 }, deviceScaleFactor: 1 });
      await page.locator(".tag.arrive").nth(1).waitFor({ timeout: 8000 });
      await page.waitForTimeout(700);
      const faces = await page.evaluate(() =>
        [...document.querySelectorAll("#board .tag.arrive .face.ok")].map((face) => {
          const f = face.getBoundingClientRect();
          const foot = face.querySelector(".okfoot");
          return { foot: foot.textContent.trim(), spill: Math.max(...[...face.children].map((c) => c.getBoundingClientRect().bottom)) - f.bottom, footSpill: foot.getBoundingClientRect().bottom - f.bottom };
        }),
      );
      assert.equal(faces.length, 2);
      for (const f of faces) {
        assert.equal(f.foot, "Passed the same rerun on YugabyteDB.");
        assert.ok(f.footSpill <= 0.5 && f.spill <= 0.5, `at ${width} px the tag clips its content by ${f.spill.toFixed(2)} px (result line by ${f.footSpill.toFixed(2)} px)`);
      }
      const clipped = await page.evaluate(() =>
        [...document.querySelectorAll("#board .tag .face")].flatMap((face) => {
          const edge = face.getBoundingClientRect().bottom;
          let bottom = Math.max(-Infinity, ...[...face.querySelectorAll("svg")].map((svg) => svg.getBoundingClientRect().bottom));
          const walker = document.createTreeWalker(face, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!n.textContent.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(n);
            for (const rect of range.getClientRects()) bottom = Math.max(bottom, rect.bottom);
          }
          return bottom - edge > 0.5 ? [`${face.closest(".tag").dataset.card} ${face.className} +${(bottom - edge).toFixed(1)}px`] : [];
        }),
      );
      assert.deepEqual(clipped, [], `tag faces clip text or charts at ${width} px`);
      await settle(page, problems, context);
    });
  }

  test("no receipt scrolls sideways inside its own scroller at 390×844", async () => {
    const wide = [];
    for (const key of ["HOOK-58", "PAGE-9"]) {
      const { page, context, problems } = await open("phone 390×844", `/?recall=${key}&state=beat2`);
      await page.locator(".tag.arrive").nth(1).waitFor({ timeout: 8000 });
      const ids = await page.evaluate(() => [...new Set([...document.querySelectorAll("#board [data-card]")].map((el) => el.dataset.card))]);
      for (const id of ids) {
        await page.evaluate((x) => document.querySelector(`#board [data-card="${x}"]`).click(), id);
        await page.waitForFunction((x) => document.body.dataset.open === "1" && location.search.includes(encodeURIComponent(x)), id);
        const over = await page.evaluate(() => {
          const d = document.querySelector("#drawer");
          const sc = d.querySelector(".dscroll");
          return Math.max(sc.scrollWidth - sc.clientWidth, d.scrollWidth - d.clientWidth);
        });
        if (over > 0) wide.push(`${id} +${over}px`);
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.body.dataset.open === "0");
      }
      assert.equal(ids.length, key === "HOOK-58" ? 28 : 10);
      await settle(page, problems, context);
    }
    assert.deepEqual(wide, []);
  });
});
