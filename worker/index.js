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
      return await env.ASSETS.fetch(request);
    } catch (err) {
      console.error("recall-notice worker", err);
      return json({ mode: "recorded", error: "unavailable" }, 503);
    }
  },
};
