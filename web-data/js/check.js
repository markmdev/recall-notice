import { ApiError } from "./api.js";
import { esc, num, parseTime, plural, utcDay } from "./fmt.js";
import { comparisonOf, guardedClaim, lessonOf, relayCollision, scanDepth, verificationFor } from "./model.js";
import { copyText, fixCopy } from "./drawer.js";

export const CLI_COMMAND = "uv run recall-notice check-sql examples/mail-77-outbox.sql";
export const CLI_OUTPUT = `{
 "lesson": null,
 "test": null,
 "relied_on_recalled_premise": false,
 "can_verify": true,
 "verdict": "clear",
 "reason": "submitted SQL does not depend on any recalled premise",
 "file": "mail-77-outbox.sql"
}
`;
export const VERIFY_COMMAND = "uv run recall-notice check-sql query.sql --verify";
export const PR_WORKFLOW = `name: recall-check
on: pull_request
jobs:
  check-sql:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: astral-sh/setup-uv@v6
      - run: uv sync --frozen
      - run: ${CLI_COMMAND}
`;

const TABS = [
  { id: "paste", label: "Paste SQL" },
  { id: "cli", label: "CLI" },
  { id: "pr", label: "Pull-request check" },
];
const STATE = { hold: "Hold", clear: "Clear", cant_check: "Can’t check" };
const STARTERS = 2;
const STALE = "SQL edited — run Check SQL to update";
const NO_SQL = "Paste a SQL statement to check.";

