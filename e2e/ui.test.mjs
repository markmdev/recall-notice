import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { BASE, FOLDS, VIEWPORTS, open, reload, rig, settle } from "./kit.mjs";

rig();

const GUARDED = await readFile(new URL("../examples/mail-77-outbox.sql", import.meta.url), "utf8");
const DECK = "When shared agent advice turns out wrong, Recall Notice reopens every approval built on it — and catches any agent that ignores the fix.";
const HOLDS = { "HOOK-58": 6, "PAGE-9": 8 };
const squash = (s) => s.replace(/\s+/g, " ").trim();
const decision = async (id) => (await fetch(`${BASE}/api/decisions/${encodeURIComponent(id)}`)).json();
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n) => String(n).padStart(2, "0");
const stamp = (iso) => {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} · ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} UTC`;
};
const TOOLS = { claude_code: "Claude Code", codex: "Codex" };
const STATE = { approve: /^approved$/i, hold: /^hold$/i, reject: /^rejected$/i };
const tally = (page) => page.evaluate(() => ["hold", "kept", "submit"].map((k) => Number(document.querySelector(`#board [data-count="${k}"]`)?.textContent ?? 0)).concat(Number(document.querySelector("#board .tally").dataset.total)));

async function closeDrawer(page) {
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.body.dataset.open === "0");
}

