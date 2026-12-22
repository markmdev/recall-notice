import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { BASE, FOLDS, VIEWPORTS, chooseRecall, disclose, open, openDecision, reload, rig, settle, tally } from "./kit.mjs";

rig();

const GUARDED = await readFile(new URL("../examples/mail-77-outbox.sql", import.meta.url), "utf8");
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
async function closeDrawer(page) {
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.body.dataset.open === "0");
}

for (const name of Object.keys(VIEWPORTS)) {
  describe(name, () => {
    test("the recorded recall shows every hold without starting a run", async () => {
      const posts = [];
      const { page, context, problems } = await open(name, "/?recall=HOOK-58", { setup: (p) => p.on("request", (r) => r.method() !== "GET" && posts.push(`${r.method()} ${r.url()}`)) });
      await page.locator(".rx-head h3").filter({ hasText: "HOOK-58 recalled" }).waitFor();
      assert.equal(await page.locator(".rx-group[data-group=hold] .rx-row").count(), 6);
      assert.deepEqual(await page.locator(".rx-group[data-group=hold] .rx-row[data-after]").evaluateAll((els) => els.map((e) => e.dataset.card)), ["d3_postorig_codex", "d3_postorig2_codex"]);
      const holds = page.locator('.rx-group[data-group="hold"] .rx-row');
      const labels = await holds.evaluateAll((rows) => rows.map((r) => r.getAttribute("aria-label")));
      assert.deepEqual(labels.map((label) => label.split("decided ")[1].split(": open")[0]), [
        "2 Dec · 20:27:10 UTC, before recall No. 001", "2 Dec · 20:27:13 UTC, before recall No. 001",
        "2 Dec · 20:28:07 UTC, before recall No. 001", "2 Dec · 20:28:08 UTC, before recall No. 001",
        "7 Dec · 12:24:31 UTC, after recall No. 001", "7 Dec · 12:26:10 UTC, after recall No. 001",
      ]);
      for (const [index, score] of [[4, "0.996"], [5, "0.968"]]) {
        assert.match(await holds.nth(index).innerText(), /read the fix/);
        assert.match(await holds.nth(index).locator(".rd").textContent(), /v2.*rank 0/);
        await holds.nth(index).click();
        const read = await disclose(page, "What the agent read");
        assert.ok((await read.innerText()).includes("rerank " + score));
        await closeDrawer(page);
      }
      assert.deepEqual(await tally(page), [6, 9, 12, 1, 0, 28]);
      assert.equal(await page.locator("#ctl button").count(), 0, "the recorded board offers live actions");
      assert.match(await page.locator("#mode").innerText(), /Example data is a recorded run from 7 Dec 2026/i);
      assert.equal(await holds.count(), 6);
      assert.deepEqual(posts, [], "the recorded board wrote to the API");
      await settle(page, problems, context);
    });

    test("each recall selection shows its own change and its own holds", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      assert.match(squash(await page.locator(".rx-head h3").innerText()), /^HOOK-58 recalled: one lease class per relay type \(webhook 7701, email 7707\)\.$/);
      assert.match(await page.locator(".rx-sub").innerText(), /The email and webhook relays drain the same tenants, so one shared lease class makes them turn each other away\./);
      assert.doesNotMatch(await page.locator(".rx-head").innerText(), /PLAT-204|relays now compete/i);
      await chooseRecall(page, 3);
      await page.waitForURL(BASE + "/");
      await page.locator(".rx-head h3").filter({ hasText: "PAGE-9 recalled: a 500-row page now scans 50,676 rows." }).waitFor();
      assert.equal(await page.locator(".rx-group[data-group=hold] .rx-row").count(), 8);
      assert.equal(await page.locator(".rx-group[data-group=hold] .rx-row[data-after]").count(), 0);
      const first = page.locator(".rx-group[data-group=hold] .rx-row").first();
      assert.match(await first.getAttribute("aria-label"), /before recall No\. 003/i);
      assert.match(await first.innerText(), /50,676/);
      assert.deepEqual(await tally(page), [8, 2, 0, 0, 0, 10]);
      assert.equal(await page.locator(".rx-group[data-group=pass] .rx-row").count(), 2);
      await chooseRecall(page, 2);
      await page.locator(".rx-head h3").filter({ hasText: "HOOK-58 recalled" }).waitFor();
      assert.equal(await page.locator('.rx-item[aria-current="true"]').filter({ hasText: "HOOK-58" }).count(), 1);
      assert.equal(page.url(), BASE + "/?recall=HOOK-58");
      await settle(page, problems, context);
    });

    test("a held row opens its evidence and copies the tested candidate SQL", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      const row = page.locator(".rx-group[data-group=hold] .rx-row").first();
      const id = await row.getAttribute("data-card");
      await row.click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.match(page.url(), new RegExp(`open=${encodeURIComponent(id)}`));
      const drawer = page.locator("#pane");
      const history = await disclose(page, "Recall history");
      assert.equal(await history.locator(".hist time").count(), 5);
      assert.match(await history.innerText(), /UTC/);
      const lab = await disclose(page, "Lab setup");
      const fixId = await lab.locator("h4 code").innerText();
      const fix = await decision(fixId);
      assert.equal((await drawer.locator('[data-copy="fix"]').innerText()).trim().toLowerCase(), "copy guarded transaction");
      const contract = await lab.innerText();
      for (const s of ["BEGIN", "pg_try_advisory_xact_lock(7707, tenant)", "ROLLBACK", "COMMIT"]) assert.ok(contract.includes(s), "contract missing " + s);
      assert.match(await drawer.locator("p.plain").innerText(), /^Plain English: .*300 of 600 emails twice/i);
      assert.match(contract, /Bars count batches, sends and rows; they are not drawn to time/i);
      assert.doesNotMatch(await drawer.locator(".bars svg").first().innerHTML(), />\d+s</);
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
        const drawer = page.locator("#pane");
        const ids = await page.locator(".rx-group[data-group=hold] .rx-row").evaluateAll((els) => els.map((e) => e.dataset.card));
        assert.equal(ids.length, holds);
        const recallId = Number(await page.locator('.rx-item[aria-current="true"]').getAttribute("data-recall"));
        for (const id of ids) {
          const stored = await decision(id);
          const receipt = stored.reruns.find((r) => r.recall_id === recallId);
          const onRow = squash(await page.locator(`.rx-group[data-group=hold] .rx-row[data-card="${id}"] .db`).innerText()).toLowerCase();
          await openDecision(page, id);
          assert.equal(new URL(page.url()).searchParams.get("open"), id);
          assert.match(await drawer.locator("a.cmplink").innerText(), /compare hold vs tested fix/i);
          await drawer.locator("a.cmplink").click();
          await page.waitForFunction(() => document.querySelector("#pane").dataset.kind === "compare");
          assert.equal(decodeURIComponent(await page.evaluate(() => location.hash)), `#hold=${id}`, `${id} opened another comparison`);
          const fail = drawer.locator(".cmp > .cp.fail");
          const panel = squash(await fail.innerText());
          assert.match(panel, /this hold/i, id);
          assert.equal(squash(await fail.locator(".cph .who").innerText()), `${TOOLS[stored.card.tool]} · ${stamp(stored.card.decided_at)}`, `${id} shows another decision's time`);
          assert.ok(panel.includes(`verification #${receipt.verification_id}`), `${id} compares verification ${panel.match(/verification #\d+/)}, its receipt is #${receipt.verification_id}`);
          assert.equal(await fail.locator("pre").innerText(), stored.candidate_sql.replace(/\s+$/, ""), `${id} compares another decision's SQL`);
          assert.equal(await fail.locator("button[data-card]").getAttribute("data-card"), id);
          const big = squash(await fail.locator(".big").innerText()).toLowerCase();
          assert.equal(big.match(/^[\d,]+/)[0], onRow.match(/^[\d,]+/)[0], `${id}: row says ${onRow}, its comparison says ${big}`);
          assert.equal(/read the corrected/i.test(panel), stored.card.after_recall, `${id} stale-versus-corrected read`);
          assert.match(await drawer.locator(".ck").innerText(), /this hold, start to finish/i);
          await fail.locator("button[data-card]").click();
          await page.waitForFunction((x) => document.querySelector("#pane").dataset.kind === "receipt" && new URLSearchParams(location.search).get("open") === x, id);
          assert.ok((await (await disclose(page, "Lab setup")).innerText()).includes(`Decision ${id}`), `Full receipt left ${id}`);
          await closeDrawer(page);
          seen++;
        }
        await settle(page, problems, context);
      }
      assert.equal(seen, 14);
    });

    test("the fourth MAIL-77 hold keeps its 200 of 600 in Compare, and a later Codex hold keeps its corrected read", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      const drawer = page.locator("#pane");
      const fourth = page.locator(".rx-group[data-group=hold] .rx-row").nth(3);
      assert.equal(await fourth.getAttribute("data-card"), "codexmeko_t2_2");
      assert.match(squash(await fourth.innerText()), /200 ?of 600 sends duplicated/i);
      await fourth.click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await drawer.locator("a.cmplink").click();
      await page.waitForFunction(() => document.querySelector("#pane").dataset.kind === "compare");
      const fail = drawer.locator(".cmp > .cp.fail");
      assert.match(squash(await fail.innerText()), /Codex · 2 Dec · 20:28:08 UTC[\s\S]*Read HOOK-58 v1 101b540d at rank 1[\s\S]*200 ?of 600 sends duplicated[\s\S]*verification #26/i);
      assert.doesNotMatch(await fail.innerText(), /300\s*of 600|verification #15/i);
      await drawer.locator('[data-copy="link"]').click();
      await drawer.locator('[data-copy="link"][data-done="1"]').waitFor();
      const link = await page.evaluate(() => navigator.clipboard.readText());
      assert.equal(link, `${BASE}/?recall=HOOK-58#hold=codexmeko_t2_2`);
      await page.goto(link);
      await reload(page);
      await page.waitForFunction(() => document.querySelector("#pane").dataset.kind === "compare" && document.body.dataset.open === "1");
      assert.match(squash(await drawer.locator(".cmp > .cp.fail").innerText()), /200 ?of 600 sends duplicated[\s\S]*verification #26/i);
      await page.goto(`${BASE}/#hold=d3_postorig_codex`);
      await reload(page);
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.match(await drawer.locator(".cintro h2").innerText(), /MAIL-77: Same corrected lesson, different outcomes\./);
      assert.match(squash(await drawer.locator(".clede").innerText()), /Codex read the corrected HOOK-58 v2 after recall No\. 001, still submitted the old claim on MAIL-77 and was approved\. No\. 002 reran it and held it\./);
      assert.match(squash(await drawer.locator(".cmp > .cp.fail").innerText()), /Read the corrected HOOK-58 v2 f6eec264 at rank 0 in Meko after No\. 001[\s\S]*verification #40/i);
      assert.match(squash(await drawer.locator(".cls").innerText()), /read by the failed decision · read by the spared agent/i);
      await page.goto(`${BASE}/#hold=d3_postorig2_codex`);
      await reload(page);
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.match(await drawer.locator(".cintro h2").innerText(), /MAIL-77: Same corrected lesson, different outcomes\./);
      assert.doesNotMatch(await drawer.innerText(), /ignored and then followed/i);
      assert.match(squash(await drawer.locator(".cmp > .cp.fail .cph .who").innerText()), /Codex · 7 Dec · 12:26:10 UTC/);
      assert.match(squash(await drawer.locator(".cmp > .cp.fix .cph .who").innerText()), /Claude Code · 7 Dec · 12:24:57 UTC/);
      await closeDrawer(page);
      assert.equal(page.url(), BASE + "/?recall=HOOK-58");
      await settle(page, problems, context);
    });

    test("/results shows the recorded Day-4 numbers", async () => {
      const { page, context, problems } = await open(name, "/results");
      await page.locator("#results .sec").first().waitFor();
      const text = squash(await page.locator("#results").innerText());
      assert.ok(text.includes("Recorded run · 3 recalls in AMP · 2 verified on YugabyteDB"));
      for (const n of ["21.4%", "80%", "100%", "50,676", "501", "0.996", "0.968", "8%", "20%", "191.1", "96.9", "340", "500–501 rows · 1–2 req", "6 fail · 9 pass · 13 not applicable", "Self-learning loop", "PAGE-9 10/38", "3 recalls in AMP · 2 verified on YugabyteDB", "Score up · stale rank 0", "7cb956c3", "+0.006 (mid → mid)", "window share", "21.4% (6/28 swept; 25.0%, 6/24 pre-recall)", "Conversations", "Nothing on it starts an agent or issues a recall"]) assert.ok(text.toLowerCase().includes(n.toLowerCase()), `missing ${n}`);
      assert.doesNotMatch(text, /Issue recall|Simulate post-recall/i);
      assert.equal(await page.locator("#check").isVisible(), false);
      const waffle = page.locator(".pcard").first().locator(".dots").first();
      assert.deepEqual([await waffle.locator("i.y").count(), await waffle.locator("i.pass").count(), await waffle.locator("i.na").count()], [6, 9, 13]);
      assert.equal(await page.locator(".views a[aria-current]").innerText(), await page.locator('.views a[href="/results"]').innerText());
      await page.locator('.views a[href="/"]').click();
      await page.waitForURL(`${BASE}/`);
      await page.locator(".rx-group[data-group=hold] .rx-row").first().waitFor();
      await settle(page, problems, context);
    });

    test("every decision row in /results opens that decision's receipt in one click, and Back returns to the report", async () => {
      const { page, context, problems } = await open(name, "/results");
      await page.locator("#results .sec").first().waitFor();
      const drawer = page.locator("#pane");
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
        assert.ok((await (await disclose(page, "Lab setup")).innerText()).includes(`Decision ${card.decision_id}`), `${link.name} opened another receipt`);
        assert.ok((await drawer.locator(".dhead .tk").innerText()).toUpperCase().startsWith(card.ticket), card.decision_id);
        assert.equal(await drawer.locator(".dhead time").innerText(), stamp(card.decided_at));
        assert.equal(await drawer.locator(".dhead .who").innerText(), TOOLS[card.tool]);
        const label = { approve: "Approved", hold: card.flipped_by_recall_id == null ? "Held at submission" : "Hold", reject: "Rejected" }[card.verdict];
        assert.equal(await rows.nth(i).locator(".pill").textContent(), label);
        const evidence = await decision(card.decision_id);
        const outcome = evidence.reruns.at(-1).outcome;
        const state = card.verdict === "approve" ? ({ pass: "Passed", not_applicable: "No applicable test" }[outcome] || label) : label;
        assert.equal(await drawer.locator(".dhead .state").innerText(), state, card.decision_id);
        await page.goBack();
        await page.waitForFunction(() => document.body.dataset.view === "results" && document.body.dataset.open === "0");
      }
      const slip = page.locator("#results a.rlink").filter({ hasText: "MAIL-77 · Codex" }).first();
      const box = await slip.boundingBox();
      if (page.viewportSize().width < 820) assert.ok(box.height >= 44, `receipt link is ${Math.round(box.height)} px tall on a phone`);
      await slip.click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.equal(await page.evaluate(() => location.pathname + location.search), "/?recall=HOOK-58&open=d3_postorig_codex");
      await closeDrawer(page);
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.card), "d3_postorig_codex", "closing a receipt opened from the report leaves focus nowhere");
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "results");
      await settle(page, problems, context);
    });

    test("the three disputed drawers name their revisions and verdict history", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      const drawer = page.locator("#pane");
      const openTrace = async (id) => {
        await openDecision(page, id);
        const t = squash(await (await disclose(page, "Recall history")).innerText());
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
      assert.match(await page.locator('.rx-group[data-group=submit] .rx-row').getAttribute("aria-label"), /held at submission, after No\. 001 \(v2\) and before No\. 002 \(v3\)/i);
      assert.match(await page.locator('.rx-row[data-card="d3_postorig_codex"]').getAttribute("aria-label"), /after recall No\. 001/i);
      const late = await openTrace("d3_postorig_codex");
      assert.match(late, /Decided after No\. 001 · HOOK-58 v2/i);
      assert.match(late, /7 Dec · 13:04:04 UTC\s*No\. 002 · HOOK-58 v3.*approve → hold/);
      const early = await openTrace("meko_t2_1");
      assert.match(early, /7 Dec · 12:42:35 UTC\s*No\. 001 · HOOK-58 v2.*?approve → hold/);
      await settle(page, problems, context);
    });

    test("the first listed recall is selected on arrival and navigation reaches its decisions", async () => {
      const { page, context, problems } = await open(name, "/");
      const initial = page.locator(".rx-item").first();
      assert.equal(await initial.getAttribute("aria-current"), "true");
      assert.equal(await initial.getAttribute("data-recall"), "3");
      assert.equal(await page.locator(".rx-pick select").inputValue(), "3");
      assert.equal(await page.locator(".rx-pick option").first().getAttribute("value"), "3");
      assert.match(await page.locator(".rx-head h3").innerText(), /^PAGE-9 recalled/);
      await page.locator('.views a[href="/#recalls"]').click();
      const box = await page.locator(".rx-row").first().boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= page.viewportSize().height);
      await settle(page, problems, context);
    });

    test("only the overlay traps focus and makes the board inert", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      const row = page.locator(".rx-group[data-group=hold] .rx-row").first();
      await row.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.body.dataset.open === "1");
      const modal = page.viewportSize().width < 1180;
      for (const sel of ["header.bar", "#ctl", "#recalls", "#check", "footer"]) {
        assert.equal(await page.locator(sel).evaluate((el) => !!el.closest("[inert]")), modal, sel);
      }
      if (modal) {
        for (const key of ["Tab", "Shift+Tab", "Tab", "Tab", "Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"]) {
          await page.keyboard.press(key);
          assert.ok(await page.evaluate(() => document.querySelector("#pane").contains(document.activeElement)), key);
        }
      } else {
        await page.keyboard.press("Shift+Tab");
        assert.ok(await page.evaluate(() => !document.querySelector("#pane").contains(document.activeElement)));
      }
      await closeDrawer(page);
      assert.equal(await page.locator("#recalls").evaluate((el) => !!el.closest("[inert]")), false);
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.card), await row.getAttribute("data-card"));
      await settle(page, problems, context);
    });

    test("later-hold and held-at-submission drawers neither scroll sideways nor tuck the flag under the close button", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      for (const id of ["d3_postorig_codex", "d3_postorig2_claude"]) {
        await openDecision(page, id);
        const m = await page.evaluate(() => {
          const d = document.querySelector("#pane");
          const box = (el) => el.getBoundingClientRect().toJSON();
          return { sw: d.scrollWidth, cw: d.clientWidth, flag: box(d.querySelector(".flag") || d.querySelector(".state")), close: box(d.querySelector(".close")) };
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
      const { page, context, problems } = await open(name, "/?recall=HOOK-58", {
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
      assert.deepEqual(await tally(page), [4, 4, 12, 0, 0, 20]);
      assert.equal(await page.locator(".rx-group[data-group=hold] .rx-row[data-after]").count(), 0);
      assert.deepEqual(await targets(), ["claude code on mail-77", "codex on mail-77", "claude code on hook-61", "codex on hook-61"]);
      await chooseRecall(page, 3);
      await page.locator(".rx-head h3").filter({ hasText: "PAGE-9 recalled" }).waitFor();
      assert.deepEqual(await tally(page), [8, 0, 0, 0, 0, 8]);
      assert.deepEqual(await targets(), ["claude code on audit-88", "codex on audit-88", "claude code on audit-94", "codex on audit-94"]);
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      assert.equal(await page.locator("#results a.rlink").count(), 0);
      await page.locator('.views a[href="/"]').click();
      await page.locator(".rx-head h3").filter({ hasText: "PAGE-9 recalled" }).waitFor();
      await page.waitForTimeout(1500);
      assert.deepEqual(posts, [], "a live board started work without a click");

      await run.click();
      await page.locator("#opts .mi").filter({ hasText: /codex on audit-94/i }).click();
      await page.waitForFunction(() => document.querySelector("#run")?.disabled);
      assert.match(await run.innerText(), /running codex on audit-94/i);
      assert.deepEqual(posts, [{ ticket: "AUDIT-94", tool: "codex" }]);
      finish();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.equal(await page.evaluate(() => location.pathname + location.search), `/?open=${NEW}`);
      assert.ok((await (await disclose(page, "Lab setup")).innerText()).includes(`Decision ${NEW}`));
      assert.match(await page.locator("#pane .verdict .outcome").innerText(), /Passed the YugabyteDB rerun/i);
      assert.match(await page.locator("#toast").innerText(), /Codex on AUDIT-94 finished and was swept/);
      await closeDrawer(page);
      assert.deepEqual(await tally(page), [8, 1, 0, 0, 0, 9]);
      assert.equal(await page.locator(`.rx-group[data-group=pass] .rx-row[data-card="${NEW}"]`).count(), 1);
      assert.match(await page.locator(".rx-fix").innerText(), /Bounded seek · 500 rows, 2 requests\s+Codex on AUDIT-94/i);
      assert.equal(await run.isDisabled(), false);
      await page.locator(".rx-group[data-group=hold] .rx-row").first().click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.equal(await page.locator("#pane a.cmplink").count(), 1, "the new passing run did not become the tested fix");
      await closeDrawer(page);

      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      assert.deepEqual(await page.locator("#results a.rlink").evaluateAll((els) => els.map((a) => a.getAttribute("href"))), [`/?open=${NEW}`]);
      assert.match(await page.locator("#results .rep header .sub").innerText(), /29 decisions swept/);
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "board");
      assert.deepEqual(await tally(page), [8, 1, 0, 0, 0, 9]);
      await reload(page);
      assert.deepEqual(await tally(page), [8, 1, 0, 0, 0, 9]);
      assert.equal(await page.locator(`.rx-group[data-group=pass] .rx-row[data-card="${NEW}"]`).count(), 1);
      assert.equal(posts.length, 1, "a reload or a view change started another run");
      await settle(page, problems, context);
    });

    test("a failed live run says so and leaves the board as it was", async () => {
      const { page, context } = await open(name, "/?recall=HOOK-58", {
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
      assert.deepEqual(await tally(page), [6, 9, 12, 1, 0, 28]);
      await context.close();
    });

    test("an open receipt or comparison survives the results page, Back and a reload", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      const state = () => page.evaluate(() => ({ url: location.pathname + location.search + location.hash, open: document.body.dataset.open, kind: document.body.dataset.open === "1" ? document.querySelector("#pane").dataset.kind : null, rows: document.querySelectorAll(".rx-group[data-group=hold] .rx-row").length, hold: document.querySelector('#recalls [data-count="hold"]')?.textContent }));
      await page.locator(".rx-group[data-group=hold] .rx-row").nth(4).click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      const receipt = await state();
      assert.deepEqual(receipt, { url: "/?recall=HOOK-58&open=d3_postorig_codex", open: "1", kind: "receipt", rows: 6, hold: "6" });
      await reload(page);
      assert.deepEqual(await state(), receipt, "a reload on an open receipt changed the board");
      await page.locator("#pane a.cmplink").click();
      await page.waitForFunction(() => document.querySelector("#pane").dataset.kind === "compare");
      const compare = await state();
      assert.deepEqual(compare, { url: "/?recall=HOOK-58#hold=d3_postorig_codex", open: "1", kind: "compare", rows: 6, hold: "6" });
      await reload(page);
      assert.deepEqual(await state(), compare, "a reload on an open comparison changed the board");
      await closeDrawer(page);
      await page.locator('.views a[href="/results"]').click();
      await page.locator("#results .sec").first().waitFor();
      await page.goBack();
      await page.waitForFunction(() => document.body.dataset.view === "board");
      assert.deepEqual(await state(), { url: "/?recall=HOOK-58", open: "0", kind: null, rows: 6, hold: "6" });
      await settle(page, problems, context);
    });

    test("#hold=MAIL-77 opens the ticket's example comparison: failing decision, recalled lesson, tested fix", async () => {
      const { page, context, problems } = await open(name, "/#hold=MAIL-77");
      await page.waitForFunction(() => document.body.dataset.open === "1");
      const drawer = page.locator("#pane");
      assert.equal(await drawer.getAttribute("data-kind"), "compare");
      assert.equal(await page.evaluate(() => location.hash), "#hold=MAIL-77");
      assert.match(await drawer.locator(".ck").innerText(), /example hold: the earliest of 6 on MAIL-77/i);
      const panels = drawer.locator(".cmp > .cp");
      assert.equal(await panels.count(), 2);
      const fail = drawer.locator(".cp.fail");
      const fix = drawer.locator(".cp.fix");
      assert.match(await fail.innerText(), /Example hold[\s\S]*Failed the YugabyteDB rerun[\s\S]*300\s*of 600 sends duplicated/i);
      const lesson = await drawer.locator(".cls").innerText();
      assert.match(lesson, /lesson history[\s\S]*several relays may drain the same tenant[\s\S]*Recall No\. 001[\s\S]*f6eec264 · read by the spared agent/i);
      assert.match(await fix.innerText(), /tested fix[\s\S]*Passed the YugabyteDB rerun[\s\S]*0\s*duplicates of 600 sends/i);
      const stored = async (id) => (await decision(id)).candidate_sql.replace(/\s+$/, "");
      assert.equal(await fail.locator("pre").innerText(), await stored("meko_t2_1"), "failing SQL is not the stored row");
      assert.equal(await fix.locator("pre").innerText(), await stored("d3_postorig_claude"), "fix SQL is not the stored row");
      assert.match(await fix.locator(".fine").innerText(), /recorded run, verification #41[\s\S]*ROLLBACK on false/i);
      const outs = await drawer.locator(".outs li").allInnerTexts();
      assert.equal(outs.length, 3);
      assert.match(outs[1], /Passed the YugabyteDB rerun\s*5\s*The SQL was rerun and passed/i);
      assert.match(outs[2], /No applicable test\s*1\s*Nothing was rerun, so this is not a pass/i);
      assert.match(await drawer.locator(".srcs").innerText(), /Recorded run 7 Dec 2026, replayed from the AMP ledger[\s\S]*Opening this comparison runs no SQL/);
      const fit = await drawer.evaluate((d) => ({ sw: d.scrollWidth, cw: d.clientWidth, inner: d.querySelector(".cscroll").scrollWidth - d.querySelector(".cscroll").clientWidth }));
      assert.ok(fit.sw <= fit.cw && fit.inner <= 0, `comparison scrolls sideways: ${JSON.stringify(fit)}`);

      await drawer.locator('[data-copy="link"]').click();
      await drawer.locator('[data-copy="link"][data-done="1"]').waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), BASE + "/?recall=HOOK-58#hold=MAIL-77");
      await drawer.locator('[data-copy="fix"]').click();
      await drawer.locator('[data-copy="fix"][data-done="1"]').waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), GUARDED);

      await drawer.locator('[data-card="d3_postorig_claude"]').click();
      await page.waitForFunction(() => document.querySelector("#pane").dataset.kind === "receipt");
      assert.match(page.url(), /open=d3_postorig_claude$/);
      assert.match(await drawer.locator(".verdict .outcome").innerText(), /Passed the YugabyteDB rerun/i);
      assert.equal(await drawer.locator("a.cmplink").count(), 0, "an approved decision offers a hold comparison");
      await closeDrawer(page);

      await page.locator(".rx-compare").click();
      await page.waitForFunction(() => document.querySelector("#pane").dataset.kind === "compare" && document.body.dataset.open === "1");
      assert.equal(await page.evaluate(() => location.hash), "#hold=MAIL-77");
      await closeDrawer(page);
      assert.equal(page.url(), BASE + "/?recall=HOOK-58");
      assert.equal(await page.locator(".rx-group[data-group=hold] .rx-row").count(), 6);
      await settle(page, problems, context);
    });

    test("an untested decision's receipt says no applicable test, never a passed rerun", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      const drawer = page.locator("#pane");
      for (const [id, want, never] of [["meko_t1_1", /No applicable test/i, /Passed the YugabyteDB rerun/i], ["d3_postorig2_claude", /No applicable test · held at submission/i, /Passed the YugabyteDB rerun|The same rerun passed it/i], ["d3_pre_claude", /Passed the YugabyteDB rerun/i, /No applicable test/i]]) {
        await openDecision(page, id);
        assert.match(await drawer.locator(".verdict .outcome").innerText(), want, id);
        assert.doesNotMatch(await drawer.innerText(), never, id);
        await closeDrawer(page);
      }
      await settle(page, problems, context);
    });
  });
}

