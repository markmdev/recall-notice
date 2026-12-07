const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ENTITIES[c]);

export function parseTime(iso) {
  if (!iso) return null;
  let s = String(iso).replace(/(\.\d{3})\d+/, "$1");
  if (!/(Z|[+-]\d\d:?\d\d)$/.test(s)) s += "Z";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

const pad = (n) => String(n).padStart(2, "0");

export function utcDay(iso) {
  const d = parseTime(iso);
  return d ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` : "";
}

export function utcClock(iso, seconds = false) {
  const d = parseTime(iso);
  if (!d) return "";
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${seconds ? `:${pad(d.getUTCSeconds())}` : ""}`;
}

export function utc(iso, { seconds = false, year = false } = {}) {
  const d = parseTime(iso);
  if (!d) return "";
  return `${utcDay(iso)}${year ? ` ${d.getUTCFullYear()}` : ""} · ${utcClock(iso, seconds)} UTC`;
}

export const shortHash = (h) => (h ? String(h).replace(/-/g, "").slice(0, 8) : "—");

export const num = (n) => (n == null ? "—" : Number(n).toLocaleString("en-US"));

export function pct(f) {
  if (f == null) return "—";
  const v = Math.round(f * 1000) / 10;
  return `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
}

export const score3 = (s) => (s == null ? "—" : Number(s).toFixed(3));

export const TOOL = { claude_code: "Claude Code", codex: "Codex" };

export const toolName = (t) => TOOL[t] || t;

export function plural(n, one, many = `${one}s`) {
  return `${num(n)} ${n === 1 ? one : many}`;
}

export function prLink(url) {
  if (!/^https:\/\/[^\s"<>]+$/i.test(String(url || ""))) return null;
  const n = /\/pull\/(\d+)/.exec(url)?.[1];
  return { href: url, label: n ? `PR #${n}` : "Pull request" };
}
