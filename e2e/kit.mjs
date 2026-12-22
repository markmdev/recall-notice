import { after, before } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./server.mjs";

const { chromium, devices } = await import(process.env.PLAYWRIGHT_PATH || "playwright");
const PORT = Number(process.env.E2E_PORT || 8799);
const KIND = process.env.E2E_SERVER || "fastapi";
export const BASE = `http://127.0.0.1:${PORT}`;
export const VIEWPORTS = {
  "desktop 1440": { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  "iPhone 13": { ...devices["iPhone 13"], defaultBrowserType: undefined },
};
export const FOLDS = {
  "desktop 1440×900": { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  "phone 390×844": { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

let server;
let browser;

export function rig() {
  before(async () => {
    server = await startServer({ port: PORT, kind: KIND });
    browser = await chromium.launch();
  });

  after(async () => {
    await browser?.close();
    await server?.stop();
  });
}

export async function open(name, path, { setup, ready = true, expectedStatus = 200, ...extra } = {}) {
  const context = await browser.newContext({ ...(VIEWPORTS[name] || FOLDS[name]), permissions: ["clipboard-read", "clipboard-write"], ...extra });
  const page = await context.newPage();
  if (setup) await setup(page);
  const problems = [];
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (expectedStatus === 404 && m.location().url === BASE + path && m.text().startsWith("Failed to load resource: the server responded with a status of 404")) return;
    problems.push("console: " + m.text());
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => problems.push(`failed: ${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => r.status() >= 400 && !(r.url() === BASE + path && r.request().isNavigationRequest() && r.status() === expectedStatus) && problems.push(`${r.status()}: ${r.url()}`));
  const response = await page.goto(BASE + path, { waitUntil: ready ? "load" : "domcontentloaded" });
  assert.equal(response.status(), expectedStatus, path);
  if (ready) {
    await page.waitForSelector("body[data-ready]");
    assert.equal(await page.evaluate(() => document.body.dataset.ready), "1", `${path} did not load the board`);
  }
  return { page, context, problems };
}

const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

export async function reload(page) {
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]');
}

export async function settle(page, problems, context) {
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await overflow(page), 0, "page scrolls sideways");
  assert.deepEqual(problems, []);
  await context.close();
}

export async function chooseRecall(page, id) {
  const select = page.locator(".rx-pick select");
  if (await select.isVisible()) await select.selectOption(String(id));
  else await page.locator('.rx-item[data-recall="' + id + '"]').click();
}

export const tally = (page) => page.evaluate(() => {
  const count = (id) => Number(document.querySelector('[data-count="' + id + '"]')?.textContent ?? 0);
  return [count("hold"), count("pass"), count("na"), count("submit"), count("reject"), Number(document.querySelector("[data-total]").dataset.total)];
});

export async function openDecision(page, id) {
  const row = page.locator('.rx-row[data-card="' + id + '"]');
  const group = row.locator("xpath=ancestor::details");
  if (!(await group.evaluate((el) => el.open))) await group.locator("summary").click();
  await row.click();
  await page.locator('#pane[data-kind="receipt"][data-shown="' + id + '"]').waitFor();
}

export async function checkCloseAtEnd(page) {
  const reachable = await page.locator("#pane [data-close]").evaluate((el) => {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return r.top >= document.querySelector(".bar").getBoundingClientRect().bottom && el.contains(hit);
  });
  assert.ok(reachable, "sticky navigation covers Close at the end of the page");
}

export async function disclose(page, name) {
  const group = page.locator("#pane details").filter({ has: page.locator("summary", { hasText: name }) });
  if (!(await group.evaluate((el) => el.open))) await group.locator("summary").click();
  return group;
}

export async function checkContrast(page, state) {
  const low = await page.evaluate(() => {
    const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const over = (color, base) => {
      paint.fillStyle = `rgb(${base.join(" ")})`;
      paint.fillRect(0, 0, 1, 1);
      paint.fillStyle = color;
      paint.fillRect(0, 0, 1, 1);
      return [...paint.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const light = (rgb) => {
      const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const behind = (el) => over(getComputedStyle(el).backgroundColor, el.parentElement ? behind(el.parentElement) : [255, 255, 255]);
    const out = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!n.textContent.trim() || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || el.closest("textarea, script, :disabled")) continue;
      const back = behind(el);
      const [a, b] = [light(over(getComputedStyle(el).color, back)), light(back)].sort((x, y) => y - x);
      const ratio = (a + 0.05) / (b + 0.05);
      if (ratio < 4.5) out.add(`${el.className || el.localName} "${n.textContent.trim().slice(0, 24)}" is ${ratio.toFixed(2)}:1`);
    }
    return [...out];
  });
  assert.deepEqual(low, [], state);
}

export async function measure(page, state) {
  const issues = await page.evaluate(async () => {
    const min = innerWidth === 390 ? 44 : 28;
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((a) => a.finished));
    const out = [];
    const visible = (el) => el.checkVisibility({ visibilityProperty: true }) && !el.closest("[inert]");
    const label = (el) => el.id || el.className || el.localName;
    if (document.documentElement.scrollWidth !== innerWidth) out.push("page scrolls sideways");
    if (/\/Users\/[^/\s]+\/|\b(?:sk-[\w-]{25,}|gh[pousr]_\w{30,}|github_pat_\w{40,}|AKIA[A-Z0-9]{16})\b/.test(document.body.innerText)) {
      out.push("private path or credential in rendered text");
    }
    for (const el of document.body.querySelectorAll("*")) {
      if (!(el instanceof HTMLElement) || !visible(el) || !el.clientWidth) continue;
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if ((r.left < -0.5 || r.right > innerWidth + 0.5) && !el.closest("pre")) out.push(label(el) + " leaves the viewport");
      const code = el.matches("pre,textarea") && style.overflowX === "auto";
      if (!code && el.scrollWidth > el.clientWidth && style.overflowX !== "visible" && style.textOverflow !== "ellipsis") {
        out.push(label(el) + " overflows by " + (el.scrollWidth - el.clientWidth) + "px");
      }
      if (el.scrollWidth > el.clientWidth && el.matches(".rx-table, .rx-main, table, #pane, .dscroll, .cscroll")) out.push(label(el) + " scrolls sideways");
      if (el.scrollHeight > el.clientHeight && ["hidden", "clip"].includes(style.overflowY) && !el.matches(".chk-gutter")) {
        out.push(label(el) + " clips content vertically");
      }
    }
    const top = scrollY;
    for (const el of document.querySelectorAll("button, a[href], summary, select, input, textarea, [tabindex='0']")) {
      if (!visible(el)) continue;
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const { x, y, width, height } = el.getBoundingClientRect();
      if (width < min || height < min) out.push(label(el) + " is " + width + "×" + height);
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      if (!el.contains(hit)) out.push(label(el) + " covered by " + (hit && label(hit)));
    }
    scrollTo({ top, behavior: "instant" });
    return out;
  });
  assert.deepEqual(issues, [], state + ": " + issues.join(", "));
}
