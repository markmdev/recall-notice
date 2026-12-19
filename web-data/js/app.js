import { api } from "./api.js";
import { esc, parseTime, toolName, utcDay } from "./fmt.js";
import * as M from "./model.js";
import { ICON, arrivalTag, recallTab, renderBoard, tallyBlock } from "./board.js";
import { compareHTML } from "./compare.js";
import { drawerHTML } from "./drawer.js";
import { renderResults } from "./results.js";

const B = document.body;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)");
const BACKGROUND = ["header.bar", "#deck", "#ctl", "#board", "#results"];
const cssMs = (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
const S = { mode: "recorded", board: null, results: null, recalls: [], cards: new Set(), active: null, ctx: new Map(), building: new Map(), details: new Map(), arrived: null, wantArrivals: false, timers: [], openId: null, compare: null, lastFocus: null, resultsDone: false, epoch: 0 };
const recorded = () => S.mode === "recorded";
const bump = () => ++S.epoch;

const later = (fn, ms) => S.timers.push(setTimeout(fn, ms));
const clearTimers = () => {
  S.timers.forEach(clearTimeout);
  S.timers = [];
};

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("on"), 2200);
}

async function detail(id) {
  if (!S.details.has(id)) S.details.set(id, await api.decision(id));
  return S.details.get(id);
}

const recallOf = (id) => S.recalls.find((r) => r.recall_id === id);

function buildCtx(recall) {
  const id = recall.recall_id;
  if (!S.building.has(id)) {
    const build = async () => {
      const { sweep } = await api.sweep(id);
      await Promise.all(M.partition(S.board, sweep).rows.map((r) => detail(r.decision_id)));
      const ctx = M.makeCtx({ results: S.results, board: S.board, sweep, details: S.details, recall });
      S.ctx.set(id, ctx);
      return ctx;
    };
    S.building.set(
      id,
      build().catch((err) => {
        S.building.delete(id);
        throw err;
      }),
    );
  }
  return S.building.get(id);
}

const activeCtx = () => S.ctx.get(S.active);

const cleanPath = (path) => path.replace(/\/+$/, "") || "/";

function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch (err) {
    if (err instanceof URIError) return null;
    throw err;
  }
}

function readRoute() {
  const q = new URLSearchParams(location.search);
  const state = q.get("state");
  const results = cleanPath(location.pathname) === "/results";
  const hold = /^#hold=(.+)$/.exec(location.hash);
  return {
    results,
    recall: (S.recalls.find((r) => r.lesson_key === q.get("recall")) || S.recalls[0]).recall_id,
    state: state === "pre" || state === "recalled" ? state : "arrived",
    open: results ? null : q.get("open"),
    hold: results || !hold ? null : decode(hold[1]),
  };
}

async function ownerOf(recallId, has) {
  const named = await buildCtx(recallOf(recallId));
  if (has(named)) return named;
  return (await Promise.all(S.recalls.map(buildCtx))).find(has) || null;
}

async function resolve(route) {
  if (route.results) return route;
  if (route.hold) {
    const ctx = await ownerOf(route.recall, (c) => M.comparisonOf(c, route.hold));
    if (ctx) return { ...route, recall: ctx.recall.recall_id, open: null };
  }
  if (S.cards.has(route.open)) {
    const ctx = await ownerOf(route.recall, (c) => c.part.rows.some((r) => r.decision_id === route.open));
    if (ctx) return { ...route, recall: ctx.recall.recall_id, hold: null };
  }
  return { ...route, open: null, hold: null };
}

const stateOf = () => (B.dataset.phase === "pre" ? "pre" : recorded() && !S.wantArrivals ? "recalled" : null);

function boardUrl() {
  const recall = recallOf(S.active);
  const q = new URLSearchParams();
  if (recall && recall !== S.recalls[0]) q.set("recall", recall.lesson_key);
  const state = stateOf();
  if (state) q.set("state", state);
  if (S.openId) q.set("open", S.openId);
  const search = q.toString();
  return `/${search ? `?${search}` : ""}${S.compare ? `#hold=${encodeURIComponent(S.compare)}` : ""}`;
}

function syncUrl() {
  if (B.dataset.view !== "board") return;
  const url = boardUrl();
  if (url !== location.pathname + location.search + location.hash) history.replaceState(history.state, "", url);
}