const KEYWORDS = new Set("ALL AND ANY AS ASC BEGIN BETWEEN BY CASE COMMIT CREATE CROSS DELETE DESC DISTINCT DROP ELSE END EXCEPT EXISTS FALSE FETCH FOR FROM FULL GROUP HAVING ILIKE IN INDEX INNER INSERT INTERSECT INTO IS JOIN LEFT LIKE NOT NULL ON OR ORDER OUTER RETURNING RIGHT ROLLBACK ROW ROWS SELECT SET TABLE THEN TRUE UNION UPDATE USING VALUES WHEN WHERE WITH".split(" "));
const TOKEN = /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:[^']|'')*(?:'|$)|\$(?:[A-Za-z_]\w*)?\$[\s\S]*?(?:\$(?:[A-Za-z_]\w*)?\$|$))|("(?:[^"]|"")*(?:"|$))|(\$\d+)|\b(FOR\s+(?:NO\s+KEY\s+UPDATE|KEY\s+SHARE|UPDATE|SHARE)|SKIP\s+LOCKED|NOWAIT|LIMIT|OFFSET)\b|\b(\d+(?:\.\d+)?)\b|([A-Za-z_]\w*)/gi;
const TOKEN_CLASS = ["c", "s", "i", "p", "l", "n"];

// WHY: the coloured layer sits under the textarea, so changing a character would misplace the caret.
export function highlightSql(sql) {
  let out = "";
  let at = 0;
  for (const m of sql.matchAll(TOKEN)) {
    const kind = TOKEN_CLASS[m.slice(1, 7).findIndex((g) => g != null)] || (KEYWORDS.has(m[0].toUpperCase()) ? "k" : sql[m.index + m[0].length] === "(" ? "f" : "");
    out += esc(sql.slice(at, m.index)) + (kind ? `<span class="t-${kind}">${esc(m[0])}</span>` : esc(m[0]));
    at = m.index + m[0].length;
  }
  return out + esc(sql.slice(at));
}

const decidedAt = (card) => parseTime(card.decided_at)?.getTime() ?? 0;

export function starters({ board, results, recalls }) {
  return recalls
    .flatMap((recall) => {
      const chain = new Set(results.recalls.filter((r) => r.lesson_key === recall.lesson_key).map((r) => r.recall_id));
      const first = board.cards.filter((c) => chain.has(c.flipped_by_recall_id)).sort((a, b) => decidedAt(a) - decidedAt(b))[0];
      if (!first) return [];
      const title = lessonOf(results, recall.lesson_key)?.title || recall.lesson_key;
      return [{ lesson: recall.lesson_key, ticket: first.ticket, label: title.split(":")[0].trim() }];
    })
    .slice(0, STARTERS);
}

export function starterSql(recallCtx) {
  const first = recallCtx.part.held[0];
  return first ? recallCtx.details.get(first.decision_id)?.candidate_sql?.trimEnd() || null : null;
}

function measure(verification) {
  const c = relayCollision(verification);
  if (c) return { kind: "collision", bad: c.dup, total: c.sent, lease: c.lease };
  const s = scanDepth(verification);
  if (s) return { kind: "scan", rows: s.candidate.rows, page: s.page ?? s.candidate.returned, requests: s.candidate.requests };
  return null;
}

const LAB_TABLE = /\bFROM\s+(?:\w+\.)?(email_outbox|webhook_outbox|audit_events)\b/i;

function sharesTable(sql, fixSql) {
  const table = LAB_TABLE.exec(fixSql)?.[1];
  return Boolean(table) && new RegExp(`\\bFROM\\s+(?:"?\\w+"?\\s*\\.\\s*)?"?${table}\\b`, "i").test(sql);
}

export function holdEvidence(recallCtx, sql) {
  const { part, details, recall, fix } = recallCtx;
  const pasted = sql.trim();
  const exact = part.held.find((r) => details.get(r.decision_id)?.candidate_sql?.trim() === pasted);
  const row = exact || part.held[0] || null;
  const fixSql = fix?.detail.candidate_sql || null;
  const guarded = guardedClaim(fixSql);
  const ref = row && [exact?.decision_id, row.card.ticket].find((x) => x && comparisonOf(recallCtx, x));
  return {
    lesson: recall.lesson_key,
    recalledAt: recall.recalled_at,
    reopened: part.held.length,
    example: row && { ticket: row.card.ticket, exact: Boolean(exact) },
    test: row ? measure(verificationFor(details.get(row.decision_id), recall.recall_id)) : null,
    fix: fix ? measure(fix.verification) : null,
    fixSql: guarded || fixSql,
    guarded: Boolean(guarded),
    fixTicket: fix?.card.ticket ?? null,
    fixFits: sharesTable(sql, fixSql),
    open: ref ? { kind: "compare", ref } : row ? { kind: "card", ref: row.decision_id } : null,
  };
}

const sentence = (s) => {
  const t = String(s || "").trim();
  if (!t) return "";
  const cased = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(cased) ? cased : `${cased}.`;
};

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

const MEASURED = {
  collision: {
    share: (m) => (m.total ? m.bad / m.total : 0),
    failed: (m) => `<b>${num(m.bad)} of ${num(m.total)}</b> sends duplicated on YugabyteDB`,
    fixed: (m) => `<b>${num(m.bad)} of ${num(m.total)}</b> sends duplicated${m.lease ? ` with lease <code>${esc(m.lease)}</code> taken first` : ""}`,
  },
  scan: {
    share: (m) => (m.rows ? (m.rows - m.page) / m.rows : 0),
    failed: (m) => `<b>${num(m.rows)} rows</b> read for a ${num(m.page)}-row page on YugabyteDB`,
    fixed: (m) => `<b>${num(m.rows)} rows</b> read for the same page${m.requests == null ? "" : `, in ${plural(m.requests, "request")}`}`,
  },
};

function bar(kind, m) {
  const share = kind === "failed" ? MEASURED[m.kind].share(m) : 0;
  const width = share > 0 ? clamp(Math.round(share * 100), 3, 97) : 0;
  return `<span class="chk-bar ${kind}" aria-hidden="true"><i style="width:${width}%"></i></span>`;
}

const measured = (kind, m) => `<dd class="chk-num">${bar(kind, m)}<span>${MEASURED[m.kind][kind](m)}</span></dd>`;

const head = (verdict, line) =>
  `<header class="chk-vhead"><span class="chk-state" data-verdict="${verdict}"><i class="chk-dot"></i>${STATE[verdict]}</span><h2>${line}</h2></header>`;

const words = (command) => command.split(" ").map((w) => `<span>${esc(w)}</span>`).join(" ");

const scope = (result) =>
  `<p class="chk-foot">This check read the SQL without running it. ${result.can_verify
    ? `To rerun yours on YugabyteDB:<code class="chk-cmd">${words(VERIFY_COMMAND)}</code>`
    : "The YugabyteDB lab can rerun only row-lock claims on <code>email_outbox</code> and <code>webhook_outbox</code>, and reads of <code>audit_events</code>."}</p>`;

const copyFix = (e) => (e.fixFits ? fixCopy(e.guarded) : { label: `Copy ${esc(e.fixTicket)} fix`, done: `${e.fixTicket} fix copied.` });

function holdHTML(result, e) {
  const when = e ? utcDay(e.recalledAt) : "";
  const rows = [`<dt>Why</dt><dd>${esc(sentence(result.reason))} <span class="chk-quiet">That advice is lesson <code>${esc(result.lesson)}</code>.</span></dd>`];
  if (e?.test) rows.push(`<dt>${e.example.exact ? "Database test" : `${esc(e.example.ticket)} test`}</dt>${measured("failed", e.test)}`);
  if (e?.fix) rows.push(`<dt>${e.example?.exact ? "Tested fix" : `${esc(e.fixTicket)} fix`}</dt>${measured("fixed", e.fix)}`);
  if (e?.reopened) rows.push(`<dt>Same mistake</dt><dd>${e.reopened === 1 ? "1 approved change was" : `${num(e.reopened)} approved changes were`} reopened for it</dd>`);
  const source = e?.example && e.test
    ? `<p class="chk-quiet chk-source">${e.example.exact ? `This exact SQL was approved in ${esc(e.example.ticket)}, then reopened.` : `Numbers are from ${esc(e.example.ticket)}, the first approved change reopened for this mistake. Your SQL was not run.`}</p>`
    : "";
  const actions = [
    e?.fixSql ? `<button class="btn" type="button" data-check-copy="fix">${copyFix(e).label}</button>` : "",
    e?.open ? `<button class="btn" type="button" data-evidence>Open evidence</button>` : "",
  ].join("");
  return `${head("hold", `Built on advice that was recalled${when ? ` on ${when}` : ""}.`)}
    <dl class="chk-facts">${rows.join("")}</dl>
    ${source}
    ${actions ? `<div class="chk-actions">${actions}</div>` : ""}
    ${scope(result)}`;
}

function clearHTML(result, recalls) {
  const keys = recalls.map((r) => `<code>${esc(r.lesson_key)}</code>`);
  const list = keys.length > 1 ? `${keys.slice(0, -1).join(", ")} and ${keys.at(-1)}` : keys.join("");
  return `${head("clear", "None of the recalled lessons apply to this SQL.")}
    <p class="chk-body">Checked against ${plural(recalls.length, "recalled lesson")}${list ? `: ${list}` : ""}.</p>
    ${scope(result)}`;
}

function cantHTML(result) {
  if (!result.held_at_submission) {
    const said = result.message && result.message !== NO_SQL ? esc(result.message).replace(/&#39;/g, "’") : "There’s no SQL to check yet.";
    return `${head("cant_check", said)}
      <p class="chk-body">Paste a statement into the editor, or start from one of the examples.</p>`;
  }
  return `${head("cant_check", "A lease in this SQL can’t be evaluated.")}
    <p class="chk-body chk-reason">${esc(sentence(result.reason))}</p>
    <p class="chk-body chk-quiet">A change like this is held when it is submitted. Give the lease a fixed class, then check again.</p>`;
}

export function renderVerdict(result, { evidence = null, recalls = [] } = {}) {
  const body = result.verdict === "hold" ? holdHTML(result, evidence) : result.verdict === "clear" ? clearHTML(result, recalls) : cantHTML(result);
  return `<div class="chk-v" data-verdict="${esc(result.verdict)}"${result.lesson ? ` data-lesson="${esc(result.lesson)}"` : ""}>${body}</div>`;
}

export function renderFailure(message) {
  return `<div class="chk-v" data-verdict="failed" role="alert">${head("cant_check", "The check didn’t run.")}
    <p class="chk-body chk-reason">${esc(sentence(message))}</p>
    <p class="chk-body chk-quiet">Your SQL is still in the editor. Check it again.</p></div>`;
}

export function renderPrompt() {
  const answer = (verdict, text) => `<li><span class="chk-state" data-verdict="${verdict}"><i class="chk-dot"></i>${STATE[verdict]}</span><span>${text}</span></li>`;
  return `<div class="chk-v" data-verdict="none"><header class="chk-vhead"><h2>Check a statement to get one of three answers</h2></header>
    <ul class="chk-answers">
      ${answer("hold", "It builds on advice that was recalled. You get the database test and the tested fix.")}
      ${answer("clear", "None of the recalled lessons apply.")}
      ${answer("cant_check", "There is no SQL, or a lease key is still a placeholder.")}
    </ul></div>`;
}

const tab = (t, i) =>
  `<button class="chk-tab" type="button" role="tab" id="chk-tab-${t.id}" data-tab="${t.id}" aria-controls="chk-panel-${t.id}" aria-selected="${i === 0}"${i ? ' tabindex="-1"' : ""}>${t.label}</button>`;

const panel = (id, body, shown = false) => `<div class="chk-panel" role="tabpanel" id="chk-panel-${id}" aria-labelledby="chk-tab-${id}"${shown ? "" : " hidden"}>${body}</div>`;

const starterChips = (ctx) => starters(ctx).map((s) => `<button class="chk-chip" type="button" data-starter="${esc(s.lesson)}">${esc(s.label)}</button>`).join("");

export function renderCheck(ctx) {
  const chips = starterChips(ctx);
  return `<section class="chk" aria-labelledby="chk-title"><div class="wrap chk-grid">
    <div class="chk-ask">
      <h1 id="chk-title">Is this SQL built on advice that was recalled?</h1>
      <p class="chk-sub">Paste a statement to check it against every lesson that has been recalled, with the database test behind each one.</p>
      <div class="chk-input">
        <div class="chk-tabs" role="tablist" aria-label="Ways to check">${TABS.map(tab).join("")}</div>
        ${panel("paste", `<div class="chk-editor"><div class="chk-gutter" aria-hidden="true">1</div><div class="chk-field"><textarea id="chk-sql" class="chk-sql" aria-label="SQL to check" placeholder="Paste a SQL statement" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off"></textarea><pre class="chk-hl" aria-hidden="true" tabindex="-1"><code></code></pre></div></div>
          <div class="chk-run">
            <button class="btn chk-go" type="button" data-check aria-keyshortcuts="Meta+Enter Control+Enter">Check SQL<kbd>⌘↵</kbd></button>
            <div class="chk-start"${chips ? "" : " hidden"}><span>Start from</span><span class="chk-chips">${chips}</span></div>
          </div>`, true)}
        ${panel("cli", `<pre class="chk-code" tabindex="0" aria-label="Command and what it prints"><code class="chk-in">${esc(CLI_COMMAND)}</code>\n<code class="chk-out">${esc(CLI_OUTPUT)}</code></pre>
          <div class="chk-run"><button class="btn" type="button" data-check-copy="cli">Copy command</button><p class="chk-hint">Run it from a clone of the repository, pointed at your own SQL file. Add <code>--verify</code> to rerun SQL on the lab’s <code>email_outbox</code>, <code>webhook_outbox</code> or <code>audit_events</code> tables.</p></div>`)}
        ${panel("pr", `<pre class="chk-code" tabindex="0" aria-label="Workflow"><code>${esc(PR_WORKFLOW)}</code></pre>
          <div class="chk-run"><button class="btn" type="button" data-check-copy="pr">Copy workflow</button><p class="chk-hint">Save it under <code>.github/workflows</code> and point the last step at the SQL your pull request changes. The check fails when that SQL builds on a recalled lesson.</p></div>`)}
      </div>
    </div>
    <section class="chk-verdict" aria-label="Verdict" aria-live="polite">${renderPrompt()}</section>
  </div></section>`;
}

async function postCheck(sql, signal) {
  const res = await fetch("/api/check-sql", { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ sql }), signal });
  const body = await res.json().catch((err) => {
    if (err instanceof SyntaxError) return {};
    throw err;
  });
  if (!res.ok) throw new ApiError(res.status, body.detail || body.error || res.statusText);
  return body;
}

