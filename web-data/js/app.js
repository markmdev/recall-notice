import { api } from "./api.js";
import { esc, parseTime, toolName, utcDay } from "./fmt.js";
import * as M from "./model.js";
import { ICON, recallTab, renderBoard } from "./board.js";
import { compareHTML } from "./compare.js";
import { drawerHTML } from "./drawer.js";
import { renderResults } from "./results.js";

const B = document.body;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const BACKGROUND = ["header.bar", "#deck", "#ctl", "#board", "#results"];
const STOPS = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';
const S = { data: null, route: null, active: null, ctx: null, openId: null, compare: null, lastFocus: null, run: null, reported: null, epoch: 0 };
const bump = () => ++S.epoch;

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("on"), Math.max(2200, msg.length * 60));
}

async function fetchLedger() {
  const [board, results] = await Promise.all([api.board(), api.results()]);
  const recalls = M.latestRecalls(results);
  if (!recalls.length) throw new Error("no recall has been issued in this ledger yet");
  return { board, results, recalls, cards: new Set(board.cards.map((c) => c.decision_id)), details: new Map(), loading: new Map(), building: new Map(), report: null };
}

function detail(D, id) {
  if (!D.loading.has(id)) {
    D.loading.set(
      id,
      api.decision(id).then(
        (d) => {
          D.details.set(id, d);
          return d;
        },
        (err) => {
          D.loading.delete(id);
          throw err;
        },
      ),
    );
  }
  return D.loading.get(id);
}

const recallOf = (D, id) => D.recalls.find((r) => r.recall_id === id);

function buildCtx(D, recall) {
  const id = recall.recall_id;
  if (!D.building.has(id)) {
    const build = async () => {
      const { sweep, run_targets: targets } = await api.sweep(id);
      await Promise.all(M.partition(D.board, sweep).rows.map((r) => detail(D, r.decision_id)));
      return M.makeCtx({ results: D.results, board: D.board, sweep, details: D.details, recall, targets });
    };
    D.building.set(
      id,
      build().catch((err) => {
        D.building.delete(id);
        throw err;
      }),
    );
  }
  return D.building.get(id);
}

const cleanPath = (path) => path.replace(/\/+$/, "") || "/";

function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch (err) {
    if (err instanceof URIError) return null;
    throw err;
  }
}

function reportOf(D) {
  if (!D.report) {
    const build = async () => {
      const ctxs = await Promise.all(D.recalls.map((r) => buildCtx(D, r)));
      await Promise.all(D.board.cards.filter((c) => c.after_recall).map((c) => detail(D, c.decision_id)));
      return new Map(ctxs.map((c) => [c.recall.recall_id, c.part.rows]));
    };
    D.report = build().catch((err) => {
      D.report = null;
      throw err;
    });
  }
  return D.report;
}

function readRoute(D = S.data) {
  const q = new URLSearchParams(location.search);
  const results = cleanPath(location.pathname) === "/results";
  const hold = /^#hold=(.+)$/.exec(location.hash);
  return {
    results,
    recall: (D.recalls.find((r) => r.lesson_key === q.get("recall")) || D.recalls[0]).recall_id,
    open: results ? null : q.get("open"),
    hold: results || !hold ? null : decode(hold[1]),
  };
}

async function ownerOf(D, recallId, has) {
  const named = await buildCtx(D, recallOf(D, recallId));
  if (has(named)) return named;
  return (await Promise.all(D.recalls.map((r) => buildCtx(D, r)))).find(has) || null;
}

async function resolve(D, route) {
  if (route.results) return route;
  if (route.hold) {
    const ctx = await ownerOf(D, route.recall, (c) => M.comparisonOf(c, route.hold));
    if (ctx) return { ...route, recall: ctx.recall.recall_id, open: null };
  }
  if (D.cards.has(route.open)) {
    const ctx = await ownerOf(D, route.recall, (c) => c.part.rows.some((r) => r.decision_id === route.open));
    if (ctx) return { ...route, recall: ctx.recall.recall_id, hold: null };
  }
  return { ...route, open: null, hold: null };
}

async function prepare(D, route) {
  const r = await resolve(D, route);
  await (r.results ? reportOf(D) : buildCtx(D, recallOf(D, r.recall)));
}