function renderControls() {
  const live = !recorded();
  const group = live ? "Live · runs on click" : "Recorded replay";
  $("#ctl").innerHTML = `<div class="wrap">
    <div class="recalls" role="group" aria-label="Choose a recall">${S.recalls
      .map((r) => `<button class="rtab" data-recall="${r.recall_id}" aria-pressed="${r.recall_id === S.active}"><span class="no">${M.recallNo(r.recall_id)}</span><b>${esc(r.lesson_key)}</b><span class="d">${esc(recallTab(r, M.evidenceFor(S.results, r.lesson_key)))}</span></button>`)
      .join("")}</div>
    <div class="demo">
      <button class="btn" data-act="replay" title="${live ? "Replays the stored recall, then waits for you to run an agent" : "Replay the stored recall, flip the tags, then bring in the stored post-recall runs"}">${ICON.play}<span>Replay<span class="wide"> sequence</span></span></button>
      <button class="btn more" id="more" popovertarget="opts" aria-label="${group}: more actions">${ICON.more}</button>
      <div class="menu" id="opts" popover role="group" aria-label="${group}">
        <span class="dlabel">${group}</span>
        <button class="mi" data-act="reset">${ICON.reset}<span>Reset</span><small>Back to before the recall</small></button>
        <button class="mi sim" data-act="simulate" aria-pressed="false">${ICON.agent}<span>Simulate post-recall agents</span><small></small></button>
      </div>
    </div></div>`;
  const menu = $("#opts");
  menu.addEventListener("toggle", (e) => {
    if (e.newState !== "open") return;
    const r = $("#more").getBoundingClientRect();
    menu.style.top = `${r.bottom + 6}px`;
    menu.style.right = `${Math.max(8, innerWidth - r.right)}px`;
  });
  menu.addEventListener("focusout", (e) => {
    if (!menu.contains(e.relatedTarget) && e.relatedTarget !== $("#more")) closeMenu();
  });
}

const simButton = () => $('#opts [data-act="simulate"]');

function closeMenu() {
  const menu = $("#opts");
  if (menu?.matches(":popover-open")) menu.hidePopover();
}

