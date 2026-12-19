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
const S = { mode: "recorded", board: null, results: null, recalls: [], active: null, ctx: new Map(), details: new Map(), arrived: null, wantArrivals: false, timers: [], openId: null, compare: null, lastFocus: null, resultsDone: false, epoch: 0 };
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

async function buildCtx(recall) {
  if (S.ctx.has(recall.recall_id)) return S.ctx.get(recall.recall_id);
  const { sweep } = await api.sweep(recall.recall_id);
  const part = M.partition(S.board, sweep);
  await Promise.all([...part.held, ...M.fixCandidates(part.rows)].map((r) => detail(r.decision_id)));
  const ctx = M.makeCtx({ results: S.results, board: S.board, sweep, details: S.details, recall });
  S.ctx.set(recall.recall_id, ctx);
  return ctx;
}

const activeCtx = () => S.ctx.get(S.active);

const holdInHash = () => {
  const m = /^#hold=(.+)$/.exec(location.hash);
  return m ? decodeURIComponent(m[1]) : null;
};

const replayState = () => (B.dataset.phase === "pre" ? "pre" : recorded() && !S.wantArrivals ? "recalled" : null);

function syncUrl() {
  if (B.dataset.view !== "board") return;
  const recall = S.recalls.find((r) => r.recall_id === S.active);
  const q = new URLSearchParams();
  if (recall && recall !== S.recalls[0]) q.set("recall", recall.lesson_key);
  const state = replayState();
  if (state) q.set("state", state);
  if (S.openId) q.set("open", S.openId);
  const search = q.toString();
  history.replaceState(history.state, "", `/${search ? `?${search}` : ""}${S.compare ? `#hold=${encodeURIComponent(S.compare)}` : ""}`);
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
  $("#board .tallybox").innerHTML = tallyBlock(ctx, M.tallyOf(ctx.part, S.arrived));
}

function paintBoard() {
  const ctx = activeCtx();
  S.arrived = null;
  $("#board").innerHTML = renderBoard(ctx, M.tallyOf(ctx.part, null), { live: !recorded() });
  syncControls();
}

async function showArrivals() {
  const ctx = activeCtx();
  const epoch = S.epoch;
  const sim = simButton();
  sim.disabled = true;
  S.wantArrivals = true;
  syncUrl();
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
      toast(`Simulation failed: ${err.message}`);
    }
  } finally {
    if (epoch === S.epoch) {
      sim.disabled = false;
      syncControls();
    }
  }
}

function hideArrivals() {
  if (!S.arrived) return;
  const phase = B.dataset.phase;
  paintBoard();
  B.dataset.phase = phase;
}

function freeSimulate() {
  const sim = simButton();
  if (sim) sim.disabled = false;
  syncControls();
}

function reset() {
  bump();
  clearTimers();
  closeCard();
  freeSimulate();
  B.dataset.seq = "0";
  hideArrivals();
  S.wantArrivals = false;
  B.dataset.phase = "pre";
  syncUrl();
}

function countHolds() {
  const ctx = activeCtx();
  const tally = $("#board .tally");
  const el = $('#board [data-count="hold"]');
  const n = ctx.part.held.length;
  if (!tally || !el || !n) return;
  const total = Number(el.textContent);
  const at = (i) => (REDUCED.matches ? 0 : cssMs("--flip-delay") + i * cssMs("--flip-step") + cssMs("--flip-dur") / 2);
  tally.dataset.counting = "1";
  el.textContent = String(total - n);
  for (let i = 0; i < n; i++) later(() => (el.textContent = String(total - n + i + 1)), at(i));
  later(() => delete tally.dataset.counting, at(n - 1) + (REDUCED.matches ? 0 : cssMs("--flip-dur") / 2));
}

async function issue({ thenArrive = false } = {}) {
  clearTimers();
  const epoch = S.epoch;
  const ctx = activeCtx();
  const btn = $('[data-act="issue"]');
  if (btn) btn.disabled = true;
  try {
    await api.recall(M.recallKey(ctx.recall));
  } catch (err) {
    if (epoch === S.epoch) toast(`Recall failed: ${err.message}`);
    return;
  } finally {
    if (btn) btn.disabled = false;
  }
  if (epoch !== S.epoch) return;
  B.dataset.seq = "1";
  void B.offsetWidth;
  B.dataset.phase = "recalled";
  countHolds();
  S.wantArrivals = thenArrive && recorded();
  syncUrl();
  later(() => (B.dataset.seq = "0"), 3300);
  if (S.wantArrivals) later(showArrivals, 3200);
}

