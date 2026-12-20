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

const CELL = { w: 14, h: 19, gap: 3, group: 9, top: 13 };

function cell(kind, x, y, { fix = false } = {}) {
  const { w, h } = CELL;
  const body = `M${x + 3},${y}h${w - 6}l3,3v${h - 3}h${-w}v${-(h - 3)}z`;
  let s = `<path class="c ${kind}${fix ? " fix" : ""}" d="${body}"/>`;
  if (kind === "late") s += `<path class="cap" d="M${x + 3},${y}h${w - 6}l3,3v3h${-w}v-3z"/>`;
  if (kind === "pass") s += `<path class="tick" d="M${x + 3.6},${y + 11.2}l2.6,2.6l4.4,-5.2"/>`;
  if (kind === "na") s += `<path class="dash" d="M${x + 4},${y + 11}h6"/>`;
  if (kind === "submit") s += `<path class="bang" d="M${x + 7},${y + 7}v5M${x + 7},${y + 14.4}v.6"/>`;
  if (kind === "reject") s += `<path class="no" d="M${x + 4.2},${y + 8.2}l5.6,5.6M${x + 9.8},${y + 8.2}l-5.6,5.6"/>`;
  return s;
}

export function ledgerKey(kind) {
  return `<svg class="lg key" viewBox="-1 -1 ${CELL.w + 2} ${CELL.h + 2}" aria-hidden="true">${cell(kind, 0, 0)}</svg>`;
}

export function ledgerSVG(groups, { fixId = null, label = "" } = {}) {
  const { w, h, gap, group, top } = CELL;
  let x = 0;
  let out = "";
  let from = null;
  let to = null;
  for (const g of groups) {
    g.rows.forEach((r) => {
      const fix = r.decision_id === fixId;
      out += cell(g.kind, x, top, { fix });
      if (g.kind === "hold" && from == null) from = x + w / 2;
      if (fix) to = x + w / 2;
      x += w + gap;
    });
    x += group - gap;
  }
  const W = Math.max(x - group, w);
  const arc = from != null && to != null ? `<path class="arc" pathLength="1" d="M${from},${top - 2}C${from},1.5 ${to},1.5 ${to},${top - 2}"/><circle class="arcdot" cx="${from}" cy="${top - 2}" r="1.7"/><circle class="arcdot" cx="${to}" cy="${top - 2}" r="1.7"/>` : "";
  return `<svg class="lg" width="${W + 2}" height="${top + h + 1}" viewBox="-1 0 ${W + 2} ${top + h + 1}" role="img" aria-label="${label}.${arc ? " A line links the first hold to the tested fix." : ""}">${arc}${out}</svg>`;
}

export function versionTrackSVG(versions, { failed, fixed }) {
  const W = 320;
  const pad = 14;
  const y = 30;
  const xs = versions.map((_, i) => (versions.length === 1 ? W / 2 : pad + (i * (W - pad * 2)) / (versions.length - 1)));
  const anchor = (i) => (i === 0 ? "start" : i === versions.length - 1 ? "end" : "middle");
  const edge = (i) => (i === 0 ? xs[i] - 6 : i === versions.length - 1 ? xs[i] + 6 : xs[i]);
  const reads = `${failed == null ? "The failed decision’s memory version is not recorded" : `The failed decision read v${failed}`}; ${fixed == null ? "the spared agent’s is not recorded" : `the spared agent read v${fixed}`}.`;
  let s = `<svg class="vt" viewBox="0 0 ${W} 92" role="img" aria-label="One memory id, ${versions.length} versions: ${versions.map((v) => `v${v.version} ${v.hash}`).join(", ")}. ${reads}">`;
  s += `<line class="vl" x1="${xs[0]}" x2="${xs.at(-1)}" y1="${y}" y2="${y}"/>`;
  versions.forEach((v, i) => {
    if (i) s += `<text class="vr" x="${(xs[i - 1] + xs[i]) / 2}" y="${y + 13}" text-anchor="middle">${v.recall}</text>`;
    if (v.version === failed) s += `<path class="vd bad" d="M${xs[i]},${y}V78"/><text class="vw bad" x="${edge(i)}" y="89" text-anchor="${anchor(i)}">the failed decision read v${v.version}</text>`;
    if (v.version === fixed) s += `<path class="vd good" d="M${xs[i]},${y}V62"/><text class="vw good" x="${edge(i)}" y="73" text-anchor="${anchor(i)}">the spared agent read v${v.version}</text>`;
    s += `<circle class="vn${v.current ? " now" : ""}${v.version === failed ? " bad" : ""}${v.version === fixed ? " good" : ""}" cx="${xs[i]}" cy="${y}" r="5"/>`;
    s += `<text class="vh" x="${edge(i)}" y="14" text-anchor="${anchor(i)}"><tspan class="vv">v${v.version}</tspan> ${v.hash}</text>`;
  });
  return `${s}</svg>`;
}