const boardUrl = () => M.boardPath(S.data.recalls, { recall: recallOf(S.data, S.active), open: S.openId, hold: S.compare });

function syncUrl() {
  if (B.dataset.view !== "board") return;
  const url = boardUrl();
  if (url !== location.pathname + location.search + location.hash) history.replaceState(history.state, "", url);
}

function keepFocus(root, render) {
  const el = root.contains(document.activeElement) ? document.activeElement : null;
  const again = el?.id ? `#${el.id}` : el?.dataset.recall ? `[data-recall="${el.dataset.recall}"]` : null;
  render();
  if (again) $(again, root)?.focus({ preventScroll: true });
}

function renderControls() {
  const D = S.data;
  const run = S.run;
  const busy = run && run.state !== "unread";
  const tabs = D.recalls
    .map((r) => `<button class="rtab" data-recall="${r.recall_id}" aria-pressed="${r.recall_id === S.active}"><span class="no">${M.recallNo(r.recall_id)}</span><b>${esc(r.lesson_key)}</b><span class="d">${esc(recallTab(r, M.evidenceFor(D.results, r.lesson_key).scan))}</span></button>`)
    .join("");
  const sweptBy = S.ctx ? M.recallNo(S.ctx.recall.recall_id) : "";
  const runs = (S.ctx?.targets || [])
    .map((t) => `<button class="mi" data-run-ticket="${esc(t.ticket)}" data-run-tool="${esc(t.tool)}">${ICON.agent}<span>${esc(toolName(t.tool))} on ${esc(t.ticket)}</span><small>Searches Meko and submits SQL; ${sweptBy} then sweeps it</small></button>`)
    .join("");
  const live = D.board.mode === "live"
    ? `<div class="demo">
      <button class="btn" id="run" popovertarget="opts"${busy ? " disabled" : ""}>${ICON.agent}<span>${busy ? `${run.state === "running" ? "Running" : "Loading"} ${esc(run.who)}…` : "Run live agent"}</span></button>
      <div class="menu" id="opts" popover role="group" aria-label="Start a real agent run"><span class="dlabel">Live · starts a real run</span>${runs}</div>
    </div>${run?.state === "unread" ? `<p class="runmsg"><span>${esc(run.who)} finished, but the board couldn’t reload: ${esc(run.error)}.</span><button class="btn" data-reload>Reload the board</button></p>` : ""}`
    : "";
  keepFocus($("#ctl"), () => ($("#ctl").innerHTML = `<div class="wrap"><div class="recalls" role="group" aria-label="Choose a recall">${tabs}</div>${live}</div>`));
  const menu = $("#opts");
  if (!menu) return;
  menu.addEventListener("toggle", (e) => {
    if (e.newState !== "open") return;
    const r = $("#run").getBoundingClientRect();
    menu.style.top = `${r.bottom + 6}px`;
    menu.style.right = `${Math.max(8, innerWidth - r.right)}px`;
  });
  menu.addEventListener("focusout", (e) => {
    if (!menu.contains(e.relatedTarget) && e.relatedTarget !== $("#run")) closeMenu();
  });
}

function closeMenu() {
  const menu = $("#opts");
  if (menu?.matches(":popover-open")) menu.hidePopover();
}