for (const name of Object.keys(VIEWPORTS)) {
  describe(name, () => {
    test("the board opens with every hold already on the rail and nothing staged, queued or replayed", async () => {
      const posts = [];
      const { page, context, problems } = await open(name, "/", { setup: (p) => p.on("request", (r) => r.method() !== "GET" && posts.push(`${r.method()} ${r.url()}`)) });
      await page.locator(".notice h1").filter({ hasText: "HOOK-58 recalled" }).waitFor();
      assert.equal(await page.locator("#board .rails .tag").count(), 6);
      assert.deepEqual(await page.locator("#board .rails .tag.late").evaluateAll((els) => els.map((e) => e.dataset.card)), ["d3_postorig_codex", "d3_postorig2_codex"]);
      const flags = (await page.locator("#board .rails .tag .flag").allTextContents()).map(squash);
      assert.deepEqual(flags.map((f) => f.replace(/ ?UTC$/, "")), ["Before No. 0012 Dec · 20:27:10", "Before No. 0012 Dec · 20:27:13", "Before No. 0012 Dec · 20:28:07", "Before No. 0012 Dec · 20:28:08", "After No. 0017 Dec · 12:24:31", "After No. 0017 Dec · 12:26:10"]);
      const late = await page.locator("#board .rails .tag.late").allInnerTexts();
      assert.ok(late.every((x) => /read corrected v2/i.test(x)) && late.some((x) => /0\.996/.test(x)) && late.some((x) => /0\.968/.test(x)), "the two later Codex holds show the corrected read and its exact rerank");
      assert.deepEqual(await tally(page), [6, 21, 1, 28]);
      for (const gone of [".ghost", "[data-act]", "[data-arrival]", "#more", ".tag.flip", ".tag.arrive"]) assert.equal(await page.locator(gone).count(), 0, `${gone} is still on the page`);
      assert.doesNotMatch(await page.locator("#board").innerText(), /to arrive|bring it in/i);
      assert.equal(await page.locator("#ctl button:not(.rtab)").count(), 0, "the recorded board has controls beyond the recall tabs");
      assert.match(await page.locator("#mode").innerText(), /Recorded AMP \+ Meko run · 7 Dec 2026/i);
      await page.waitForTimeout(2500);
      assert.equal(await page.locator("#board .rails .tag").count(), 6);
      assert.deepEqual(posts, [], "the recorded board wrote to the API");
      await settle(page, problems, context);
    });

    test("each recall tab shows its own change and its own holds", async () => {
      const { page, context, problems } = await open(name, "/");
      assert.match(squash(await page.locator(".notice h1").innerText()), /^HOOK-58 recalled: one lease class per relay type \(webhook 7701, email 7707\)\.$/);
      assert.match(await page.locator(".notice .sub").innerText(), /The email and webhook relays drain the same tenants, so one shared lease class makes them turn each other away\./);
      assert.doesNotMatch(await page.locator(".notice").innerText(), /PLAT-204|relays now compete/i);
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await page.waitForURL(/recall=PAGE-9/);
      await page.locator(".notice h1").filter({ hasText: "PAGE-9 recalled: a 500-row page now scans 50,676 rows." }).waitFor();
      assert.equal(await page.locator("#board .rails .tag").count(), 8);
      assert.equal(await page.locator("#board .rails .tag.late").count(), 0);
      assert.match(await page.locator("#board .rails .tag").first().innerText(), /Before No\. 003[\s\S]*50,676/i);
      assert.deepEqual(await tally(page), [8, 2, 0, 10]);
      assert.equal(await page.locator("#board .mtag").count(), 2);
      await page.locator("[data-recall]").filter({ hasText: "HOOK-58" }).click();
      await page.locator(".notice h1").filter({ hasText: "HOOK-58 recalled" }).waitFor();
      assert.equal(await page.locator('[data-recall][aria-pressed="true"]').filter({ hasText: "HOOK-58" }).count(), 1);
      assert.equal(page.url(), `${BASE}/`);
      await settle(page, problems, context);
    });

    test("a held tag opens its five-step receipt and copies the tested candidate SQL", async () => {
      const { page, context, problems } = await open(name, "/");
      const tag = page.locator("#board .rails .tag").first();
      const id = await tag.getAttribute("data-card");
      await tag.click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.match(page.url(), new RegExp(`open=${encodeURIComponent(id)}`));
      const drawer = page.locator("#drawer");
      assert.equal(await drawer.locator(".steps time").count(), 5);
      assert.match(await drawer.innerText(), /UTC/);
      const fixId = await drawer.locator(".fixrow code").first().innerText();
      const fix = await decision(fixId);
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
      assert.equal(await drawer.locator('a[href*="/pull/"]').count(), 0);
      await closeDrawer(page);
      assert.doesNotMatch(page.url(), /open=/);
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.card), id);
      await settle(page, problems, context);
    });

    test("every one of the 14 held receipts opens a comparison of itself, never of another run", async () => {
      let seen = 0;
      for (const [key, holds] of Object.entries(HOLDS)) {
        const { page, context, problems } = await open(name, `/?recall=${key}`);
        const drawer = page.locator("#drawer");
        const ids = await page.locator("#board .rails .tag").evaluateAll((els) => els.map((e) => e.dataset.card));
        assert.equal(ids.length, holds);
        const recallId = Number(await page.locator('[data-recall][aria-pressed="true"]').getAttribute("data-recall"));
        for (const id of ids) {
          const stored = await decision(id);
          const receipt = stored.reruns.find((r) => r.recall_id === recallId);
          const onTag = squash(await page.locator(`#board .rails .tag[data-card="${id}"] .big`).innerText()).toLowerCase();
          await page.evaluate((x) => document.querySelector(`#board .rails .tag[data-card="${x}"]`).click(), id);
          await page.waitForFunction((x) => document.body.dataset.open === "1" && new URLSearchParams(location.search).get("open") === x, id);
          assert.match(await drawer.locator("a.cmplink").innerText(), /compare this hold with the tested fix/i);
          await drawer.locator("a.cmplink").click();
          await page.waitForFunction(() => document.querySelector("#drawer").dataset.kind === "compare");
          assert.equal(decodeURIComponent(await page.evaluate(() => location.hash)), `#hold=${id}`, `${id} opened another comparison`);
          const fail = drawer.locator(".cmp > .cp.fail");
          const panel = squash(await fail.innerText());
          assert.match(panel, /this failing decision/i, id);
          assert.equal(squash(await fail.locator(".cph .who").innerText()), `${TOOLS[stored.card.tool]} · ${stamp(stored.card.decided_at)}`, `${id} shows another decision's time`);
          assert.ok(panel.includes(`verification #${receipt.verification_id}`), `${id} compares verification ${panel.match(/verification #\d+/)}, its receipt is #${receipt.verification_id}`);
          assert.equal(await fail.locator("pre").innerText(), stored.candidate_sql.replace(/\s+$/, ""), `${id} compares another decision's SQL`);
          assert.equal(await fail.locator("button[data-card]").getAttribute("data-card"), id);
          const big = squash(await fail.locator(".big").innerText()).toLowerCase();
          assert.equal(big.match(/^[\d,]+/)[0], onTag.match(/^[\d,]+/)[0], `${id}: tag says ${onTag}, its comparison says ${big}`);
          assert.equal(/read the corrected/i.test(panel), stored.card.after_recall, `${id} stale-versus-corrected read`);
          assert.match(await drawer.locator(".ck").innerText(), /this hold, start to finish/i);
          await fail.locator("button[data-card]").click();
          await page.waitForFunction((x) => document.querySelector("#drawer").dataset.kind === "receipt" && new URLSearchParams(location.search).get("open") === x, id);
          assert.ok((await drawer.locator(".srcs").innerText()).includes(`Decision ${id}`), `Full receipt left ${id}`);
          await closeDrawer(page);
          seen++;
        }
        await settle(page, problems, context);
      }
      assert.equal(seen, 14);
    });

    test("the fourth MAIL-77 hold keeps its 200 of 600 in Compare, and a later Codex hold keeps its corrected read", async () => {
      const { page, context, problems } = await open(name, "/");
      const drawer = page.locator("#drawer");
      const fourth = page.locator("#board .rails .tag").nth(3);
      assert.equal(await fourth.getAttribute("data-card"), "codexmeko_t2_2");
      assert.match(squash(await fourth.innerText()), /200 ?of 600 sends duplicated/i);
      await fourth.click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await drawer.locator("a.cmplink").click();
      await page.waitForFunction(() => document.querySelector("#drawer").dataset.kind === "compare");
      const fail = drawer.locator(".cmp > .cp.fail");
      assert.match(squash(await fail.innerText()), /Codex · 2 Dec · 20:28:08 UTC[\s\S]*Read HOOK-58 v1 101b540d at rank 1[\s\S]*200 ?of 600 sends duplicated[\s\S]*verification #26/i);
      assert.doesNotMatch(await fail.innerText(), /300\s*of 600|verification #15/i);
      await drawer.locator('[data-copy="link"]').click();
      await drawer.locator('[data-copy="link"][data-done="1"]').waitFor();
      const link = await page.evaluate(() => navigator.clipboard.readText());
      assert.equal(link, `${BASE}/#hold=codexmeko_t2_2`);
      await page.goto(link);
      await reload(page);
      await page.waitForFunction(() => document.querySelector("#drawer").dataset.kind === "compare" && document.body.dataset.open === "1");
      assert.match(squash(await drawer.locator(".cmp > .cp.fail").innerText()), /200 ?of 600 sends duplicated[\s\S]*verification #26/i);
      await page.goto(`${BASE}/#hold=d3_postorig_codex`);
      await reload(page);
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.match(await drawer.locator(".chead h2").innerText(), /MAIL-77: Same corrected lesson, different outcomes\./);
      assert.match(squash(await drawer.locator(".clede").innerText()), /Codex read the corrected HOOK-58 v2 after recall No\. 001, still submitted the old claim on MAIL-77 and was approved\. No\. 002 reran it and held it\./);
      assert.match(squash(await drawer.locator(".cmp > .cp.fail").innerText()), /Read the corrected HOOK-58 v2 f6eec264 at rank 0 in Meko after No\. 001[\s\S]*verification #40/i);
      assert.match(squash(await drawer.locator(".cmp > .cp.lesson").innerText()), /read by the failed decision · read by the spared agent/i);
      await page.goto(`${BASE}/#hold=d3_postorig2_codex`);
      await reload(page);
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.match(await drawer.locator(".chead h2").innerText(), /MAIL-77: Same corrected lesson, different outcomes\./);
      assert.doesNotMatch(await drawer.innerText(), /ignored and then followed/i);
      assert.match(squash(await drawer.locator(".cmp > .cp.fail .cph .who").innerText()), /Codex · 7 Dec · 12:26:10 UTC/);
      assert.match(squash(await drawer.locator(".cmp > .cp.fix .cph .who").innerText()), /Claude Code · 7 Dec · 12:24:57 UTC/);
      await closeDrawer(page);
      assert.equal(page.url(), `${BASE}/`);
      await settle(page, problems, context);
    });

    test("/results shows the recorded Day-4 numbers", async () => {
      const { page, context, problems } = await open(name, "/results");
      await page.locator("#results .sec").first().waitFor();
      const text = await page.locator("#results").innerText();
      for (const n of ["21.4%", "80%", "100%", "50,676", "501", "0.996", "0.968", "8%", "20%", "191.1", "96.9", "340", "500–501 rows · 1–2 req", "6 fail · 9 pass · 13 not applicable", "Self-learning loop", "PAGE-9 10/38", "3 recalls in AMP · 2 verified on YugabyteDB", "Score up · stale rank 0", "7cb956c3", "+0.006 (mid → mid)", "window share", "21.4% (6/28 swept; 25.0%, 6/24 pre-recall)", "01 · Conversations", "Nothing on it starts an agent or issues a recall"]) assert.ok(text.toLowerCase().includes(n.toLowerCase()), `missing ${n}`);
      assert.doesNotMatch(text, /Issue recall|Simulate post-recall/i);
      assert.equal(await page.locator("#deck").isVisible(), false);
      const waffle = page.locator(".pcard").first().locator(".dots").first();
      assert.deepEqual([await waffle.locator("i.y").count(), await waffle.locator("i.pass").count(), await waffle.locator("i.na").count()], [6, 9, 13]);
      assert.equal(await page.locator(".views a[aria-current]").innerText(), await page.locator('.views a[href="/results"]').innerText());
      await page.locator('.views a[href="/"]').click();
      await page.waitForURL(`${BASE}/`);
      await page.locator("#board .rails .tag").first().waitFor();
      await settle(page, problems, context);
    });

    test("every decision row in /results opens that decision's receipt in one click, and Back returns to the report", async () => {
      const { page, context, problems } = await open(name, "/results");
      await page.locator("#results .sec").first().waitFor();
      const drawer = page.locator("#drawer");
      const cards = (await (await fetch(`${BASE}/api/board`)).json()).cards;
      const expected = cards.filter((c) => c.after_recall).sort((a, b) => a.ticket.localeCompare(b.ticket) || Date.parse(a.decided_at) - Date.parse(b.decided_at) || a.decision_id.localeCompare(b.decision_id));
      assert.equal(expected.length, 10);
      const rows = page.locator("#results tr").filter({ has: page.locator("a.rlink") });
      const shown = await rows.evaluateAll((trs) => trs.map((tr) => ({ href: tr.querySelector("a.rlink").getAttribute("href"), name: tr.querySelector("a.rlink").textContent.replace(/\s+/g, " ").trim(), decided: tr.querySelector('td[data-label="Decided"]').textContent.replace(/\s+/g, " ").trim() })));
      assert.deepEqual(shown.map((r) => [r.name, r.decided]), expected.map((c) => [`${c.ticket} · ${TOOLS[c.tool]}`, stamp(c.decided_at)]), "the report's rows are not the after-recall decisions in ticket and time order");
      for (const [i, card] of expected.entries()) {
        const link = shown[i];
        assert.equal(new URL(link.href, BASE).searchParams.get("open"), card.decision_id, `row ${i + 1} (${link.name}, ${link.decided}) links to another decision`);
        await rows.nth(i).locator("a.rlink").click();
        await page.waitForFunction(() => document.body.dataset.view === "board" && document.body.dataset.open === "1");
        assert.equal(await page.evaluate(() => location.pathname + location.search), link.href, `${card.decision_id} landed elsewhere`);
        assert.ok((await drawer.locator(".srcs").innerText()).includes(`Decision ${card.decision_id}`), `${link.name} opened another receipt`);
        assert.ok((await drawer.locator(".dhead .tk").innerText()).toUpperCase().startsWith(card.ticket), card.decision_id);
        assert.ok(squash(await drawer.locator(".dhead .who").innerText()).includes(`decided ${stamp(card.decided_at)}`), `${card.decision_id} receipt shows another decision time`);
        assert.match(await drawer.locator(".dhead .state").innerText(), STATE[card.verdict], card.decision_id);
        await page.goBack();
        await page.waitForFunction(() => document.body.dataset.view === "results" && document.body.dataset.open === "0");
      }
      const slip = page.locator("#results a.rlink").filter({ hasText: "MAIL-77 · Codex" }).first();
      const box = await slip.boundingBox();
      if (page.viewportSize().width < 820) assert.ok(box.height >= 44, `receipt link is ${Math.round(box.height)} px tall on a phone`);
      await slip.click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.equal(await page.evaluate(() => location.pathname + location.search), "/?open=d3_postorig_codex");
      await closeDrawer(page);
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.card), "d3_postorig_codex", "closing a receipt opened from the report leaves focus nowhere");
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "results");
      await settle(page, problems, context);
    });

    test("the three disputed drawers name their revisions and verdict history", async () => {
      const { page, context, problems } = await open(name, "/");
      const drawer = page.locator("#drawer");
      const openTrace = async (id) => {
        await page.evaluate((x) => document.querySelector(`[data-card="${x}"]`).click(), id);
        await page.waitForFunction((x) => document.body.dataset.open === "1" && location.search.includes(x), id);
        const t = await drawer.innerText();
        await closeDrawer(page);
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
      assert.match(await page.locator('.tag.late[data-card="d3_postorig_codex"]').innerText(), /After No\. 001/i);
      const late = await openTrace("d3_postorig_codex");
      assert.match(late, /Decided after No\. 001 · HOOK-58 v2/i);
      assert.match(late, /held 7 Dec · 13:04:04 UTC by No\. 002 · HOOK-58 v3/);
      const early = await openTrace("meko_t2_1");
      assert.match(early, /first held 7 Dec · 12:42:35 UTC by No\. 001 · HOOK-58 v2/);
      await settle(page, problems, context);
    });

    test("the first screen states the product above the recall tabs and gets to the holds fast", async () => {
      const { page, context, problems } = await open(name, "/");
      const deck = page.locator("#deck");
      assert.equal((await deck.innerText()).trim(), DECK);
      const [d, c, bar] = await Promise.all([deck.boundingBox(), page.locator("#ctl").boundingBox(), page.locator("header.bar").boundingBox()]);
      assert.ok(d.y >= bar.y + bar.height - 1 && d.y + d.height <= c.y + 1, "deck sits between the top bar and the recall tabs");
      assert.doesNotMatch(await page.locator(".kicker").innerText(), /fixes what was already approved|reopens every approval/);
      const vh = page.viewportSize().height;
      const sum = await page.locator("#board [data-sum]").boundingBox();
      assert.ok(sum.y + sum.height <= vh, `ledger legend ends at ${sum.y + sum.height}, below the ${vh}px fold`);
      const tag = await page.locator("#board .rails .tag").first().boundingBox();
      assert.ok(tag.y < vh, `first hold tag starts at ${tag.y}, below the ${vh}px fold`);
      await settle(page, problems, context);
    });

    test("the receipt drawer keeps keyboard focus inside and the board inert", async () => {
      const { page, context, problems } = await open(name, "/");
      const tag = page.locator("#board .rails .tag").first();
      await tag.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.body.dataset.open === "1");
      for (const sel of ["header.bar", "#ctl", "#board", "#deck"]) assert.equal(await page.locator(sel).getAttribute("inert"), "", `${sel} not inert`);
      for (const key of ["Tab", "Tab", "Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"]) {
        await page.keyboard.press(key);
        assert.ok(await page.evaluate(() => document.querySelector("#drawer").contains(document.activeElement)), `${key} left the drawer`);
      }
      await closeDrawer(page);
      assert.equal(await page.locator("#board").getAttribute("inert"), null);
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.card), await tag.getAttribute("data-card"));
      await settle(page, problems, context);
    });

    test("later-hold and held-at-submission drawers neither scroll sideways nor tuck the flag under the close button", async () => {
      const { page, context, problems } = await open(name, "/");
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
        await closeDrawer(page);
      }
      await settle(page, problems, context);
    });

    test("a fresh live setup offers explicit run targets, starts nothing on its own, and refreshes every view after one run", async () => {
      const NEW = "audit-94-codex-20261207T131415-47ff";
      const posts = [];
      const later = new Set((await (await fetch(`${BASE}/api/board`)).json()).cards.filter((c) => c.after_recall).map((c) => c.decision_id));
      let ran = false;
      let finish;
      const running = new Promise((r) => (finish = r));
      const absent = (id) => later.has(id) && !(ran && id === NEW);
      const { page, context, problems } = await open(name, "/", {
        setup: async (p) => {
          await p.route("**/api/board", async (route) => {
            const res = await route.fetch();
            const body = await res.json();
            await route.fulfill({ response: res, json: { ...body, mode: "live", cards: body.cards.filter((c) => !absent(c.decision_id)) } });
          });
          await p.route("**/api/results", async (route) => {
            const res = await route.fetch();
            await route.fulfill({ response: res, json: { ...(await res.json()), mode: "live" } });
          });
          await p.route(/\/api\/recalls\/\d+$/, async (route) => {
            const res = await route.fetch();
            const body = await res.json();
            await route.fulfill({ response: res, json: { ...body, mode: "live", sweep: body.sweep.filter((s) => !absent(s.decision_id)) } });
          });
          await p.route(/\/api\/recalls$/, (route) => {
            posts.push(`recall ${route.request().postData()}`);
            return route.fulfill({ status: 503, json: { detail: "blocked in test" } });
          });
          await p.route("**/api/simulate-post-recall", async (route) => {
            posts.push(route.request().postDataJSON());
            await running;
            ran = true;
            await route.fulfill({ json: { mode: "live", replayed: false, decisions: [await decision(NEW)], swept: true, reason: null } });
          });
        },
      });
      const run = page.locator("#run");
      const targets = async () => {
        await run.click();
        await page.locator("#opts").waitFor();
        const names = (await page.locator("#opts .mi > span").allInnerTexts()).map((x) => squash(x).toLowerCase());
        await page.keyboard.press("Escape");
        await page.locator("#opts").waitFor({ state: "hidden" });
        return names;
      };
      assert.match(await page.locator("#mode").innerText(), /Live AMP \+ Meko/);
      assert.match(await run.innerText(), /run live agent/i);
      assert.deepEqual(await tally(page), [4, 16, 0, 20]);
      assert.equal(await page.locator("#board .rails .tag.late").count(), 0);
      assert.deepEqual(await targets(), ["claude code on mail-77", "codex on mail-77", "claude code on hook-61", "codex on hook-61"]);
      await page.locator("[data-recall]").filter({ hasText: "PAGE-9" }).click();
      await page.locator(".notice h1").filter({ hasText: "PAGE-9 recalled" }).waitFor();
      assert.deepEqual(await tally(page), [8, 0, 0, 8]);
      assert.deepEqual(await targets(), ["claude code on audit-88", "codex on audit-88", "claude code on audit-94", "codex on audit-94"]);
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      assert.equal(await page.locator("#results a.rlink").count(), 0);
      await page.locator('.views a[href="/"]').click();
      await page.locator(".notice h1").filter({ hasText: "PAGE-9 recalled" }).waitFor();
      await page.waitForTimeout(1500);
      assert.deepEqual(posts, [], "a live board started work without a click");

      await run.click();
      await page.locator("#opts .mi").filter({ hasText: /codex on audit-94/i }).click();
      await page.waitForFunction(() => document.querySelector("#run")?.disabled);
      assert.match(await run.innerText(), /running codex on audit-94/i);
      assert.deepEqual(posts, [{ ticket: "AUDIT-94", tool: "codex" }]);
      finish();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.equal(await page.evaluate(() => location.pathname + location.search), `/?recall=PAGE-9&open=${NEW}`);
      assert.ok((await page.locator("#drawer .srcs").innerText()).includes(`Decision ${NEW}`));
      assert.match(await page.locator("#drawer .dhead .outcome").innerText(), /Passed the YugabyteDB rerun/i);
      assert.match(await page.locator("#toast").innerText(), /Codex on AUDIT-94 finished and was swept/);
      await closeDrawer(page);
      assert.deepEqual(await tally(page), [8, 1, 0, 9]);
      assert.equal(await page.locator(`#board .mtag[data-card="${NEW}"]`).count(), 1);
      assert.match(await page.locator("#board .fixstrip").innerText(), /Bounded seek · 500 rows, 2 requests\s+Codex on AUDIT-94/i);
      assert.equal(await run.isDisabled(), false);
      await page.locator("#board .rails .tag").first().click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.equal(await page.locator("#drawer a.cmplink").count(), 1, "the new passing run did not become the tested fix");
      await closeDrawer(page);

      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      assert.deepEqual(await page.locator("#results a.rlink").evaluateAll((els) => els.map((a) => a.getAttribute("href"))), [`/?recall=PAGE-9&open=${NEW}`]);
      assert.match(await page.locator("#results .rep header .sub").innerText(), /29 decisions swept/);
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "board");
      assert.deepEqual(await tally(page), [8, 1, 0, 9]);
      await reload(page);
      assert.deepEqual(await tally(page), [8, 1, 0, 9]);
      assert.equal(await page.locator(`#board .mtag[data-card="${NEW}"]`).count(), 1);
      assert.equal(posts.length, 1, "a reload or a view change started another run");
      await settle(page, problems, context);
    });

    test("a failed live run says so and leaves the board as it was", async () => {
      const { page, context } = await open(name, "/", {
        setup: async (p) => {
          for (const path of ["**/api/board", "**/api/results"]) {
            await p.route(path, async (route) => {
              const res = await route.fetch();
              await route.fulfill({ response: res, json: { ...(await res.json()), mode: "live" } });
            });
          }
          await p.route("**/api/simulate-post-recall", (route) => route.fulfill({ status: 409, json: { detail: "search budget reached" } }));
        },
      });
      await page.locator("#run").click();
      await page.locator("#opts .mi").first().click();
      await page.locator("#toast.on").waitFor();
      assert.match(await page.locator("#toast").innerText(), /Live run failed: API 409: search budget reached/);
      assert.equal(await page.locator("#run").isDisabled(), false);
      assert.deepEqual(await tally(page), [6, 21, 1, 28]);
      await context.close();
    });

    test("an open receipt or comparison survives the results page, Back and a reload", async () => {
      const { page, context, problems } = await open(name, "/");
      const state = () => page.evaluate(() => ({ url: location.pathname + location.search + location.hash, open: document.body.dataset.open, kind: document.body.dataset.open === "1" ? document.querySelector("#drawer").dataset.kind : null, tags: document.querySelectorAll("#board .rails .tag").length, hold: document.querySelector('#board [data-count="hold"]')?.textContent }));
      await page.locator("#board .rails .tag").nth(4).click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      const receipt = await state();
      assert.deepEqual(receipt, { url: "/?open=d3_postorig_codex", open: "1", kind: "receipt", tags: 6, hold: "6" });
      await reload(page);
      assert.deepEqual(await state(), receipt, "a reload on an open receipt changed the board");
      await page.locator("#drawer a.cmplink").click();
      await page.waitForFunction(() => document.querySelector("#drawer").dataset.kind === "compare");
      const compare = await state();
      assert.deepEqual(compare, { url: "/#hold=d3_postorig_codex", open: "1", kind: "compare", tags: 6, hold: "6" });
      await reload(page);
      assert.deepEqual(await state(), compare, "a reload on an open comparison changed the board");
      await closeDrawer(page);
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "board");
      assert.deepEqual(await state(), { url: "/", open: "0", kind: null, tags: 6, hold: "6" });
      await settle(page, problems, context);
    });

    test("#hold=MAIL-77 opens the ticket's example comparison: failing decision, recalled lesson, tested fix", async () => {
      const { page, context, problems } = await open(name, "/#hold=MAIL-77");
      await page.waitForFunction(() => document.body.dataset.open === "1");
      const drawer = page.locator("#drawer");
      assert.equal(await drawer.getAttribute("data-kind"), "compare");
      assert.equal(await page.evaluate(() => location.hash), "#hold=MAIL-77");
      assert.match(await drawer.locator(".ck").innerText(), /example hold: the earliest of 6 on MAIL-77 · recorded run 7 Dec 2026/i);
      const panels = drawer.locator(".cmp > .cp");
      assert.equal(await panels.count(), 3);
      assert.match(await panels.nth(0).innerText(), /the failing decision[\s\S]*HOLD[\s\S]*Failed the YugabyteDB rerun[\s\S]*300\s*of 600 sends duplicated/i);
      assert.match(await panels.nth(1).innerText(), /lesson, recalled[\s\S]*Recall No\. 001[\s\S]*several relays may drain the same tenant[\s\S]*f6eec264 · read by the spared agent/i);
      assert.match(await panels.nth(2).innerText(), /tested fix[\s\S]*APPROVED[\s\S]*Passed the YugabyteDB rerun[\s\S]*0\s*duplicates of 600 sends/i);
      const stored = async (id) => (await decision(id)).candidate_sql.replace(/\s+$/, "");
      assert.equal(await panels.nth(0).locator("pre").innerText(), await stored("meko_t2_1"), "failing SQL is not the stored row");
      assert.equal(await panels.nth(2).locator("pre").innerText(), await stored("d3_postorig_claude"), "fix SQL is not the stored row");
      assert.match(await panels.nth(2).locator(".fine").innerText(), /recorded run, verification #41[\s\S]*ROLLBACK on false/i);
      const outs = await drawer.locator(".outs li").allInnerTexts();
      assert.equal(outs.length, 3);
      assert.match(outs[1], /Passed the YugabyteDB rerun\s*5\s*The SQL was rerun and passed/i);
      assert.match(outs[2], /No applicable test\s*1\s*Nothing was rerun, so this is not a pass/i);
      assert.match(await drawer.locator(".srcs").innerText(), /Replayed from the recorded AMP ledger[\s\S]*Nothing on this page runs live/);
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
      assert.equal(await drawer.locator("a.cmplink").count(), 0, "an approved decision offers a hold comparison");
      await closeDrawer(page);

      await page.locator("a.fixstrip").click();
      await page.waitForFunction(() => document.querySelector("#drawer").dataset.kind === "compare" && document.body.dataset.open === "1");
      assert.equal(await page.evaluate(() => location.hash), "#hold=MAIL-77");
      await closeDrawer(page);
      assert.equal(page.url(), `${BASE}/`);
      assert.equal(await page.locator("#board .rails .tag").count(), 6);
      await settle(page, problems, context);
    });

    test("an untested decision's receipt says no applicable test, never a passed rerun", async () => {
      const { page, context, problems } = await open(name, "/");
      const drawer = page.locator("#drawer");
      for (const [id, want, never] of [["meko_t1_1", /No applicable test/i, /Passed the YugabyteDB rerun/i], ["d3_postorig2_claude", /No applicable test · held at submission/i, /Passed the YugabyteDB rerun|The same rerun passed it/i], ["d3_pre_claude", /Passed the YugabyteDB rerun/i, /No applicable test/i]]) {
        await page.evaluate((x) => document.querySelector(`[data-card="${x}"]`).click(), id);
        await page.waitForFunction((x) => document.body.dataset.open === "1" && location.search.includes(x), id);
        assert.match(await drawer.locator(".dhead .outcome").innerText(), want, id);
        assert.doesNotMatch(await drawer.innerText(), never, id);
        await closeDrawer(page);
      }
      await settle(page, problems, context);
    });
  });
}

