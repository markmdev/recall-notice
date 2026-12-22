const MODE_HEADER = "x-recall-notice-mode";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", [MODE_HEADER]: "recorded", "cache-control": "no-store" },
  });
}

let cached = null;

async function loadSnapshot(env) {
  if (cached) return cached;
  const res = await env.ASSETS.fetch(new Request("https://assets.local/snapshot.json"));
  if (!res.ok) return null;
  const snap = await res.json();
  if (snap.schema_version !== 1 || !snap.board || !snap.results || !snap.decisions) return null;
  cached = snap;
  return snap;
}

async function readObject(request) {
  try {
    const body = await request.json();
    return body !== null && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

const TICKET_LESSON = { "MAIL-77": "HOOK-58", "HOOK-61": "HOOK-58", "AUDIT-88": "PAGE-9", "AUDIT-94": "PAGE-9" };
const TOOLS = ["claude_code", "codex"];
const RECALLS = new Set(["HOOK-58@3", "PAGE-9@2"]);
const invalid = (detail) => json({ detail }, 422);

// WHY: Python's word classes include non-ASCII SQL identifiers, unlike JavaScript's.
const word = String.raw`[\p{L}\p{N}_]`;
const boundary = `(?:(?<!${word})(?=${word})|(?<=${word})(?!${word}))`;
const usagePattern = (pattern, flags = "iv") => new RegExp(pattern.replaceAll("\\w", word).replaceAll("\\b", boundary), flags);

const advisory = "\\bPG_(?:TRY_)?ADVISORY(?:_XACT)?_LOCK";
const advisoryCall = usagePattern("(?:" + advisory + "|\\bPG_ADVISORY_UNLOCK(?:_ALL)?)\\s*\\(", "giv");
const leaseArgs = usagePattern("^([^,]+),\\s*\\$1(?:\\s*::\\s*\\w+)?\\s*\\)");
const table = usagePattern("\\bFROM (?:\\w+\\.)?(?:email_outbox|webhook_outbox)\\b");
const locked = usagePattern("\\bFOR UPDATE\\b");
const auditRead = usagePattern("^[\\( ]*(?:SELECT|WITH)\\b.*\\bFROM (?:\\w+\\.)?AUDIT_EVENTS\\b", "sv");
const covers = {
  relay_contention: (s) => table.test(s.normalized) && locked.test(s.normalized),
  cursor_depth: (s) => auditRead.test(s.normalized),
};
const canVerify = (statements, verifiers) => verifiers.some((v) => Object.hasOwn(covers, v) && statements.some(covers[v]));
const txBoundary = usagePattern("^(?:BEGIN|START TRANSACTION|COMMIT|END|ROLLBACK|ABORT)\\b");
const compact = (s) => s.replace(/[\p{White_Space}\x1c-\x1f]+/gu, " ").replace(/^ | $/g, "").toUpperCase();

function blockEnd(sql, pos) {
  const edge = /\/\*|\*\//g;
  edge.lastIndex = pos;
  let depth = 1;
  for (let match; (match = edge.exec(sql));) {
    depth += match[0] === "/*" ? 1 : -1;
    if (!depth) return edge.lastIndex;
  }
  return sql.length;
}

function* splitSql(sql) {
  const tokens = /--[^\r\n]*|\/\*|;|(?<![\p{L}\p{N}_])[eE]'(?:''|\\.|[^'\\])*(?:'|$)|'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|(?<![\p{L}\p{N}_])\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/gsu;
  let source = "", code = "", hints = "";
  for (;;) {
    const pos = tokens.lastIndex;
    const token = tokens.exec(sql);
    const plain = sql.slice(pos, token?.index);
    source += plain;
    code += plain;
    if (!token || token[0] === ";") {
      if (source.trim()) yield { source, code, hints };
      if (!token) return;
      source = code = hints = "";
      continue;
    }
    let part = token[0];
    if (part === "/*") {
      tokens.lastIndex = blockEnd(sql, tokens.lastIndex);
      if (sql.startsWith("/*+", token.index)) hints += " " + sql.slice(token.index, tokens.lastIndex);
      part = " ";
    } else if (part.startsWith("--")) {
      part = " ";
    } else if (part.startsWith("$")) {
      const end = sql.indexOf(part, tokens.lastIndex);
      tokens.lastIndex = end < 0 ? sql.length : end + part.length;
      part = sql.slice(token.index, tokens.lastIndex);
    }
    source += part;
    // WHY: keep source offsets for lease arguments while hiding literals from every rule.
    if (part === " ") code += part;
    else if (part.startsWith('"')) {
      const name = part.slice(1, -1);
      const simple = /^[\p{L}\p{N}_]+$/u.test(name) && !/^(?:FOR|UPDATE|NOWAIT|SKIP|LOCKED)$/i.test(name);
      code += simple ? " " + name + " " : "_".repeat(part.length);
    } else code += "?".repeat(part.length);
  }
}

function sqlStatements(sql) {
  const statements = [];
  let session, transaction;
  for (const { source, code, hints } of splitSql(sql.replace(/^\uFEFF/, ""))) {
    const normalized = compact(code).replaceAll(" .", ".").replaceAll(". ", ".")
      .replace(/(?<![\p{L}\p{N}_])ROW ?(?=\()/gu, "");
    if (txBoundary.test(normalized)) transaction = null;
    for (const call of code.matchAll(advisoryCall)) {
      const fn = call[0].toUpperCase();
      const start = call.index + call[0].length;
      const args = leaseArgs.exec(code.slice(start));
      const expression = args && source.slice(start, start + args[1].length).trim();
      if (fn.includes("_UNLOCK")) {
        if (fn.includes("_ALL") || session?.expression === expression) session = null;
      } else if (fn.includes("_XACT_")) transaction = { sql: source.trim(), expression };
      else session = { sql: source.trim(), expression };
    }
    statements.push({ normalized, hints: compact(hints), lease: transaction || session });
  }
  return statements;
}

function quoted(value) {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  const escaped = value.replaceAll("\\", "\\\\").replaceAll(quote, "\\" + quote)
    .replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t");
  return quote + escaped + quote;
}

function unevaluableLease(statements) {
  for (const { normalized, lease } of statements) {
    if (!lease || !table.test(normalized) || !locked.test(normalized)) continue;
    const expr = lease.expression;
    if (expr == null) return "unsupported lease expression " + quoted(lease.sql) +
      ": the lab runs a lease class with $1 as the tenant key; a reviewer must rewrite it before this can run";
    if (!/^(?:\p{Nd}+|hashtext\('[\p{L}\p{N}_.-]+'\))$/iu.test(expr)) {
      return "lease key left as " + quoted(expr) + "; a reviewer must pick it before this can run";
    }
  }
  return null;
}

function checkSql({ sql, lesson = null }, { lessons, recalls, sql_input }) {
  const recalled = new Set(recalls.map((r) => r.lesson_key));
  if (lesson !== null && !recalled.has(lesson)) return invalid("unknown recalled lesson");
  const base = { mode: "recorded", lesson, test: null, relied_on_recalled_premise: false, can_verify: false };
  const statements = sqlStatements(sql);
  if (!sql_input) return json({ mode: "recorded", error: "snapshot_unavailable" }, 503);
  const input = usagePattern(sql_input);
  if (!statements.some((s) => input.test(s.normalized))) {
    const message = statements.length ? "That doesn't look like a SQL statement to check." : "Paste a SQL statement to check.";
    return json({ ...base, verdict: "cant_check", reason: "no SQL to check", message });
  }
  for (const key of lesson ? [lesson] : [...recalled].sort()) {
    const spec = lessons.find((l) => l.lesson_key === key);
    if (!spec?.usage) return json({ mode: "recorded", error: "snapshot_unavailable" }, 503);
    const { usage, verifier } = spec;
    const result = { ...base, lesson: key, test: usage.name };
    const reason = verifier === "relay_contention" && unevaluableLease(statements);
    if (reason) return json({ ...result, verdict: "cant_check", held_at_submission: true, reason });
    result.can_verify = canVerify(statements, [verifier]);
    const required = usage.requires.map((p) => usagePattern(p));
    const usesLease = usage.forbids.includes(advisory);
    const forbidden = usage.forbids.filter((p) => p !== advisory).map((p) => usagePattern(p));
    let guarded = false;
    for (const { normalized, hints, lease } of statements) {
      const code = usage.name === "merge_hint" ? normalized + " " + hints : normalized;
      if (!required.every((pattern) => pattern.test(code))) continue;
      const guards = usesLease ? code.slice(code.indexOf("FOR UPDATE") + "FOR UPDATE".length) : code;
      if ((usesLease && lease) || forbidden.some((pattern) => pattern.test(guards))) {
        guarded = true;
        continue;
      }
      return json({ ...result, verdict: "hold", relied_on_recalled_premise: true, reason: usage.explains });
    }
    if (lesson) return json({ ...result, verdict: "clear", reason: guarded
      ? "submitted SQL guards against the recalled premise" : "submitted SQL does not depend on the recalled premise" });
  }
  return json({ ...base, can_verify: canVerify(statements, Object.keys(covers)), verdict: "clear", reason: "submitted SQL does not depend on any recalled premise" });
}

function sweepOf(snap, recall) {
  return Object.values(snap.decisions).flatMap((d) =>
    d.reruns.filter((x) => x.recall_id === recall.recall_id).map((x) => ({ decision_id: d.card.decision_id, ...x })),
  );
}

function runTargets(recalls, recall) {
  const latest = Math.max(...recalls.filter((r) => r.lesson_key === recall.lesson_key).map((r) => r.recall_id));
  if (recall.recall_id !== latest) return [];
  return Object.entries(TICKET_LESSON).filter(([, lesson]) => lesson === recall.lesson_key).flatMap(([ticket]) => TOOLS.map((tool) => ({ ticket, tool })));
}

export function reconcile(sweep, cards) {
  const original = new Map(cards.map((c) => [c.decision_id, c.original_verdict]));
  const count = (old, neu) => sweep.filter((r) => r.old_verdict === old && r.new_verdict === neu).length;
  const board = { recall_holds: count("approve", "hold"), ended_approved: sweep.filter((r) => r.new_verdict === "approve").length, held_at_submission: count("hold", "hold"), rejected_at_submission: sweep.filter((r) => r.new_verdict === "reject").length };
  board.total = board.recall_holds + board.ended_approved + board.held_at_submission + board.rejected_at_submission;
  const conflicts = sweep.filter((r) => r.old_verdict !== original.get(r.decision_id)).map((r) => r.decision_id).sort();
  const kept = sweep.filter((r) => r.old_verdict === r.new_verdict).length;
  const unchanged = ["approve", "hold", "reject"].filter((v) => count(v, v)).map((v) => `${count(v, v)} ${v} → ${v}`).join(", ");
  let note = `summary kept (${kept}) counts receipts whose verdict did not change: ${unchanged || "none"}.`;
  if (conflicts.length) {
    const inConflict = sweep.filter((r) => conflicts.includes(r.decision_id));
    const moved = [...new Set(inConflict.map((r) => `${r.old_verdict} → ${r.new_verdict}`))].sort().join(", ");
    const firsts = [...new Set(conflicts.map((id) => original.get(id)))].sort().join(", ");
    note += ` The board's ${board.ended_approved} ended approved also counts ${conflicts.length} receipts stored as ${moved} (${conflicts.join(", ")}). Their decision rows record ${firsts} as the original verdict. One sweep never turns reject into approve, so each receipt's old verdict is left over from an earlier run of this sweep, before the decision was re-imported; reruns now overwrite it. Both are shown as stored.`;
  }
  return { board, summary_kept: kept, verdict_conflicts: conflicts, note };
}

export async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const snap = await loadSnapshot(env);
  if (!snap) return json({ mode: "recorded", error: "snapshot_unavailable" }, 503);
  const recorded = { mode: "recorded", recorded_at: snap.exported_at };

  if (request.method === "GET") {
    if (path === "/api/health") return json({ ...recorded, as_of: snap.board.as_of, cards: snap.board.cards.length });
    if (path === "/api/board") return json(snap.board);
    if (path === "/api/results") return json(snap.results);
    const m = path.match(/^\/api\/decisions\/([^/]+)$/);
    if (m) {
      const d = snap.decisions[decodeURIComponent(m[1])];
      return d ? json(d) : json({ detail: "no such decision" }, 404);
    }
    const r = path.match(/^\/api\/recalls\/(\d+)$/);
    if (r) {
      const recall = snap.results.recalls.find((x) => x.recall_id === Number(r[1]));
      if (!recall) return json({ detail: "no such recall" }, 404);
      const sweep = sweepOf(snap, recall);
      return json({ ...recorded, recall, sweep, reconciliation: reconcile(sweep, snap.board.cards), run_targets: runTargets(snap.results.recalls, recall) });
    }
  }

  if (request.method === "POST" && path === "/api/check-sql") {
    const media = request.headers.get("content-type")?.trim() || "";
    if (!/^(?:application\/json|(?:application\/json|text\/plain)\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))$/i.test(media)) {
      return invalid("expected application/json");
    }
    const body = await readObject(request);
    if (typeof body?.sql !== "string" || (body.lesson != null && typeof body.lesson !== "string")) {
      return invalid("body must be a JSON object with a sql string and optional lesson string");
    }
    return checkSql(body, snap.results);
  }

  if (request.method === "POST" && path === "/api/recalls") {
    const body = await readObject(request);
    if (!body || typeof body.recall !== "string") return invalid("body must be a JSON object with a recall string");
    if (!RECALLS.has(body.recall)) return json({ detail: `unknown recall ${body.recall}` }, 404);
    const [lesson, version] = body.recall.split("@");
    const done = snap.results.recalls.filter((r) => r.lesson_key === lesson && String(r.version) === version);
    if (!done.length) return json({ ...recorded, detail: "this recall is not in the recorded snapshot" }, 409);
    const recall = done[done.length - 1];
    return json({ ...recorded, replayed: true, recall, sweep: sweepOf(snap, recall), board: snap.board });
  }

  if (request.method === "POST" && path === "/api/simulate-post-recall") {
    const body = await readObject(request);
    if (!body) return invalid("body must be a JSON object");
    const ticket = body.ticket ?? "MAIL-77";
    const tool = body.tool ?? "codex";
    if (!Object.hasOwn(TICKET_LESSON, ticket) || !TOOLS.includes(tool)) return invalid("unknown ticket or tool");
    const decisions = Object.values(snap.decisions).filter(
      (d) => d.card.after_recall && d.card.ticket === ticket && d.card.tool === tool,
    );
    const reason = decisions.length ? null : `the recording holds no ${tool} run on ${ticket} decided after a recall`;
    return json({ ...recorded, replayed: true, decisions, swept: decisions.length > 0, reason });
  }

  return json({ detail: "not found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/")) return await handleApi(request, env);
      if (url.pathname.replace(/\/+$/, "") === "/results") return await env.ASSETS.fetch(new Request(new URL("/", url), request));
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404 || !["GET", "HEAD"].includes(request.method)) return asset;
      const shell = await env.ASSETS.fetch(new Request(new URL("/", url), request));
      return new Response(shell.body, { status: 404, headers: shell.headers });
    } catch (err) {
      console.error("recall-notice worker", err);
      return json({ mode: "recorded", error: "unavailable" }, 503);
    }
  },
};