function setView(results) {
  B.dataset.view = results ? "results" : "board";
  $("#board").hidden = results;
  $("#ctl").hidden = results;
  $("#deck").hidden = results;
  $("#results").hidden = !results;
  $$(".views a").forEach((a) => (a.getAttribute("href") === (results ? "/results" : "/") ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  document.title = results ? "Results · Recall Notice" : "Recall Notice";
}

async function restore(route) {
  const D = S.data;
  const epoch = bump();
  S.route = route;
  closeMenu();
  const r = await resolve(D, route);
  if (epoch !== S.epoch) return false;
  setView(r.results);
  if (r.results) {
    hideDrawer();
    await showResults(D);
    return epoch === S.epoch;
  }
  const board = $("#board");
  if (S.active !== r.recall) board.setAttribute("aria-busy", "true");
  const ctx = await buildCtx(D, recallOf(D, r.recall));
  if (epoch !== S.epoch) return false;
  if (S.ctx !== ctx) {
    S.active = r.recall;
    S.ctx = ctx;
    board.innerHTML = renderBoard(ctx);
    renderControls();
  }
  board.removeAttribute("aria-busy");
  if (r.hold) {
    S.openId = null;
    S.compare = r.hold;
    showDrawer(compareHTML(ctx, r.hold), "compare", r.hold);
  } else if (r.open) {
    S.compare = null;
    S.openId = r.open;
    showDrawer(drawerHTML(D.details.get(r.open), ctx), "receipt", r.open);
  } else hideDrawer();
  syncUrl();
  return true;
}

const go = (change) => restore({ ...readRoute(), ...change });
const openCard = (id) => go({ open: id, hold: null });
const openCompare = (ref) => go({ hold: ref, open: null });
const closeCard = () => B.dataset.open === "1" && go({ open: null, hold: null });

async function runLive(ticket, tool) {
  const who = `${toolName(tool)} on ${ticket}`;
  S.run = { who, state: "running", launch: S.epoch };
  renderControls();
  let res;
  try {
    res = await api.run(ticket, tool);
  } catch (err) {
    S.run = null;
    renderControls();
    toast(`Live run failed: ${err.message}`);
    return;
  }
  S.run = { ...S.run, id: res.decisions[0]?.card.decision_id ?? null, swept: res.swept, reason: res.reason };
  await showRun();
}

function wanted(D, run) {
  const route = { ...S.route, recall: (recallOf(D, S.route.recall) || D.recalls[0]).recall_id };
  const untouched = S.epoch === run.launch;
  return untouched && run.swept && D.cards.has(run.id) ? { ...route, open: run.id, hold: null } : route;
}

async function showRun() {
  const run = (S.run = { ...S.run, state: "loading" });
  renderControls();
  let D;
  let route;
  try {
    D = await fetchLedger();
    do {
      route = wanted(D, run);
      await prepare(D, route);
    } while (JSON.stringify(route) !== JSON.stringify(wanted(D, run)));
  } catch (err) {
    S.run = { ...run, state: "unread", error: err.message };
    renderControls();
    toast(`${run.who} finished, but the board couldn’t reload: ${err.message}`);
    return;
  }
  S.run = null;
  S.data = D;
  renderControls();
  await restore(route);
  toast(run.swept ? `${run.who} finished and was swept.` : `${run.who} finished, but no recall sweep applied: ${run.reason}.`);
}

const scroller = (drawer) => $(".dscroll, .cscroll", drawer);

function showDrawer(html, kind, id) {
  const drawer = $("#drawer");
  const open = B.dataset.open === "1";
  const place = open && drawer.dataset.kind === kind && drawer.dataset.shown === id ? { top: scroller(drawer).scrollTop, stop: $$(STOPS, drawer).indexOf(document.activeElement) } : null;
  if (!open) S.lastFocus = document.activeElement;
  drawer.innerHTML = html;
  drawer.dataset.kind = kind;
  drawer.dataset.shown = id;
  drawer.setAttribute("aria-label", kind === "compare" ? "Hold comparison" : "Decision trace");
  drawer.scrollTop = 0;
  B.dataset.open = "1";
  setInert(true);
  if (place) scroller(drawer).scrollTop = place.top;
  ((place && $$(STOPS, drawer)[place.stop]) || drawer).focus({ preventScroll: true });
}

function hideDrawer() {
  const shown = S.openId || S.compare;
  S.openId = null;
  S.compare = null;
  if (B.dataset.open !== "1") return;
  B.dataset.open = "0";
  setInert(false);
  if (S.lastFocus?.isConnected && S.lastFocus.getClientRects().length) S.lastFocus.focus({ preventScroll: true });
  else $(`#board [data-card="${CSS.escape(shown)}"]`)?.focus();
}

function setInert(on) {
  BACKGROUND.forEach((s) => $(s)?.toggleAttribute("inert", on));
}

function trapTab(e) {
  const drawer = $("#drawer");
  const stops = $$(STOPS, drawer);
  if (!stops.length) return;
  const here = document.activeElement;
  const inside = drawer.contains(here) && here !== drawer;
  if (e.shiftKey && (!inside || here === stops[0])) {
    e.preventDefault();
    stops.at(-1).focus();
  } else if (!e.shiftKey && (!inside || here === stops.at(-1))) {
    e.preventDefault();
    stops[0].focus();
  }
}

const COPIED = { fix: (ctx) => (M.guardedClaim(ctx.fix?.detail.candidate_sql) ? "Guarded transaction copied." : "Tested candidate SQL copied."), raw: () => "Agent’s raw SQL copied.", link: () => "Link copied.", self: () => "SQL copied." };

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (!ok) {
      toast(`Copy failed: ${err.message}`);
      return;
    }
  }
  btn.dataset.done = "1";
  btn.innerHTML = `${ICON.check}<span>Copied</span>`;
  toast(COPIED[btn.dataset.copy](S.ctx));
}

