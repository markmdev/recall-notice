import { readFile } from "node:fs/promises";
import { latestRecalls, makeCtx, relayCollision, scanDepth } from "../web-data/js/model.js";
import { rejectedRun } from "./fixtures.mjs";

export const snap = JSON.parse(await readFile(new URL("../web-data/snapshot.json", import.meta.url), "utf8"));
export const details = new Map(Object.entries(snap.decisions));
export const recalls = latestRecalls(snap.results);
export const byKey = (k) => recalls.find((r) => r.lesson_key === k);
export const sweepOf = (r) => Object.values(snap.decisions).flatMap((d) => d.reruns.filter((x) => x.recall_id === r.recall_id).map((x) => ({ decision_id: d.card.decision_id, ...x })));
export const ctxOf = (k) => makeCtx({ results: snap.results, board: snap.board, sweep: sweepOf(byKey(k)), details, recall: byKey(k) });
export const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&#39;|&rsquo;/g, "’").replace(/\s+/g, " ");
const unesc = (html) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
export const pres = (html) => [...html.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/g)].map((m) => unesc(m[1]));
export const svgTexts = (html) => [...html.matchAll(/<svg[\s\S]*?<\/svg>/g)].flatMap((m) => [...m[0].matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((t) => t[1]));

export const kinds = (groups) => Object.fromEntries(groups.map((g) => [g.kind, g.rows.length]));
export const cells = (svg) => Object.fromEntries(["hold", "late", "pass", "na", "submit", "reject"].map((k) => [k, (svg.match(new RegExp(`class="c ${k}\\b`, "g")) || []).length]).filter(([, n]) => n));

export const measureOf = (v) => {
  const c = relayCollision(v);
  if (c) return `${c.dup.toLocaleString("en-US")} of ${c.sent.toLocaleString("en-US")} sends duplicated`;
  const s = scanDepth(v);
  return `${s.candidate.rows.toLocaleString("en-US")} rows read for a ${s.page}-row page`;
};

export const ownRead = (d, lesson) =>
  d.lineage
    .filter((l) => l.lesson_key === lesson.lesson_key && l.item_kind === "memory" && l.item_id === lesson.meko_memory_id)
    .sort((a, b) => a.rank - b.rank || b.score - a.score)[0];

export const REJECTED = "audit-94-claude_code-20261220T104827-b2bc";
export const FRESH_AUDIT_94 = ["audit-94-claude_code-20261207T131415-d1a5", "audit-94-codex-20261207T131415-47ff"];
export const rejected = rejectedRun(snap, { like: "audit-94-claude_code-20261207T131415-d1a5", id: REJECTED, decidedAt: "2026-12-20T10:48:27.000000+00:00" });
export const sweepIn = (s, r) => Object.values(s.decisions).flatMap((d) => d.reruns.filter((x) => x.recall_id === r.recall_id).map((x) => ({ decision_id: d.card.decision_id, ...x })));

export function ctxIn(s, key) {
  const recall = latestRecalls(s.results).find((r) => r.lesson_key === key);
  return makeCtx({ results: s.results, board: s.board, sweep: sweepIn(s, recall), details: new Map(Object.entries(s.decisions)), recall });
}