function syncControls() {
  B.dataset.arrived = S.arrived ? "1" : "0";
  $$("[data-recall]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.recall) === S.active)));
  const sim = simButton();
  if (sim) {
    sim.setAttribute("aria-pressed", String(!!S.arrived));
    const ctx = activeCtx();
    const tools = ctx ? [...new Set(ctx.part.targets.map((t) => toolName(t.tool)))] : [];
    const who = ctx ? ctx.part.targets.map((t) => `${toolName(t.tool)} on ${t.ticket}`).join(" and ") : "";
    const noun = tools.length === 1 ? tools[0] : "agents";
    $("span", sim).textContent = S.arrived ? "Hide post-recall runs" : recorded() ? `Simulate post-recall ${noun}` : `Run live ${noun}`;
    $("small", sim).textContent = S.arrived ? "Takes the post-recall runs back off the rail" : recorded() ? `Brings in the stored runs of ${who} decided after a recall` : `Starts a real ${who} run against Meko and sweeps it`;
  }
}

function updateTally() {
  const ctx = activeCtx();
  const box = $("#board .tallybox");
  const tally = M.tallyOf(ctx.part, S.arrived);
  const shown = JSON.stringify(tally);
  if (box.dataset.shown === shown && !$(".tally[data-counting]", box)) return;
  box.dataset.shown = shown;
  box.innerHTML = tallyBlock(ctx, tally);
}

function paintBoard() {
  const ctx = activeCtx();
  S.arrived = null;
  $("#board").innerHTML = renderBoard(ctx, M.tallyOf(ctx.part, null), { live: !recorded() });
}

function setPhase(phase) {
  B.dataset.phase = phase;
  $$("#board .tag.flip").forEach((tag) => tag.setAttribute("aria-label", tag.dataset[phase === "pre" ? "pre" : "post"]));
}

function settle() {
  B.dataset.seq = "0";
  $("#board").removeAttribute("aria-busy");
  if (activeCtx() && $("#board .tallybox")) updateTally();
  const sim = simButton();
  if (sim) sim.disabled = false;
  syncControls();
}

async function showArrivals() {
  const ctx = activeCtx();
  const epoch = S.epoch;
  const sim = simButton();
  sim.disabled = true;
  try {
    const res = await Promise.all(ctx.part.targets.map((t) => api.simulate(t.ticket, t.tool)));
    if (epoch !== S.epoch) return;
    const decisions = res.flatMap((r) => r.decisions).sort((a, b) => (parseTime(a.card.decided_at)?.getTime() ?? 0) - (parseTime(b.card.decided_at)?.getTime() ?? 0));
    const rails = $("#board .rails");
    const slots = $$("[data-arrival]", rails);
    const rows = [];
    for (const d of decisions) {
      S.details.set(d.card.decision_id, d);
      api.remember(d);
      const receipt = M.receiptFor(d, ctx.recall.recall_id);
      const row = { decision_id: d.card.decision_id, card: d.card, new_verdict: receipt?.new_verdict ?? d.card.verdict, old_verdict: receipt?.old_verdict ?? d.card.original_verdict };
      let slot = slots.find((s) => s.dataset.arrival === row.decision_id) || slots.find((s) => !s.dataset.filled);
      if (!slot) {
        slot = document.createElement("div");
        slot.className = "slot";
        $$(".tags", rails).at(-1).append(slot);
      }
      slot.dataset.filled = "1";
      const focused = slot.contains(document.activeElement);
      slot.innerHTML = arrivalTag(row, d, ctx);
      if (focused) slot.firstElementChild.focus({ preventScroll: true });
      rows.push(row);
    }
    if (res.some((r) => r.mode === "live")) toast("Live agent run finished and swept.");
    S.arrived = rows;
    updateTally();
  } catch (err) {
    if (epoch === S.epoch) {
      S.wantArrivals = false;
      syncUrl();
      toast(`Simulation failed: ${err.message}`);
    }
  } finally {
    if (epoch === S.epoch) {
      sim.disabled = false;
      syncControls();
    }
  }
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

async function restore(route, { defer = false } = {}) {
  const epoch = bump();
  clearTimers();
  closeMenu();
  const r = await resolve(route);
  if (epoch !== S.epoch) return false;
  setView(r.results);
  if (r.results) {
    hideDrawer();
    settle();
    await showResults();
    return epoch === S.epoch;
  }
  const ctx = await buildCtx(recallOf(r.recall));
  if (epoch !== S.epoch) return false;
  if (S.active !== r.recall || !$("#board .notice") || (S.arrived && r.state !== "arrived")) {
    S.active = r.recall;
    paintBoard();
  }
  setPhase(r.state === "pre" ? "pre" : "recalled");
  S.wantArrivals = r.state === "arrived" && recorded();
  settle();
  if (r.hold) {
    S.openId = null;
    S.compare = r.hold;
    showDrawer(compareHTML(ctx, r.hold), "compare");
  } else if (r.open) {
    S.compare = null;
    S.openId = r.open;
    showDrawer(drawerHTML(S.details.get(r.open), ctx, { phase: B.dataset.phase }), "receipt");
  } else hideDrawer();
  syncUrl();
  if (S.wantArrivals && !S.arrived && !defer) await showArrivals();
  return epoch === S.epoch;
}

const go = (change) => restore({ ...readRoute(), ...change });
const openCard = (id) => go({ open: id, hold: null });
const openCompare = (ticket) => go({ hold: ticket, open: null });
const closeCard = () => B.dataset.open === "1" && go({ open: null, hold: null });
const reset = () => go({ state: "pre", open: null, hold: null });

function countHolds() {
  const ctx = activeCtx();
  updateTally();
  const n = ctx.part.held.length;
  if (!n || REDUCED.matches) return;
  const tally = $("#board .tally");
  const el = $('#board [data-count="hold"]');
  const total = M.tallyOf(ctx.part, S.arrived).hold;
  const at = (i) => cssMs("--flip-delay") + i * cssMs("--flip-step") + cssMs("--flip-dur") / 2;
  tally.dataset.counting = "1";
  el.textContent = String(total - n);
  for (let i = 0; i < n; i++) later(() => (el.textContent = String(total - n + i + 1)), at(i));
  later(() => delete tally.dataset.counting, at(n - 1) + cssMs("--flip-dur") / 2);
}

async function issue({ thenArrive = false } = {}) {
  const epoch = bump();
  clearTimers();
  const btn = $('[data-act="issue"]');
  if (btn) btn.disabled = true;
  try {
    await api.recall(M.recallKey(activeCtx().recall));
  } catch (err) {
    if (epoch === S.epoch) toast(`Recall failed: ${err.message}`);
    return;
  } finally {
    if (btn) btn.disabled = false;
  }
  if (epoch !== S.epoch) return;
  B.dataset.seq = "1";
  void B.offsetWidth;
  setPhase("recalled");
  S.wantArrivals = thenArrive && recorded();
  countHolds();
  syncUrl();
  later(() => (B.dataset.seq = "0"), 3300);
  if (S.wantArrivals) later(showArrivals, 3200);
}

async function replay() {
  if (await reset()) later(() => issue({ thenArrive: true }), 900);
}

async function switchRecall(id) {
  if (id === S.active) return void go({});
  const epoch = bump();
  clearTimers();
  closeMenu();
  settle();
  $("#board").setAttribute("aria-busy", "true");
  await buildCtx(recallOf(id));
  if (epoch !== S.epoch) return;
  S.active = id;
  paintBoard();
  setPhase(recorded() ? "pre" : "recalled");
  S.wantArrivals = false;
  settle();
  syncUrl();
  if (recorded()) await issue({ thenArrive: true });
}

async function toggleArrivals() {
  const shown = !!S.arrived;
  if ((await go({ state: shown ? "recalled" : "arrived", open: null, hold: null })) && !shown && !S.arrived) await showArrivals();
}

function showDrawer(html, kind) {
  const drawer = $("#drawer");
  if (B.dataset.open !== "1") S.lastFocus = document.activeElement;
  drawer.innerHTML = html;
  drawer.dataset.kind = kind;
  drawer.setAttribute("aria-label", kind === "compare" ? "Hold comparison" : "Decision trace");
  drawer.scrollTop = 0;
  B.dataset.open = "1";
  setInert(true);
  drawer.focus({ preventScroll: true });
}

function hideDrawer() {
  S.openId = null;
  S.compare = null;
  if (B.dataset.open !== "1") return;
  B.dataset.open = "0";
  setInert(false);
  S.lastFocus?.focus?.({ preventScroll: true });
}

function setInert(on) {
  BACKGROUND.forEach((s) => $(s)?.toggleAttribute("inert", on));
}

function trapTab(e) {
  const drawer = $("#drawer");
  const stops = $$('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])', drawer);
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
  toast(COPIED[btn.dataset.copy](activeCtx()));
}

function copySource(kind) {
  if (kind === "link") return location.href;
  const fixSql = activeCtx().fix?.detail.candidate_sql;
  const sql = kind === "fix" ? M.guardedClaim(fixSql) || fixSql : kind === "raw" ? fixSql : S.details.get(S.openId)?.candidate_sql;
  return sql ? `${sql.trim()}\n` : null;
}

async function showResults() {
  const el = $("#results");
  if (S.resultsDone) return;
  el.innerHTML = `<p class="loading">Loading receipts…</p>`;
  const ctxs = await Promise.all(S.recalls.map(buildCtx));
  const after = S.board.cards.filter((c) => c.after_recall);
  await Promise.all(after.map((c) => detail(c.decision_id)));
  const sweeps = new Map(ctxs.map((c) => [c.recall.recall_id, c.part.rows]));
  el.innerHTML = renderResults({ results: S.results, board: S.board, details: S.details, recalls: S.recalls, sweeps });
  S.resultsDone = true;
}

function navigate(href) {
  const results = cleanPath(new URL(href, location.href).pathname) === "/results";
  if (results !== (B.dataset.view === "results")) history.pushState(null, "", results ? "/results" : boardUrl());
  window.scrollTo(0, 0);
  restore(readRoute());
}

document.addEventListener("click", (e) => {
  const nav = e.target.closest("[data-nav]");
  const plain = !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0;
  if (nav && plain && S.recalls.length) {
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
  if (rt) return void switchRecall(Number(rt.dataset.recall));
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  closeMenu();
  if (act === "reset") reset();
  else if (act === "replay") replay();
  else if (act === "issue") issue();
  else if (act === "simulate" || act === "arrive") toggleArrivals();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeCard();
  else if (e.key === "Tab" && B.dataset.open === "1") trapTab(e);
});
addEventListener("scroll", closeMenu, { passive: true });
addEventListener("popstate", () => S.recalls.length && restore(readRoute()));
addEventListener("hashchange", () => S.recalls.length && restore(readRoute()));

async function boot() {
  try {
    const [board, results] = await Promise.all([api.board(), api.results()]);
    S.board = board;
    S.results = results;
    S.mode = board.mode === "live" ? "live" : "recorded";
    B.dataset.mode = S.mode;
    const mode = $("#mode");
    mode.dataset.mode = board.mode;
    const asOf = parseTime(board.as_of);
    mode.lastChild.textContent = board.mode === "live" ? "Live AMP + Meko" : `Recorded AMP + Meko run · ${utcDay(board.as_of)} ${asOf ? asOf.getUTCFullYear() : ""}`;
    S.recalls = M.latestRecalls(results);
    if (!S.recalls.length) throw new Error("no verified recall in the ledger yet");
    S.cards = new Set(board.cards.map((c) => c.decision_id));
    S.wantArrivals = recorded();
    renderControls();
    const route = readRoute();
    const staged = recorded() && !route.results && !route.open && !route.hold && !new URLSearchParams(location.search).has("state");
    if ((await restore(route, { defer: staged })) && staged) later(showArrivals, 1600);
    B.dataset.ready = "1";
  } catch (err) {
    $("#board").innerHTML = `<div class="error"><h2>Couldn’t load the board</h2><p>${esc(err.message)}</p></div>`;
    B.dataset.ready = "error";
  }
}

boot();