function copySource(kind) {
  if (kind === "link") return location.href;
  const fixSql = S.ctx.fix?.detail.candidate_sql;
  const sql = kind === "fix" ? M.guardedClaim(fixSql) || fixSql : kind === "raw" ? fixSql : S.data.details.get(S.openId)?.candidate_sql;
  return sql ? `${sql.trim()}\n` : null;
}

async function showResults(D) {
  if (S.reported === D) return;
  const el = $("#results");
  el.innerHTML = `<p class="loading">Loading receipts…</p>`;
  const sweeps = await reportOf(D);
  if (D !== S.data) return;
  el.innerHTML = renderResults({ results: D.results, board: D.board, details: D.details, recalls: D.recalls, sweeps });
  S.reported = D;
}

function navigate(href) {
  const to = new URL(href, location.href);
  const here = location.pathname + location.search + location.hash;
  const named = to.pathname + to.search + to.hash;
  const target = cleanPath(to.pathname) === "/results" ? "/results" : named !== "/" ? named : B.dataset.view === "results" ? boardUrl() : here;
  if (target !== here) history.pushState(null, "", target);
  window.scrollTo(0, 0);
  restore(readRoute());
}

document.addEventListener("click", (e) => {
  const nav = e.target.closest("[data-nav]");
  const plain = !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0;
  if (nav && plain && S.data) {
    e.preventDefault();
    navigate(nav.getAttribute("href"));
    return;
  }
  const hold = e.target.closest("[data-hold]");
  if (hold && plain) {
    e.preventDefault();
    return void openCompare(hold.dataset.hold);
  }
  const card = e.target.closest("[data-card]");
  if (card) return void openCard(card.dataset.card);
  if (e.target.closest("[data-close]") || e.target.id === "scrim") return void closeCard();
  const cp = e.target.closest("[data-copy]");
  if (cp) {
    const text = copySource(cp.dataset.copy);
    if (text) copyText(text, cp);
    return;
  }
  const rt = e.target.closest("[data-recall]");
  if (rt) return void go({ recall: Number(rt.dataset.recall), open: null, hold: null });
  const run = e.target.closest("[data-run-ticket]");
  if (run) {
    closeMenu();
    return void runLive(run.dataset.runTicket, run.dataset.runTool);
  }
  if (e.target.closest("[data-reload]")) showRun();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeCard();
  else if (e.key === "Tab" && B.dataset.open === "1") trapTab(e);
});
addEventListener("scroll", closeMenu, { passive: true });
addEventListener("popstate", () => S.data && restore(readRoute()));
addEventListener("hashchange", () => S.data && restore(readRoute()));

async function boot() {
  try {
    S.data = await fetchLedger();
    const { board } = S.data;
    const mode = $("#mode");
    mode.dataset.mode = board.mode;
    const asOf = parseTime(board.as_of);
    mode.lastChild.textContent = board.mode === "live" ? "Live AMP + Meko" : `Recorded AMP + Meko run · ${utcDay(board.as_of)} ${asOf ? asOf.getUTCFullYear() : ""}`;
    await restore(readRoute());
    B.dataset.ready = "1";
  } catch (err) {
    $("#board").innerHTML = `<div class="error"><h2>Couldn’t load the board</h2><p>${esc(err.message)}</p></div>`;
    B.dataset.ready = "error";
  }
}

boot();