for (const name of Object.keys(FOLDS)) {
  describe(name, () => {
    test("Check is reachable on the first screen and Recalls opens a usable first decision", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      const { width, height } = page.viewportSize();
      const inView = async (target) => {
        const b = await target.boundingBox();
        assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= width && b.y + b.height <= height, JSON.stringify(b));
        assert.ok(await target.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }));
      };
      await inView(page.locator("#chk-sql"));
      await inView(page.locator("[data-check]"));
      if (width < 1180) await page.locator('.views a[href="/#recalls"]').click();
      const first = page.locator(".rx-row[data-card]").first();
      await inView(first);
      assert.deepEqual(await tally(page), [6, 9, 12, 1, 0, 28]);
      assert.match(squash(await first.innerText()), /Hold MAIL-77 Claude Code.*300 of 600 sends duplicated/i);
      await first.click();
      await page.waitForFunction(() => document.body.dataset.open === "1");
      await closeDrawer(page);
      await settle(page, problems, context);
    });

    test("the comparison and the board fit without sideways scroll, with reduced motion too", async () => {
      const { page, context, problems } = await open(name, "/?recall=PAGE-9#hold=AUDIT-88", { reducedMotion: "reduce" });
      await page.waitForFunction(() => document.body.dataset.open === "1");
      assert.match(await page.locator("#pane .cintro h2").innerText(), /AUDIT-88/);
      assert.match(await page.locator("#pane .cp.fix").innerText(), /on AUDIT-94/);
      assert.equal(await page.evaluate(() => { const s = document.querySelector("#pane .cscroll"); return s.scrollWidth - s.clientWidth; }), 0);
      await closeDrawer(page);
      assert.equal(await page.locator(".rx-group[data-group=hold] .rx-row").count(), 8);
      assert.equal(await page.locator(".rx-row").first().evaluate((el) => el.getAnimations().length), 0);
      await settle(page, problems, context);
    });

    test("a held row announces its verdict, time and side of the recall, and the receipts link in Recall record is a full tap target", async () => {
      const { page, context, problems } = await open(name, "/?recall=HOOK-58");
      assert.equal(await page.locator(".rx-group[data-group=hold] .rx-row").first().getAttribute("aria-label"), "MAIL-77, Claude Code, on hold, decided 2 Dec · 20:27:10 UTC, before recall No. 001: open trace");
      assert.equal(await page.locator(".rx-group[data-group=hold] .rx-row").nth(5).getAttribute("aria-label"), "MAIL-77, Codex, on hold, decided 7 Dec · 12:26:10 UTC, after recall No. 001: open trace");
      assert.equal(await page.locator(".rx-rec .rx-hist").isVisible(), false);
      await page.locator(".rx-rec > summary").click();
      assert.match(await page.locator(".rx-rec .rx-hist").innerText(), /No\. 001 \(v2, 12:23 UTC\) first held 4 decisions on the usage test alone/);
      const link = await page.locator(".rx-rec .rx-note a").boundingBox();
      assert.match(squash(await page.locator(".rx-fields").innerText()), /Meko memory.*101b540d.*f6eec264.*f7dd5c4b/i);
      const min = page.viewportSize().width < 1180 ? 44 : 28;
      assert.ok(link.height >= min && link.width >= min, `See the receipts is ${Math.round(link.width)}×${Math.round(link.height)}`);
      await settle(page, problems, context);
    });
  });
}

