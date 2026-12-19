import { after, before } from "node:test";
import assert from "node:assert/strict";
import { chromium, devices } from "playwright";
import { startServer } from "./server.mjs";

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

export async function open(name, path, { setup, ready = true, ...extra } = {}) {
  const context = await browser.newContext({ ...(VIEWPORTS[name] || FOLDS[name]), permissions: ["clipboard-read", "clipboard-write"], ...extra });
  const page = await context.newPage();
  if (setup) await setup(page);
  const problems = [];
  page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => problems.push(`failed: ${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => r.status() >= 400 && problems.push(`${r.status()}: ${r.url()}`));
  await page.goto(BASE + path, { waitUntil: ready ? "load" : "domcontentloaded" });
  if (ready) {
    await page.waitForSelector("body[data-ready]");
    assert.equal(await page.evaluate(() => document.body.dataset.ready), "1", `${path} did not load the board`);
  }
  return { page, context, problems };
}

export const phase = (page) => page.evaluate(() => document.body.dataset.phase);
export const counted = (page) => page.waitForFunction(() => !document.querySelector("#board .tally[data-counting]"));
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

export async function menu(page, act) {
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator("#more").click();
  await page.locator(`#opts [data-act="${act}"]`).click();
}

export async function reload(page) {
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]');
  await page.waitForTimeout(2200);
}

export async function settle(page, problems, context) {
  await page.waitForTimeout(300);
  assert.equal(await overflow(page), 0, "page scrolls sideways");
  assert.deepEqual(problems, []);
  await context.close();
}