for (const name of Object.keys(FOLDS)) {
  describe(name, () => {
    test("Recorded, the change, the tally, the Meko evidence line and the first hold are all above the fold and tappable", async () => {
      const { page, context, problems } = await open(name, "/");
      const { width, height } = page.viewportSize();
      const must = { recorded: "#mode", proposition: "#deck p", change: "#board .notice h1", premise: "#board .notice .sub", evidence: "#board .ev", tally: "#board .tally", ledger: "#board .tallybox svg.lg", legend: "#board [data-sum]", tabs: "#ctl .rtab", hold: "#board .rails .tag" };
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
      assert.deepEqual(await tally(page), [6, 21, 1, 28]);
      assert.match(await page.locator("#board .rails .tag").first().innerText(), /Before No\. 001[\s\S]*2 Dec · 20:27:10[\s\S]*HOLD[\s\S]*MAIL-77[\s\S]*Claude Code[\s\S]*300\s*of 600 sends duplicated/i);
      const flags = await page.locator("#board .rails .tag .flag").evaluateAll((els) => els.map((f) => f.scrollWidth - f.clientWidth));
      assert.deepEqual(flags, [0, 0, 0, 0, 0, 0], "a tag's before/after badge is clipped");

      const small = await page.evaluate(() =>
        [...document.querySelectorAll("button, summary, [data-nav], a.fixstrip")]
          .map((el) => ({ el, r: el.getBoundingClientRect() }))
          .filter(({ el, r }) => r.width && r.height && r.top < innerHeight && getComputedStyle(el).visibility !== "hidden")
          .filter(({ r }) => r.width < 44 || r.height < 44)
          .map(({ el, r }) => `${el.className || el.tagName} ${Math.round(r.width)}×${Math.round(r.height)}`),
      );
      assert.deepEqual(small, [], "tap targets under 44 px above the fold");

      const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-card]")?.dataset.card, { x: boxes.hold.x + boxes.hold.width / 2, y: boxes.hold.y + boxes.hold.height / 2 });
      assert.equal(hit, await page.locator("#board .rails .tag").first().getAttribute("data-card"));
      await page.locator("#board .rails .tag").first().click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await closeDrawer(page);
      await settle(page, problems, context);
    });

    test("the comparison and the board fit without sideways scroll, with reduced motion too", async () => {
      const { page, context, problems } = await open(name, "/?recall=PAGE-9#hold=AUDIT-88", { reducedMotion: "reduce" });
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.match(await page.locator("#drawer .chead h2").innerText(), /AUDIT-88/);
      assert.match(await page.locator("#drawer .cmp > .cp").nth(2).innerText(), /on AUDIT-94/);
      assert.equal(await page.evaluate(() => { const s = document.querySelector("#drawer .cscroll"); return s.scrollWidth - s.clientWidth; }), 0);
      await closeDrawer(page);
      assert.equal(await page.locator("#board .rails .tag").count(), 8);
      assert.equal(await page.evaluate(() => Math.max(...getComputedStyle(document.querySelector("#board .rails .tag")).transitionDuration.split(",").map(parseFloat))), 0);
      await settle(page, problems, context);
    });

    test("a held tag announces its verdict, time and side of the recall, and the receipts link in Recall record is a full tap target", async () => {
      const { page, context, problems } = await open(name, "/");
      assert.equal(await page.locator("#board .rails .tag").first().getAttribute("aria-label"), "MAIL-77, Claude Code, on hold, decided 2 Dec · 20:27:10 UTC, before recall No. 001: open trace");
      assert.equal(await page.locator("#board .rails .tag").nth(5).getAttribute("aria-label"), "MAIL-77, Codex, on hold, decided 7 Dec · 12:26:10 UTC, after recall No. 001: open trace");
      assert.equal(await page.locator(".rec .hist").isVisible(), false);
      await page.locator(".rec > summary").click();
      assert.match(await page.locator(".rec .hist").innerText(), /No\. 001 \(v2, 12:23 UTC\) first held 4 decisions on the usage test alone/);
      const link = await page.locator(".rec .note a").boundingBox();
      assert.ok(link.height >= 44 && link.width >= 44, `See the receipts is ${Math.round(link.width)}×${Math.round(link.height)}`);
      await settle(page, problems, context);
    });
  });
}

