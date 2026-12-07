import { num } from "./fmt.js";

const INK = "#1A1916";
const RED = "#D3261C";
const GREEN = "#1E7A52";
const RULE = "#C3B9A6";
const MONO = "JetBrains Mono,ui-monospace,monospace";
let uid = 0;

export const SCHEMATIC = "Batch-count schematic";

export function collisionSVG(c, { big = false } = {}) {
  const n = c.relays.length;
  const W = big ? 520 : 200;
  const label = big ? 64 : 22;
  const rowH = big ? 22 : 13;
  const gap = big ? 8 : 5;
  const barH = big ? 18 : 9;
  const barGap = big ? 14 : 7;
  const H = n * rowH + (n - 1) * gap + barGap + barH + 1;
  const most = Math.max(...c.relays.map((r) => r.batches), 1);
  const cell = (W - label) / most;
  const fix = c.dup === 0;
  const id = `hx${uid++}`;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${SCHEMATIC}: ${c.relays.map((r) => `${r.name} ${r.batches} batches`).join(", ")}; ${num(c.dup)} of ${num(c.sent)} sends duplicated. Not a timeline.">`;
  s += `<defs><pattern id="${id}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#fff"/><rect width="2" height="5" fill="${RED}"/></pattern></defs>`;
  c.relays.forEach((r, i) => {
    const y = i * (rowH + gap);
    const name = big ? r.name.replace(/^relay-/, "relay ") : `R${i + 1}`;
    s += `<text x="0" y="${y + rowH * 0.7}" font-size="${big ? 10.5 : 9.5}" font-weight="700" fill="${INK}" font-family="${MONO}">${name}</text>`;
    for (let b = 0; b < r.batches; b++) {
      const x = label + b * cell;
      s += `<rect x="${x + 1}" y="${y}" width="${cell - 2}" height="${rowH}" fill="${fix ? GREEN : INK}"/>`;
      if (big && r.perBatch != null) s += `<text x="${x + cell / 2}" y="${y + rowH * 0.68}" font-size="9.5" text-anchor="middle" fill="#fff" font-family="${MONO}">${num(r.perBatch)} rows</text>`;
    }
  });
  const y = n * rowH + (n - 1) * gap + barGap;
  const span = W - label - 2;
  const dupW = c.sent ? (c.dup / c.sent) * span : 0;
  s += `<text x="0" y="${y + barH * 0.75}" font-size="${big ? 10.5 : 9.5}" font-weight="700" fill="${INK}" font-family="${MONO}">${big ? "sends" : "Σ"}</text>`;
  s += `<rect x="${label + 1}" y="${y}" width="${span - dupW}" height="${barH}" fill="${fix ? GREEN : INK}" stroke="${RULE}" stroke-width=".5"/>`;
  if (dupW) s += `<rect x="${label + 1 + span - dupW}" y="${y}" width="${dupW}" height="${barH}" fill="url(#${id})" stroke="${RED}" stroke-width="1"/>`;
  return `${s}</svg>`;
}

export function collisionLegend(c) {
  const head = `<b>${SCHEMATIC}</b><span>blocks count each relay’s batches; not drawn to time</span>`;
  const relays = c.relays
    .map((r) => `<span class="rl">${r.name.replace(/^relay-/, "relay ")}: ${r.batches} batches · ${num(r.rows)} rows · longest claim ${Number(r.claimMs).toFixed(1)} ms${r.turnedAway ? ` · ${num(r.turnedAway)} lease-busy skips` : ""}${r.overBudget ? ` · ${r.overBudget} over budget` : ""}</span>`)
    .join("");
  const sends = c.dup
    ? `<span><i style="background:${INK}"></i>${num(c.distinct)} distinct sends</span><span><i class="hatch"></i>${num(c.dup)} duplicate sends (not attributed to a batch)</span>`
    : `<span><i style="background:${GREEN}"></i>${num(c.distinct)} distinct sends, 0 duplicates</span>`;
  return `${head}${relays}${sends}`;
}

export function scanSVG(s, { big = false } = {}) {
  const W = big ? 520 : 200;
  const barH = big ? 18 : 11;
  const gap = big ? 22 : 9;
  const H = barH * 2 + gap;
  const reqs = Math.max(1, s.candidate.requests || 1);
  const seg = W / reqs;
  let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${num(s.candidate.rows)} rows scanned versus ${num(s.reference.rows)}">`;
  for (let i = 0; i < reqs; i++) out += `<rect x="${i * seg}" y="0" width="${Math.max(seg - (reqs > 1 ? 1 : 0), 1)}" height="${barH}" fill="${RED}"/>`;
  const w = Math.max(3, (s.reference.rows / s.candidate.rows) * W);
  out += `<line x1="0" x2="${W}" y1="${barH + gap + barH / 2}" y2="${barH + gap + barH / 2}" stroke="${RULE}" stroke-dasharray="2 3"/>`;
  out += `<rect x="0" y="${barH + gap}" width="${w}" height="${barH}" fill="${GREEN}"/>`;
  return `${out}</svg>`;
}
