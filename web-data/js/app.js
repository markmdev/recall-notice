import { api } from "./api.js";
import { esc, parseTime, toolName, utcDay } from "./fmt.js";
import * as M from "./model.js";
import * as Board from "./board.js";
import { unreachable } from "./check.js";
import * as Compare from "./compare.js";
import * as Drawer from "./drawer.js";
import * as Results from "./results.js";

const B = document.body;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const { ICON } = Board;
export const mounts = {
  check: $("#check"),
  recalls: $("#recalls"),
  pane: $("#pane"),
  results: $("#results"),
};
const boardRoot = mounts.recalls;
const docked = matchMedia("(min-width: 1180px)");
const STOPS = 'a[href], button:not([disabled]), summary, input, textarea, select, [tabindex]:not([tabindex="-1"])';
const S = { data: null, route: null, active: null, ctx: null, openId: null, compare: null, lastFocus: null, run: null, check: null, reported: null, refresh: null, placed: false, epoch: 0 };
const bump = () => ++S.epoch;

function mount(root, ctx, render, bind) {
  root.innerHTML = render(ctx);
  bind?.(root, ctx);
}

function surfaceContext(D) {
  return { board: D.board, results: D.results, details: D.details, recalls: D.recalls, openCard, openCompare, closeCard, selectRecall, toast };
}

const checkContext = () => ({
  get board() { return S.data.board; },
  get results() { return S.data.results; },
  get recalls() { return S.data.recalls; },
  contextFor, openCard, openCompare, toast,
});

async function contextFor(key) {
  const named = (D) => D.recalls.find((r) => r.lesson_key === key);
  const D = named(S.data) ? S.data : await refreshLedger();
  return named(D) ? buildCtx(D, named(D)) : null;
}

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
    recall: (D.recalls.find((r) => r.lesson_key === q.get("recall")) || M.defaultRecall(D.recalls)).recall_id,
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

const boardUrl = (pane = {}) => M.boardPath(S.data.recalls, { recall: recallOf(S.data, S.active), ...pane });

function pushRoute(url, fromBoard = null) {
  // WHY: each entry carries its own scrollY and popstate puts it back, unless closing the pane has already placed the row.
  history.scrollRestoration = "manual";
  history.replaceState({ ...history.state, scrollY: fromBoard?.scrollY ?? window.scrollY }, "");
  history.pushState(fromBoard ? { pane: true } : null, "", url);
}

function syncUrl(fromBoard) {
  if (B.dataset.view !== "board") return;
  const url = boardUrl({ open: S.openId, hold: S.compare });
  if (fromBoard && B.dataset.open !== "1" && (S.openId || S.compare)) {
    pushRoute(url, fromBoard);
  } else {
    const anchor = !S.openId && !S.compare && ["#check", "#recalls"].includes(location.hash) ? location.hash : "";
    if (url + anchor !== location.pathname + location.search + location.hash) history.replaceState(history.state, "", url + anchor);
  }
}

function keepFocus(root, render) {
  const el = root.contains(document.activeElement) ? document.activeElement : null;
  const again = el?.id ? `#${el.id}` : null;
  render();
  if (again) $(again, root)?.focus({ preventScroll: true });
}

function renderControls() {
  if (S.data.board.mode !== "live") return;
  const run = S.run;
  const busy = run && run.state !== "unread";
  const sweptBy = S.ctx ? M.recallNo(S.ctx.recall.recall_id) : "";
  const runs = (S.ctx?.targets || [])
    .map((t) => `<button class="mi" data-run-ticket="${esc(t.ticket)}" data-run-tool="${esc(t.tool)}">${ICON.agent}<span>${esc(toolName(t.tool))} on ${esc(t.ticket)}</span><small>Searches Meko and submits SQL; ${sweptBy} then sweeps it</small></button>`)
    .join("");
  const live = `<div class="demo">
      <button class="btn" id="run" popovertarget="opts"${busy ? " disabled" : ""}>${ICON.agent}<span>${busy ? `${run.state === "running" ? "Running" : "Loading"} ${esc(run.who)}…` : "Run live agent"}</span></button>
      <div class="menu" id="opts" popover role="group" aria-label="Start a real agent run"><span class="dlabel">Live · starts a real run</span>${runs}</div>
    </div>${run?.state === "unread" ? `<p class="runmsg"><span>${esc(run.who)} finished, but the board couldn’t reload: ${esc(run.error)}.</span><button class="btn" data-reload>Reload the board</button></p>` : ""}`;
  keepFocus($("#ctl"), () => ($("#ctl").innerHTML = `<div class="wrap">${live}</div>`));
  const menu = $("#opts");
  menu.addEventListener("toggle", positionMenu);
  menu.addEventListener("focusout", (e) => {
    if (!menu.contains(e.relatedTarget) && e.relatedTarget !== $("#run")) closeMenu();
  });
}