function replay() {
  reset();
  later(() => issue({ thenArrive: true }), 900);
}

async function switchRecall(id) {
  if (id === S.active) return;
  const epoch = bump();
  clearTimers();
  closeCard();
  freeSimulate();
  S.active = id;
  S.wantArrivals = recorded();
  const recall = S.recalls.find((r) => r.recall_id === id);
  syncUrl();
  syncControls();
  $("#board").setAttribute("aria-busy", "true");
  await buildCtx(recall);
  if (epoch !== S.epoch) return;
  B.dataset.seq = "0";
  B.dataset.phase = recorded() ? "pre" : "recalled";
  paintBoard();
  $("#board").removeAttribute("aria-busy");
  if (recorded()) await issue({ thenArrive: true });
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
  syncUrl();
  drawer.focus({ preventScroll: true });
}

async function openCard(id) {
  const ctx = activeCtx();
  S.compare = null;
  S.openId = id;
  const d = await detail(id);
  if (S.openId !== id) return;
  showDrawer(drawerHTML(d, ctx, { phase: B.dataset.phase }), "receipt");
}

async function openCompare(ticket) {
  let ctx = activeCtx();
  if (!M.comparisonOf(ctx, ticket)) {
    const others = await Promise.all(S.recalls.map(buildCtx));
    const found = others.find((c) => M.comparisonOf(c, ticket));
    if (!found) return;
    await switchRecall(found.recall.recall_id);
    ctx = found;
  }
  S.openId = null;
  S.compare = ticket;
  showDrawer(compareHTML(ctx, ticket), "compare");
}

function setInert(on) {
  BACKGROUND.forEach((s) => $(s)?.toggleAttribute("inert", on));
}

function closeCard() {
  if (B.dataset.open !== "1") return;
  B.dataset.open = "0";
  setInert(false);
  S.openId = null;
  S.compare = null;
  syncUrl();
  S.lastFocus?.focus?.({ preventScroll: true });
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

async function route() {
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const results = path === "/results";
  if (B.dataset.view !== (results ? "results" : "board")) {
    bump();
    clearTimers();
    if (S.board) {
      S.wantArrivals = !!S.arrived;
      freeSimulate();
    }
  }
  B.dataset.view = results ? "results" : "board";
  $("#board").hidden = results;
  $("#ctl").hidden = results;
  $("#deck").hidden = results;
  $("#results").hidden = !results;
  $$(".views a").forEach((a) => (a.getAttribute("href") === (results ? "/results" : "/") ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  document.title = results ? "Results · Recall Notice" : "Recall Notice";
  closeCard();
  if (results) await showResults();
  else if (S.board) {
    const hold = holdInHash();
    syncUrl();
    if (hold) await openCompare(hold);
  }
}

function navigate(href) {
  const u = new URL(href, location.href);
  history.pushState(null, "", u.pathname);
  window.scrollTo(0, 0);
  route();
}

function toggleArrivals() {
  clearTimers();
  bump();
  if (S.arrived) {
    hideArrivals();
    S.wantArrivals = false;
    syncUrl();
    return;
  }
  if (B.dataset.phase === "pre") {
    B.dataset.seq = "0";
    B.dataset.phase = "recalled";
  }
  showArrivals();
}

document.addEventListener("click", (e) => {
  const nav = e.target.closest("[data-nav]");
  const plain = !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0;
  if (nav && plain) {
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
addEventListener("popstate", route);
addEventListener("hashchange", () => {
  const hold = holdInHash();
  if (hold && hold !== S.compare) openCompare(hold);
  else if (!hold && S.compare) closeCard();
});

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
    const q = new URLSearchParams(location.search);
    const want = S.recalls.find((r) => r.lesson_key === q.get("recall")) || S.recalls[0];
    S.active = want.recall_id;
    renderControls();
    await buildCtx(want);
    const state = q.get("state");
    const open = q.get("open");
    const arrive = recorded() && (!state || state === "beat2");
    B.dataset.phase = state === "pre" ? "pre" : "recalled";
    S.wantArrivals = arrive;
    paintBoard();
    await route();
    S.wantArrivals = arrive;
    if (arrive && (state || B.dataset.view !== "board")) await showArrivals();
    else if (arrive) later(showArrivals, 1600);
    if (open && !S.compare) await openCard(open);
    B.dataset.ready = "1";
  } catch (err) {
    $("#board").innerHTML = `<div class="error"><h2>Couldn’t load the board</h2><p>${esc(err.message)}</p></div>`;
    B.dataset.ready = "error";
  }
}

boot();
