import { api } from "./api.js";
import { esc, parseTime, toolName, utcDay } from "./fmt.js";
import * as M from "./model.js";
import { ICON, arrivalTag, recallTab, renderBoard, tallyBlock } from "./board.js";
import { drawerHTML } from "./drawer.js";
import { renderResults } from "./results.js";

const B = document.body;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const COMPACT = matchMedia("(max-width: 820px)");
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)");
const BACKGROUND = ["header.bar", "#deck", "#ctl", "#board", "#results"];
const cssMs = (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
const S = { mode: "recorded", board: null, results: null, recalls: [], active: null, ctx: new Map(), details: new Map(), arrived: null, timers: [], openId: null, lastFocus: null, resultsDone: false, epoch: 0 };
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

function setQuery(params) {
  const u = new URL(location.href);
  for (const [k, v] of Object.entries(params)) {
    if (v == null) u.searchParams.delete(k);
    else u.searchParams.set(k, v);
  }
  history.replaceState(history.state, "", u.pathname + u.search);
}

function renderControls() {
  const live = !recorded();
  $("#ctl").innerHTML = `<div class="wrap">
    <div class="recalls" role="group" aria-label="Choose a recall">${S.recalls
      .map((r) => `<button class="rtab" data-recall="${r.recall_id}" aria-pressed="${r.recall_id === S.active}"><span class="no">${M.recallNo(r.recall_id)}</span><b>${esc(r.lesson_key)}</b><span class="d">${esc(recallTab(r, M.evidenceFor(S.results, r.lesson_key)))}</span></button>`)
      .join("")}</div>
    <div class="demo" role="group" aria-label="${live ? "Live actions" : "Recorded replay"}">
      <span class="dlabel">${live ? "Live · runs on click" : "Recorded replay"}</span>
      <button class="btn" data-act="reset" title="Back to before the recall">${ICON.reset}Reset</button>
      <button class="btn" data-act="replay" title="${live ? "Replays the stored recall, then waits for you to run an agent" : "Replay the stored recall, flip the tags, then bring in the stored post-recall runs"}">${ICON.play}Replay sequence</button>
      <button class="btn sim" data-act="simulate" aria-pressed="false">${ICON.agent}<span>Simulate post-recall agents</span></button>
    </div></div>`;
}

function syncControls() {
  B.dataset.arrived = S.arrived ? "1" : "0";
  $$("[data-recall]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.recall) === S.active)));
  const sim = $('[data-act="simulate"]');
  if (sim) {
    sim.setAttribute("aria-pressed", String(!!S.arrived));
    const ctx = activeCtx();
    const tools = ctx ? [...new Set(ctx.part.targets.map((t) => toolName(t.tool)))] : [];
    const who = ctx ? ctx.part.targets.map((t) => `${toolName(t.tool)} on ${t.ticket}`).join(" and ") : "";
    sim.title = recorded() ? `Brings in the stored runs of ${who} decided after a recall` : `Starts a real ${who} run against Meko and sweeps it`;
    const noun = tools.length === 1 ? tools[0] : "agents";
    sim.lastChild.textContent = S.arrived ? "Hide post-recall runs" : recorded() ? `Simulate post-recall ${noun}` : `Run live ${noun}`;
    if (S.arrived) sim.title = "Takes the post-recall runs back off the rail";
  }
}

function updateTally() {
  const ctx = activeCtx();
  $("#board .tallybox").innerHTML = tallyBlock(ctx, M.tallyOf(ctx.part, S.arrived));
}

function paintBoard() {
  const ctx = activeCtx();
  S.arrived = null;
  $("#board").innerHTML = renderBoard(ctx, M.tallyOf(ctx.part, null), { compact: COMPACT.matches });
  syncControls();
}

async function showArrivals() {
  const ctx = activeCtx();
  const epoch = S.epoch;
  const sim = $('[data-act="simulate"]');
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
      slot.innerHTML = arrivalTag(row, d, ctx);
      rows.push(row);
    }
    if (res.some((r) => r.mode === "live")) toast("Live agent run finished and swept.");
    S.arrived = rows;
    updateTally();
  } catch (err) {
    if (epoch === S.epoch) toast(`Simulation failed: ${err.message}`);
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
  const sim = $('[data-act="simulate"]');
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
  B.dataset.phase = "pre";
  setQuery({ state: "pre" });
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
  setQuery({ state: null });
  later(() => (B.dataset.seq = "0"), 3300);
  if (thenArrive && recorded()) later(showArrivals, 3200);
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
  const recall = S.recalls.find((r) => r.recall_id === id);
  setQuery({ recall: recall.lesson_key, state: null, open: null });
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

async function openCard(id) {
  const ctx = activeCtx();
  S.lastFocus = document.activeElement;
  S.openId = id;
  const d = await detail(id);
  if (S.openId !== id) return;
  const drawer = $("#drawer");
  drawer.innerHTML = drawerHTML(d, ctx, { phase: B.dataset.phase });
  drawer.scrollTop = 0;
  B.dataset.open = "1";
  setInert(true);
  setQuery({ open: id });
  drawer.focus({ preventScroll: true });
}

function setInert(on) {
  BACKGROUND.forEach((s) => $(s)?.toggleAttribute("inert", on));
}

function closeCard() {
  if (B.dataset.open !== "1") return;
  B.dataset.open = "0";
  setInert(false);
  S.openId = null;
  setQuery({ open: null });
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
  btn.innerHTML = `${ICON.check}Copied`;
  toast(btn.dataset.copy === "fix" ? (M.guardedClaim(activeCtx().fix?.detail.candidate_sql) ? "Guarded transaction copied." : "Tested candidate SQL copied.") : btn.dataset.copy === "raw" ? "Agent’s raw SQL copied." : "SQL copied.");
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
}

function navigate(href) {
  const u = new URL(href, location.href);
  history.pushState(null, "", u.pathname + (u.pathname === "/" ? location.search : ""));
  window.scrollTo(0, 0);
  route();
}

document.addEventListener("click", (e) => {
  const nav = e.target.closest("[data-nav]");
  if (nav && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
    e.preventDefault();
    navigate(nav.getAttribute("href"));
    return;
  }
  const card = e.target.closest("[data-card]");
  if (card) return void openCard(card.dataset.card);
  if (e.target.closest("[data-close]") || e.target.id === "scrim") return void closeCard();
  const cp = e.target.closest("[data-copy]");
  if (cp) {
    const fixSql = activeCtx().fix?.detail.candidate_sql;
    const sql = cp.dataset.copy === "fix" ? M.guardedClaim(fixSql) || fixSql : cp.dataset.copy === "raw" ? fixSql : S.details.get(S.openId)?.candidate_sql;
    if (sql) copyText(sql.trim() + "\n", cp);
    return;
  }
  const rt = e.target.closest("[data-recall]");
  if (rt) return void switchRecall(Number(rt.dataset.recall));
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act === "reset") reset();
  else if (act === "replay") replay();
  else if (act === "issue") issue();
  else if (act === "simulate") {
    clearTimers();
    bump();
    if (S.arrived) hideArrivals();
    else {
      if (B.dataset.phase === "pre") {
        B.dataset.seq = "0";
        B.dataset.phase = "recalled";
      }
      showArrivals();
    }
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeCard();
  else if (e.key === "Tab" && B.dataset.open === "1") trapTab(e);
});
COMPACT.addEventListener("change", (e) => $("#board .lrec")?.toggleAttribute("open", !e.matches));
addEventListener("popstate", route);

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
    B.dataset.phase = state === "pre" ? "pre" : "recalled";
    paintBoard();
    await route();
    if (recorded() && state === "beat2") await showArrivals();
    else if (recorded() && !state) later(showArrivals, 1600);
    if (q.get("open")) await openCard(q.get("open"));
    B.dataset.ready = "1";
  } catch (err) {
    $("#board").innerHTML = `<div class="error"><h2>Couldn’t load the board</h2><p>${esc(err.message)}</p></div>`;
    B.dataset.ready = "error";
  }
}

boot();
