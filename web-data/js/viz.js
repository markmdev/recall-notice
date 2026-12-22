import { esc, num, plural } from "./fmt.js";

export const SCHEMATIC = "Batch-count schematic";

const icon = (size, width, path) => `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;

export const GLYPH = {
  check: icon(13, 2.2, `<path d="M3 8.5l3.2 3.2L13 4.6"/>`),
  cross: icon(13, 2.2, `<path d="M4 4l8 8M12 4l-8 8"/>`),
  dash: icon(13, 2, `<circle cx="8" cy="8" r="5.5"/><path d="M5.5 8h5"/>`),
  arrow: icon(12, 1.8, `<path d="M3 8h10M9 4l4 4-4 4"/>`),
  link: icon(14, 1.7, `<path d="M6.5 9.5a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2l-.9.9M9.5 6.5a3 3 0 0 0-4.2 0L3 8.8A3 3 0 0 0 7.2 13l.9-.9"/>`),
  copy: icon(14, 1.6, `<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/>`),
  close: icon(14, 1.8, `<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>`),
  chevron: icon(12, 1.8, `<path d="M6 3.5L10.5 8 6 12.5"/>`),
};

const TRACK = 240;
const BAR_H = 8;

function barSVG(segments, label = "") {
  const rects = segments.map((s) => `<rect x="${s.x.toFixed(2)}" width="${Math.max(s.w, 0).toFixed(2)}" height="${BAR_H}" fill="var(${s.fill})"/>`).join("");
  const a11y = label ? `role="img" aria-label="${esc(label)}"` : `aria-hidden="true"`;
  return `<svg class="mbar" viewBox="0 0 ${TRACK} ${BAR_H}" preserveAspectRatio="none" ${a11y}><rect width="${TRACK}" height="${BAR_H}" fill="var(--line)"/>${rects}</svg>`;
}

const row = (label, value, bar) => `<div class="br"><span class="bl">${label}</span><span class="bv">${value}</span>${bar}</div>`;

const collisionLabel = (c) => `${SCHEMATIC}: ${c.relays.map((r) => `${r.name} ${r.batches} batches`).join(", ")}; ${num(c.dup)} of ${num(c.sent)} sends duplicated. Not a timeline.`;

function sendSegments(c) {
  const dupW = c.sent ? (c.dup / c.sent) * TRACK : 0;
  const gap = dupW ? 2 : 0;
  const sent = [{ x: 0, w: TRACK - dupW - gap, fill: c.dup ? "--ink" : "--dot-passed" }];
  return dupW ? [...sent, { x: TRACK - dupW, w: dupW, fill: "--recall" }] : sent;
}

function batchSegments(relay, most, fill) {
  const cell = TRACK / most;
  return Array.from({ length: relay.batches }, (_, b) => ({ x: b * cell, w: cell - (b < most - 1 ? 2 : 0), fill }));
}

export const collisionSVG = (c) => barSVG(sendSegments(c), collisionLabel(c));

export function collisionBars(c) {
  const most = Math.max(...c.relays.map((r) => r.batches), 1);
  const fill = c.dup ? "--ink" : "--dot-passed";
  const relays = c.relays.map((r) => row(esc(r.name.replace(/^relay-/, "relay ")), `${plural(r.batches, "batch", "batches")} · ${num(r.rows)} rows`, barSVG(batchSegments(r, most, fill))));
  return `<div class="bars" role="group" aria-label="${esc(collisionLabel(c))}">${relays.join("")}${row("sends", `${num(c.dup)} of ${num(c.sent)} duplicated`, barSVG(sendSegments(c)))}</div>`;
}

const scanLabel = (s) => `${num(s.candidate.rows)} rows scanned versus ${num(s.reference.rows)}`;

const scanSegment = (rows, scale, fill) => [{ x: 0, w: Math.max(2, (rows / scale) * TRACK), fill }];

const scanFill = (s) => (s.pass ? "--dot-passed" : "--dot-hold");

export function scanSVG(s, { scale = Math.max(s.candidate.rows, s.reference.rows) } = {}) {
  return barSVG(scanSegment(s.candidate.rows, scale, scanFill(s)), scanLabel(s));
}

export function scanBars(s) {
  const scale = Math.max(s.candidate.rows, s.reference.rows, 1);
  const cost = (side) => [`${num(side.rows)} rows`, side.requests == null ? "" : plural(side.requests, "read request"), `${side.ms} ms`].filter(Boolean).join(" · ");
  return `<div class="bars" role="group" aria-label="${esc(scanLabel(s))}">${row(s.pass ? "this SQL" : "submitted", cost(s.candidate), barSVG(scanSegment(s.candidate.rows, scale, scanFill(s))))}${row("bounded seek", cost(s.reference), barSVG(scanSegment(s.reference.rows, scale, "--dot-passed")))}</div>`;
}