export const unreachable = (err) => err instanceof ApiError || (err instanceof TypeError && /fetch|network|load/i.test(err.message));

const COPIED = { cli: "Command copied.", pr: "Workflow copied." };

export function bindCheck(container, ctx) {
  const root = container.querySelector(".chk");
  const editor = root.querySelector("#chk-sql");
  const gutter = root.querySelector(".chk-gutter");
  const layer = root.querySelector(".chk-hl");
  const verdict = root.querySelector(".chk-verdict");
  const tabs = [...root.querySelectorAll("[role=tab]")];
  let shown = null;
  let checked = null;
  let request = null;
  let turn = 0;
  let lines = 1;

  if (!/mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform)) root.querySelector(".chk-go kbd").textContent = "Ctrl ↵";

  function follow() {
    gutter.scrollTop = layer.scrollTop = editor.scrollTop;
    layer.scrollLeft = editor.scrollLeft;
  }

  function paint() {
    const n = editor.value.split("\n").length;
    if (n !== lines) {
      lines = n;
      gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join("\n");
    }
    layer.firstChild.innerHTML = `${highlightSql(editor.value)}\n`;
    follow();
  }

  function select(next, focus = false) {
    for (const t of tabs) {
      const on = t === next;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      root.querySelector(`#${t.getAttribute("aria-controls")}`).hidden = !on;
    }
    if (focus) next.focus();
  }

  function mark() {
    const stale = checked != null && editor.value !== checked;
    if (stale === verdict.hasAttribute("data-stale")) return;
    verdict.toggleAttribute("data-stale", stale);
    verdict.querySelector(".chk-stale")?.remove();
    if (stale) verdict.insertAdjacentHTML("afterbegin", `<p class="chk-stale"><i class="chk-dot"></i>${STALE}</p>`);
    for (const b of verdict.querySelectorAll("button")) b.disabled = stale;
  }

  function show(html, { evidence = null, sql = null, quiet = false } = {}) {
    shown = evidence;
    checked = sql;
    verdict.removeAttribute("data-stale");
    verdict.innerHTML = html;
    if (quiet) verdict.firstElementChild.style.animation = "none";
    const box = verdict.getBoundingClientRect();
    if (box.top >= 0 && box.bottom <= innerHeight) return;
    verdict.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  function supersede() {
    request?.abort();
    request = null;
    verdict.removeAttribute("aria-busy");
    return ++turn;
  }

  async function evidenceFor(lesson, sql) {
    try {
      const recallCtx = await ctx.contextFor(lesson);
      return recallCtx ? holdEvidence(recallCtx, sql) : null;
    } catch (err) {
      if (!unreachable(err)) throw err;
      ctx.toast(`The evidence for ${lesson} didn’t load: ${err.message}`);
      return null;
    }
  }

  // WHY: the verdict shows before its evidence loads, so a slow or failed read never leaves an older answer up.
  async function check() {
    const mine = supersede();
    const sql = editor.value;
    const sent = (request = new AbortController());
    verdict.setAttribute("aria-busy", "true");
    try {
      let result;
      try {
        result = await postCheck(sql, sent.signal);
      } catch (err) {
        if (mine !== turn) return;
        if (!unreachable(err)) throw err;
        return void show(renderFailure(err.message));
      }
      if (mine !== turn) return;
      const view = (evidence) => renderVerdict(result, { evidence, recalls: ctx.recalls });
      if (result.verdict !== "hold" || !result.lesson) return void show(view(null), { sql });
      show(view(null), { sql });
      const evidence = await evidenceFor(result.lesson, sql);
      if (mine === turn && evidence) show(view(evidence), { evidence, sql, quiet: true });
    } finally {
      if (mine === turn) {
        request = null;
        verdict.removeAttribute("aria-busy");
      }
    }
  }

  async function start(lesson) {
    const mine = supersede();
    verdict.setAttribute("aria-busy", "true");
    let sql = null;
    try {
      const recallCtx = await ctx.contextFor(lesson);
      sql = recallCtx && starterSql(recallCtx);
    } catch (err) {
      if (mine !== turn) return;
      verdict.removeAttribute("aria-busy");
      if (!unreachable(err)) throw err;
      ctx.toast(`Couldn’t load that example: ${err.message}`);
      return;
    }
    if (mine !== turn) return;
    if (!sql) return void verdict.removeAttribute("aria-busy");
    editor.value = sql;
    editor.scrollTop = 0;
    paint();
    await check();
  }

  async function copy(kind) {
    const text = kind === "cli" ? `${CLI_COMMAND}\n` : kind === "pr" ? PR_WORKFLOW : `${shown.fixSql.trim()}\n`;
    const done = kind === "fix" ? copyFix(shown).done : COPIED[kind];
    if (await copyText(text, ctx.toast)) ctx.toast(done);
  }

  editor.addEventListener("input", () => {
    supersede();
    paint();
    mark();
  });
  editor.addEventListener("scroll", follow, { passive: true });

  root.addEventListener("click", (e) => {
    const hit = (s) => e.target.closest(s);
    const picked = hit("[role=tab]");
    if (picked) return void select(picked);
    if (hit("[data-check]")) return void check();
    const starter = hit("[data-starter]");
    if (starter) return void start(starter.dataset.starter);
    const copied = hit("[data-check-copy]");
    if (copied) return void copy(copied.dataset.checkCopy);
    const evidence = hit("[data-evidence]");
    if (evidence && shown?.open) {
      e.preventDefault();
      if (shown.open.kind === "compare") ctx.openCompare(shown.open.ref, evidence);
      else ctx.openCard(shown.open.ref, evidence);
    }
  });

  root.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && e.target === editor) {
      e.preventDefault();
      return void check();
    }
    const at = tabs.indexOf(e.target);
    if (at < 0) return;
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to == null) return;
    e.preventDefault();
    select(tabs[(to + tabs.length) % tabs.length], true);
  });

  return {
    refresh() {
      const chips = starterChips(ctx);
      root.querySelector(".chk-chips").innerHTML = chips;
      root.querySelector(".chk-start").hidden = !chips;
    },
  };
}
