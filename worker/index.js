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

const TICKETS = new Set(["MAIL-77", "HOOK-61", "AUDIT-88", "AUDIT-94"]);
const TOOLS = new Set(["claude_code", "codex"]);
const RECALLS = new Set(["HOOK-58@3", "PAGE-9@2"]);
const invalid = (detail) => json({ detail }, 422);

function sweepOf(snap, recall) {
  return Object.values(snap.decisions).flatMap((d) =>
    d.reruns.filter((x) => x.recall_id === recall.recall_id).map((x) => ({ decision_id: d.card.decision_id, ...x })),
  );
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
      return recall ? json({ ...recorded, recall, sweep: sweepOf(snap, recall) }) : json({ detail: "no such recall" }, 404);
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
    if (!TICKETS.has(ticket) || !TOOLS.has(tool)) return invalid("unknown ticket or tool");
    const decisions = Object.values(snap.decisions).filter(
      (d) => d.card.after_recall && d.card.ticket === ticket && d.card.tool === tool,
    );
    return json({ ...recorded, replayed: true, decisions });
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