function positionMenu() {
  const menu = $("#opts:popover-open");
  if (!menu) return;
  const r = $("#run").getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight) return closeMenu();
  const top = r.bottom + 6 + menu.offsetHeight <= innerHeight ? r.bottom + 6 : r.top - menu.offsetHeight - 6;
  menu.style.top = Math.max(8, top) + "px";
  menu.style.left = Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8)) + "px";
}

function closeMenu() {
  const menu = $("#opts");
  if (menu?.matches(":popover-open")) menu.hidePopover();
}

function setView({ results, open, hold }) {
  B.dataset.view = results ? "results" : "board";
  $$("#check, #recalls").forEach((el) => (el.hidden = results));
  $("#ctl").hidden = results || S.data.board.mode !== "live";
  $("#results").hidden = !results;
  const active = results ? "/results" : open || hold || location.hash === "#recalls" ? "/#recalls" : "/";
  $$(".views a").forEach((a) => (a.getAttribute("href") === active ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  document.title = results ? "Results · Recall Notice" : "Recall Notice";
}

async function transition(route, fromBoard = null) {
  const D = S.data;
  const epoch = bump();
  S.route = route;
  S.placed = false;
  closeMenu();
  try {
    const r = await resolve(D, route);
    if (epoch !== S.epoch) return false;
    setView(r);
    if (r.results) {
      hideDrawer();
      await showResults(D);
      return epoch === S.epoch;
    }
    const board = boardRoot;
    if (S.active !== r.recall) board.setAttribute("aria-busy", "true");
    const ctx = await buildCtx(D, recallOf(D, r.recall));
    if (epoch !== S.epoch) return false;
    if (S.ctx !== ctx) {
      S.active = r.recall;
      S.ctx = ctx;
      if (!S.check) {
        const check = checkContext();
        mounts.check.innerHTML = Board.renderCheck(check);
        S.check = Board.bindCheck(mounts.check, check);
      }
      mount(board, { ...surfaceContext(D), ...ctx }, Board.renderRecalls, Board.bindRecalls);
      renderControls();
    }
    if (r.hold || r.open) {
      S.openId = r.open;
      S.compare = r.hold;
      syncUrl(fromBoard);
      showDrawer(ctx, r.hold ? "compare" : "receipt", r.hold || r.open, fromBoard);
    } else {
      hideDrawer();
      syncUrl();
    }
    return true;
  } finally {
    if (epoch === S.epoch) boardRoot.removeAttribute("aria-busy");
  }
}

async function restore(route, fromBoard = null) {
  const D = S.data;
  try {
    return await transition(route, fromBoard);
  } catch (err) {
    if (!unreachable(err)) throw err;
    if (S.route === route && S.data === D) showFailure(D, route, err);
    return false;
  }
}

function showFailure(D, route, err) {
  setView({ results: route.results });
  hideDrawer();
  const retry = () => go({});
  if (route.results) return void showState(mounts.results, "error", err.message, retry);
  S.active = null;
  S.ctx = null;
  const asked = M.boardPath(D.recalls, { recall: recallOf(D, route.recall), open: route.open, hold: route.hold });
  history.replaceState(history.state, "", asked);
  showState(boardRoot, "error", err.message, retry);
}

const go = (change) => restore({ ...readRoute(), ...change });
const selectRecall = (id) => go({ recall: Number(id), open: null, hold: null });
const openCard = (id, trigger) => openPane({ open: id, hold: null }, trigger);
const openCompare = (ref, trigger) => openPane({ hold: ref, open: null }, trigger);

function openPane(change, trigger = document.activeElement) {
  const fromBoard = mounts.pane.contains(trigger) ? null : { trigger, scrollY: window.scrollY };
  return restore({ ...readRoute(), ...change }, fromBoard);
}

function closeCard() {
  if (B.dataset.open !== "1") return;
  if (history.state?.pane) history.back();
  else go({ open: null, hold: null });
}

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

const routeIn = (D) => ({ ...S.route, recall: (recallOf(D, S.route.recall) || M.defaultRecall(D.recalls)).recall_id });

function wanted(D, run) {
  const route = routeIn(D);
  const untouched = S.epoch === run.launch && !mounts.check.contains(document.activeElement);
  return untouched && run.swept && D.cards.has(run.id) ? { ...route, open: run.id, hold: null } : route;
}

async function loadLedger(pick) {
  const D = await fetchLedger();
  let route;
  do {
    route = pick(D);
    await prepare(D, route);
  } while (JSON.stringify(route) !== JSON.stringify(pick(D)));
  return { D, route };
}

function adopt(D) {
  S.data = D;
  renderMode();
  S.check?.refresh();
}

function refreshLedger() {
  S.refresh ||= (async () => {
    const { D, route } = await loadLedger(routeIn);
    adopt(D);
    await restore(route);
    return D;
  })().finally(() => (S.refresh = null));
  return S.refresh;
}

function renderMode() {
  const mode = $("#mode");
  if (!mode) return;
  const { board } = S.data;
  const asOf = parseTime(board.as_of);
  mode.dataset.mode = board.mode;
  mode.lastChild.textContent = board.mode === "live" ? "Live AMP + Meko" : `Example data is a recorded run from ${utcDay(board.as_of)} ${asOf ? asOf.getUTCFullYear() : ""}`;
}

async function showRun() {
  const run = (S.run = { ...S.run, state: "loading" });
  renderControls();
  let D;
  let route;
  try {
    ({ D, route } = await loadLedger((next) => wanted(next, run)));
  } catch (err) {
    S.run = { ...run, state: "unread", error: err.message };
    renderControls();
    toast(`${run.who} finished, but the board couldn’t reload: ${err.message}`);
    return;
  }
  S.run = null;
  adopt(D);
  renderControls();
  const opensRun = route.open && route.open === run.id && S.epoch === run.launch && B.dataset.open !== "1";
  await restore(route, opensRun ? { scrollY: window.scrollY } : null);
  toast(run.swept ? `${run.who} finished and was swept.` : `${run.who} finished, but no recall sweep applied: ${run.reason}.`);
}

const scroller = (drawer) => $(".dscroll, .cscroll", drawer) || drawer;

function keepStill(el, change) {
  const top = el?.getClientRects().length ? el.getBoundingClientRect().top : null;
  change();
  if (top == null || !el.getClientRects().length) return;
  const moved = el.getBoundingClientRect().top - top;
  if (moved) window.scrollBy({ top: moved, behavior: "instant" });
}

function reveal(el) {
  const r = el.getBoundingClientRect();
  if (r.top < $("header.bar").getBoundingClientRect().bottom || r.bottom > innerHeight) el.scrollIntoView({ block: "nearest", behavior: "instant" });
}

const rowOf = (kind, id) => $(`[${kind === "compare" ? "data-hold" : "data-card"}="${CSS.escape(id)}"]`, boardRoot);

function showDrawer(ctx, kind, id, fromBoard) {
  const drawer = mounts.pane;
  const open = B.dataset.open === "1";
  const here = document.activeElement;
  const place = open && drawer.dataset.kind === kind && drawer.dataset.shown === id ? { top: scroller(drawer).scrollTop, stop: $$(STOPS, drawer).indexOf(here) } : null;
  const elsewhere = place && !fromBoard && here !== B && !drawer.contains(here);
  if (!open || fromBoard) S.lastFocus = fromBoard?.trigger || here;
  const pane = { ...surfaceContext(S.data), ...ctx, kind, id, detail: ctx.details.get(id) };
  keepStill(fromBoard?.trigger || rowOf(kind, id), () => {
    drawer.dataset.kind = kind;
    drawer.dataset.shown = id;
    drawer.setAttribute("aria-label", kind === "compare" ? "Hold comparison" : "Decision trace");
    if (kind === "compare") {
      mount(drawer, pane, Compare.renderCompare, Compare.bindCompare);
    } else {
      mount(drawer, pane, Drawer.renderDrawer, Drawer.bindDrawer);
    }
    drawer.hidden = false;
    drawer.scrollTop = 0;
    B.dataset.open = "1";
    syncModal();
  });
  if (place) scroller(drawer).scrollTop = place.top;
  if (!elsewhere) ((place && $$(STOPS, drawer)[place.stop]) || drawer).focus({ preventScroll: true });
}

function hideDrawer() {
  const kind = S.openId ? "receipt" : "compare";
  const shown = S.openId || S.compare;
  S.openId = null;
  S.compare = null;
  if (B.dataset.open !== "1") return;
  const trigger = S.lastFocus;
  S.lastFocus = null;
  const target = B.dataset.view !== "board" ? null : trigger && trigger !== B && trigger.getClientRects().length ? trigger : rowOf(kind, shown);
  keepStill(target, () => {
    B.dataset.open = "0";
    mounts.pane.hidden = true;
    syncModal();
    const group = target?.closest("details");
    if (group) group.open = true;
  });
  if (!target) return;
  target.focus({ preventScroll: true });
  reveal(target);
  S.placed = true;
  // WHY: a fragment traversal can reset focus after popstate has run.
  if (location.hash === "#recalls" || location.hash === "#check") requestAnimationFrame(() => {
    if (mounts.pane.hidden && document.activeElement === B) target.focus({ preventScroll: true });
  });
}

function syncModal() {
  const pane = mounts.pane;
  const modal = !pane.hidden && !docked.matches;
  for (const el of $$("header.bar, #check, #recalls, #ctl, #results, footer")) el.inert = modal;
  if (modal) {
    pane.setAttribute("role", "dialog");
    pane.setAttribute("aria-modal", "true");
    if (!pane.contains(document.activeElement)) pane.focus({ preventScroll: true });
  } else {
    pane.removeAttribute("role");
    pane.removeAttribute("aria-modal");
  }
}

docked.addEventListener("change", syncModal);

function trapTab(e) {
  const drawer = mounts.pane;
  const stops = $$(STOPS, drawer).filter((el) => el.getClientRects().length);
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

async function showResults(D) {
  if (S.reported === D) return;
  const el = $("#results");
  showState(el, "loading", "Loading evidence…");
  const sweeps = await reportOf(D);
  if (D !== S.data) return;
  mount(el, { ...surfaceContext(D), sweeps }, Results.renderResults, Results.bindResults);
  S.reported = D;
}

async function navigate(href) {
  const to = new URL(href, location.href);
  const here = location.pathname + location.search + location.hash;
  const named = to.pathname + to.search + to.hash;
  const section = ["/", "/#check", "/#recalls"].includes(named);
  const target = section ? boardUrl() + to.hash : named;
  if (target !== here) pushRoute(target);
  if (await restore(readRoute())) scrollToSection();
}

function scrollToSection() {
  const anchor = ["#check", "#recalls"].includes(location.hash) && $(location.hash);
  if (anchor) anchor.scrollIntoView();
  else window.scrollTo(0, 0);
}

document.addEventListener("click", (e) => {
  if (e.defaultPrevented) return;
  const nav = e.target.closest("[data-nav]");
  const plain = !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0;
  if (nav && plain && S.data) {
    e.preventDefault();
    navigate(nav.getAttribute("href"));
    return;
  }
  const run = e.target.closest("[data-run-ticket]");
  if (run) {
    closeMenu();
    return void runLive(run.dataset.runTicket, run.dataset.runTool);
  }
  if (e.target.closest("[data-reload]")) showRun();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeCard();
  else if (e.key === "Tab" && mounts.pane.hasAttribute("aria-modal")) trapTab(e);
});
addEventListener("scroll", positionMenu, { passive: true });
addEventListener("resize", positionMenu);
addEventListener("popstate", async ({ state }) => {
  if (!S.data || !(await restore(readRoute()))) return;
  if (state?.scrollY == null || S.placed) return;
  const epoch = S.epoch;
  requestAnimationFrame(() => {
    if (S.epoch === epoch) window.scrollTo({ top: state.scrollY, behavior: "instant" });
  });
});

function showState(root, state, message = "", retry) {
  mount(root, { state, message, retry }, Results.renderState, Results.bindState);
}

async function boot() {
  if (!["/", "/index.html", "/results"].includes(cleanPath(location.pathname))) {
    document.title = "Page not found · Recall Notice";
    B.dataset.view = "not-found";
    $("footer")?.remove();
    $$("#check, #ctl, #results").forEach((el) => (el.hidden = true));
    $$(".views [aria-current]").forEach((el) => el.removeAttribute("aria-current"));
    showState(boardRoot, "not-found");
    B.dataset.ready = "1";
    return;
  }
  try {
    showState(boardRoot, "loading", "Loading recalls…");
    adopt(await fetchLedger());
    await transition(readRoute());
    if (location.hash === "#check" || location.hash === "#recalls") scrollToSection();
    B.dataset.ready = "1";
  } catch (err) {
    showState(B.dataset.view === "results" ? mounts.results : boardRoot, "error", err.message);
    B.dataset.ready = "error";
  }
}

boot();