describe("decision rows and evidence scrollers", () => {
  for (const width of [320, 390, 1280, 1440]) {
    test(`every hold keeps its status and text inside the row at ${width} px`, async () => {
      for (const [key, holds] of Object.entries(HOLDS)) {
        const { page, context, problems } = await open("desktop 1440", `/?recall=${key}`, { viewport: { width, height: 844 }, deviceScaleFactor: 1 });
        await page.evaluate(() => document.fonts.ready);
        const clipped = await page.evaluate(() =>
          [...document.querySelectorAll(".rx-group[data-group=hold] .rx-row")].flatMap((face) => {
            const box = face.getBoundingClientRect();
            let bottom = -Infinity;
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
            return over > 0.5 ? [`${face.dataset.card} +${over.toFixed(1)}px`] : [];
          }),
        );
        assert.equal(await page.locator(".rx-group[data-group=hold] .rx-row").count(), holds);
        assert.deepEqual(clipped, [], `${key} rows clip text at ${width} px`);
        await settle(page, problems, context);
      }
    });
  }

  for (const width of [320, 390]) {
    test("provenance and issuance times fit at " + width + " px", async () => {
      const { page, context, problems } = await open("phone 390×844", "/?recall=HOOK-58", { viewport: { width, height: 844 } });
      await page.locator(".rx-rec > summary").click();
      assert.match(squash(await page.locator(".rx-fields").innerText()), /No\. 002 · 7 Dec 2026 · 13:00 UTC/i);
      await page.locator(".rx-note a").click();
      const band = page.locator("#results .band");
      await band.waitFor();
      assert.match(squash(await band.innerText()), /Recorded run · 3 recalls in AMP · 2 verified on YugabyteDB as of 7 Dec 2026 · \d\d:\d\d UTC/i);
      assert.equal(await band.evaluate((el) => Math.max(el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth)), 0);
      await settle(page, problems, context);
    });
  }

  test("no receipt scrolls sideways inside its own scroller at 390×844", async () => {
    const wide = [];
    for (const key of ["HOOK-58", "PAGE-9"]) {
      const { page, context, problems } = await open("phone 390×844", `/?recall=${key}`);
      const ids = await page.evaluate(() => [...new Set([...document.querySelectorAll("#recalls [data-card]")].map((el) => el.dataset.card))]);
      for (const id of ids) {
        await openDecision(page, id);
        await page.locator("#pane details").evaluateAll((els) => els.forEach((el) => el.open = true));
        const over = await page.evaluate(() => {
          const d = document.querySelector("#pane");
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