describe("tag faces and receipt scrollers", () => {
  for (const width of [320, 390, 1280, 1440]) {
    test(`every hold tag keeps its badge, text and chart inside the tag face at ${width} px`, async () => {
      for (const [key, holds] of Object.entries(HOLDS)) {
        const { page, context, problems } = await open("desktop 1440", `/?recall=${key}`, { viewport: { width, height: 844 }, deviceScaleFactor: 1 });
        await page.waitForTimeout(400);
        const clipped = await page.evaluate(() =>
          [...document.querySelectorAll("#board .rails .tag .face")].flatMap((face) => {
            const box = face.getBoundingClientRect();
            let bottom = Math.max(-Infinity, ...[...face.querySelectorAll("svg")].map((svg) => svg.getBoundingClientRect().bottom));
            let right = -Infinity;
            let left = Infinity;
            const walker = document.createTreeWalker(face, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              if (!n.textContent.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(n);
              for (const rect of range.getClientRects()) {
                bottom = Math.max(bottom, rect.bottom);
                right = Math.max(right, rect.right);
                left = Math.min(left, rect.left);
              }
            }
            const over = Math.max(bottom - box.bottom, right - box.right, box.left - left);
            return over > 0.5 ? [`${face.closest(".tag").dataset.card} +${over.toFixed(1)}px`] : [];
          }),
        );
        assert.equal(await page.locator("#board .rails .tag").count(), holds);
        assert.deepEqual(clipped, [], `${key} tag faces clip text or charts at ${width} px`);
        await settle(page, problems, context);
      }
    });
  }

  for (const width of [320, 390]) {
    test(`the red header strip shows all of its text at ${width} px, on Results and on the board`, async () => {
      const strips = {
        "/results": /^recall report (· )?3 recalls in AMP · 2 verified on YugabyteDB as of 7 Dec 2026 · \d\d:\d\d UTC$/i,
        "/": /^recall notice No\. 002 7 Dec 2026 · 13:00 UTC$/i,
      };
      for (const [path, text] of Object.entries(strips)) {
        const { page, context, problems } = await open("phone 390×844", path, { viewport: { width, height: 844 } });
        const strip = await page.locator("main:not([hidden]) .band").evaluate((band) => {
          const box = band.getBoundingClientRect();
          let outside = 0;
          const walker = document.createTreeWalker(band, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(n);
            for (const r of range.getClientRects()) outside = Math.max(outside, box.left - r.left, r.right - box.right, box.top - r.top, r.bottom - box.bottom);
          }
          const cut = [band, ...band.querySelectorAll("*")].map((el) => el.scrollWidth - el.clientWidth);
          return { text: band.innerText.replace(/\s+/g, " ").trim(), cut: Math.max(band.scrollHeight - band.clientHeight, ...cut), outside: Math.round(outside * 10) / 10 };
        });
        assert.match(strip.text, text);
        assert.equal(strip.cut, 0, `${path} at ${width} px: the strip hides ${strip.cut} px of its own content`);
        assert.ok(strip.outside <= 0.5, `${path} at ${width} px: text spills ${strip.outside} px outside the strip`);
        await settle(page, problems, context);
      }
    });
  }

  test("no receipt scrolls sideways inside its own scroller at 390×844", async () => {
    const wide = [];
    for (const key of ["HOOK-58", "PAGE-9"]) {
      const { page, context, problems } = await open("phone 390×844", `/?recall=${key}`);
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
        await closeDrawer(page);
      }
      assert.equal(ids.length, key === "HOOK-58" ? 28 : 10);
      await settle(page, problems, context);
    }
    assert.deepEqual(wide, []);
  });
});
