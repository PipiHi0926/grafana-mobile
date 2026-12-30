// Control-chart style trend. Normal data is plain ink; color only marks what is out of limits.
import { html, useEffect, useMemo, useRef, useState } from '../vendor/preact-htm.js';
import { fmt, hm, md, stamp } from './core.js';

export const H = { s: 112, m: 172, l: 260 };
const LIM = [['usl', 'USL'], ['ucl', 'UCL'], ['target', 'CL'], ['lcl', 'LCL'], ['lsl', 'LSL']];

export const state = (v, l) => {
  if (v == null || !l) return '';
  if ((l.usl != null && v > l.usl) || (l.lsl != null && v < l.lsl)) return 'OOS';
  if ((l.ucl != null && v > l.ucl) || (l.lcl != null && v < l.lcl)) return 'OOC';
  return '';
};
function path(pts, x, y, gap) {
  let d = '', pen = false, prev = 0;
  for (const [t, v] of pts) {
    if (v == null) { pen = false; continue; }
    d += `${pen && t - prev <= gap ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`;
    pen = true; prev = t;
  }
  return d;
}
// Stretches of the line that are out of limits, each with one marker at its worst point.
function runs(s, x, y) {
  const out = [];
  let cur = null;
  const mid = s.limits.target ?? ((s.limits.ucl ?? s.limits.usl ?? 0) + (s.limits.lcl ?? s.limits.lsl ?? 0)) / 2;
  s.points.forEach((p) => {
    const k = state(p[1], s.limits);
    if (!k) { cur = null; return; }
    if (cur?.k !== k) out.push(cur = { k, pts: [] });
    cur.pts.push(p);
  });
  return out.map(({ k, pts }) => {
    const w = pts.reduce((a, b) => (Math.abs(b[1] - mid) > Math.abs(a[1] - mid) ? b : a));
    const d = path(pts, x, y, Infinity);
    return { k, d: pts.length > 1 ? d : '', x: x(w[0]), y: y(w[1]), n: pts.length };
  // A one-sample OOC on the way to OOS is only the edge of that run, not an event of its own.
  }).filter((r, i, a) => r.n > 1 || !(a[i - 1]?.k === 'OOS' || a[i + 1]?.k === 'OOS'));
}
function niceTicks(lo, hi, n) {
  const raw = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(raw));
  const st = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw);
  const out = [];
  for (let v = Math.ceil(lo / st) * st; v <= hi + st * 1e-6; v += st) out.push(Math.abs(v) < st * 1e-6 ? 0 : v);
  return out;
}
function timeTicks(t0, t1, n) {
  const st = [300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 432000, 864000, 1728000].find((s) => (t1 - t0) / s <= n) || 2592000;
  const off = new Date(t1 * 1000).getTimezoneOffset() * 60;
  const out = [];
  for (let t = Math.ceil((t0 - off) / st) * st + off; t <= t1; t += st) out.push(t);
  return out;
}

// data: {series, step, span}. focus = index drawn in ink; null = every series gets its own color.
export function Chart({ data, focus = null, height = H.m, decimals, onScrub, narrow, label }) {
  const box = useRef(null);
  const [w, setW] = useState(0);
  const [at, setAt] = useState(null);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    o.observe(box.current);
    return () => o.disconnect();
  }, []);
  const g = useMemo(() => {
    if (!w) return null;
    const ss = data.series, main = focus == null ? null : ss[focus];
    const lim = (main || ss[0])?.limits || {};
    let lo = Infinity, hi = -Infinity, t1 = 0, first = Infinity;
    for (const s of ss) for (const [t, v] of s.points) { if (t > t1) t1 = t; if (t < first) first = t; if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    if (lo > hi) return { none: true };
    const room = Math.max(hi - lo, Math.abs(hi) * 0.002, 1e-9) * 4;
    const shown = LIM.filter(([k]) => lim[k] != null && lim[k] > lo - room && lim[k] < hi + room);
    for (const [k] of shown) { lo = Math.min(lo, lim[k]); hi = Math.max(hi, lim[k]); }
    const pad = (hi - lo || Math.abs(hi) || 1) * 0.07;
    lo -= pad; hi += pad;
    const t0 = Math.min(t1 - data.span, first);
    const lab = (v) => fmt(v, decimals ?? (Math.abs(v) >= 1000 ? 0 : undefined));
    const gut = narrow ? 30 : shown.length ? 36 + 6.6 * Math.max(...shown.map(([k]) => lab(lim[k]).length)) : 48, top = 6, bot = 18;
    const x = (t) => ((t - t0) / (t1 - t0)) * (w - gut);
    const y = (v) => top + (1 - (v - lo) / (hi - lo)) * (height - top - bot);
    // Limit names sit in the right gutter; the outer ones win when there is no room.
    const tags = [];
    for (const k of ['usl', 'lsl', 'ucl', 'lcl', 'target']) {
      const f = shown.find((s) => s[0] === k);
      if (f && !tags.some((o) => Math.abs(o.y - y(lim[k])) < 11)) tags.push({ k, n: f[1], y: y(lim[k]), v: lab(lim[k]) });
    }
    const ticks = shown.length ? [] : niceTicks(lo, hi, height < 130 ? 2 : 4);
    return {
      x, y, t0, t1, gut, lim, shown, tags, ticks, w, top, bot, main,
      tt: timeTicks(t0, t1, narrow ? 2 : 4),
      paths: ss.map((s) => path(s.points, x, y, data.step * 2.6)),
      runs: main ? runs(main, x, y) : [],
      times: [...new Set(ss.flatMap((s) => s.points.map((p) => p[0])))].sort((a, b) => a - b),
    };
  }, [data, focus, w, height, narrow]);

  const down = useRef(null), moved = useRef(false);
  const show = (t) => {
    setAt(t);
    onScrub?.(t == null ? null : { t, values: data.series.map((s) => s.points.find((p) => p[0] === t)?.[1] ?? null) });
  };
  const seek = (clientX) => {
    const px = clientX - box.current.getBoundingClientRect().left;
    const t = g.t0 + (px / (w - g.gut)) * (g.t1 - g.t0);
    show(g.times.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a)));
  };
  const on = g && !g.none ? {
    onPointerDown: (e) => { down.current = e.clientX; moved.current = false; },
    onPointerMove: (e) => {
      if (e.pointerType !== 'mouse' && down.current == null) return;
      if (down.current != null && Math.abs(e.clientX - down.current) > 6) moved.current = true;
      if (e.pointerType === 'mouse' || moved.current) seek(e.clientX);
    },
    onPointerUp: () => { down.current = null; },
    onPointerCancel: () => { down.current = null; show(null); },
    onPointerLeave: () => { down.current = null; show(null); },
    onClickCapture: (e) => { if (moved.current) { e.stopPropagation(); e.preventDefault(); moved.current = false; } },
    onKeyDown: (e) => {
      const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!d) { if (e.key === 'Escape') show(null); return; }
      e.preventDefault();
      const i = at == null ? g.times.length : g.times.indexOf(at);
      show(g.times[Math.min(g.times.length - 1, Math.max(0, i + d))]);
    },
    onBlur: () => show(null),
  } : {};
  const long = data.span > 86400 * 1.5;
  return html`<div class="chart" ref=${box} style=${{ height }} tabindex="0" role="img"
    aria-label=${`${label || 'Trend'}. Use left and right arrow keys to read values.`} ...${on}>
    ${g?.none && html`<div class="nodata">No data in this period</div>`}
    ${g && !g.none && html`<svg width=${w} height=${height} aria-hidden="true">
      ${g.ticks.map((v) => html`<line class="grid" x1="0" x2=${w - g.gut} y1=${g.y(v)} y2=${g.y(v)} />
        <text class="tk" x=${w} y=${g.y(v) + 3.5} text-anchor="end">${fmt(v, Math.abs(v) >= 100 ? 0 : undefined)}</text>`)}
      ${g.shown.map(([k]) => html`<line class="lim ${k}" x1="0" x2=${w - g.gut} y1=${g.y(g.lim[k])} y2=${g.y(g.lim[k])} />`)}
      ${g.tags.map((t) => html`<text class="tk" x=${w - g.gut + 5} y=${t.y + 3.5}>${t.n}</text>
        ${!narrow && html`<text class="tk n" x=${w} y=${t.y + 3.5} text-anchor="end">${t.v}</text>`}`)}
      <line class="base" x1="0" x2=${w - g.gut} y1=${height - g.bot} y2=${height - g.bot} />
      ${g.tt.map((t) => { const px = g.x(t); return px > 14 && px < w - g.gut - 10 && html`<text class="tk" x=${px} y=${height - 4} text-anchor="middle">${long ? md(t) : hm(t)}</text>`; })}
      ${g.paths.map((d, i) => i !== focus && html`<path class=${focus == null ? 'ln c' + (i % 8) : 'ln ctx'} d=${d} />`)}
      ${g.main && html`<path class="ln main" d=${g.paths[focus]} />`}
      ${g.runs.map((r) => html`<path class="run ${r.k}" d=${r.d} />`)}
      ${g.runs.map((r) => html`<path class="pt ${r.k}" d=${r.k === 'OOS' ? 'M0-5.5 5.5 0 0 5.5-5.5 0z' : 'M0-5.2 5.6 4.4H-5.6z'} transform=${`translate(${r.x} ${r.y})`} />`)}
      ${at != null && html`<line class="cross" x1=${g.x(at)} x2=${g.x(at)} y1=${g.top} y2=${height - g.bot} />
        ${data.series.map((s, i) => { const p = (focus == null || i === focus) && s.points.find((q) => q[0] === at && q[1] != null);
          return p && html`<circle class=${'dot ' + (focus == null ? 'c' + (i % 8) : 'main')} cx=${g.x(at)} cy=${g.y(p[1])} r="4.5" />`; })}`}
    </svg>`}
  </div>`;
}

export function Spark({ points, step, type, w = 76, h = 28 }) {
  const v = points.filter((p) => p[1] != null);
  if (v.length < 2) return html`<span class="spark" style=${{ width: w }}></span>`;
  const lo = Math.min(...v.map((p) => p[1])), hi = Math.max(...v.map((p) => p[1])), t0 = v[0][0], t1 = v.at(-1)[0];
  const x = (t) => 2 + ((t - t0) / (t1 - t0)) * (w - 7), y = (n) => 4 + (1 - (n - lo) / (hi - lo || 1)) * (h - 8);
  return html`<svg class="spark" width=${w} height=${h} aria-hidden="true"><path class="ln main" d=${path(points, x, y, step * 2.6)} />
    <circle class="end ${type || ''}" cx=${x(t1)} cy=${y(v.at(-1)[1])} r="3" /></svg>`;
}

// Alarm count over the day as thin stacked columns (OOS at the bottom).
export function Columns({ hist, w = 120, h = 32 }) {
  const n = Math.floor(hist.span / hist.step);
  const end = Math.floor(Date.now() / 1000 / hist.step) * hist.step;
  const val = (k) => { const m = new Map(hist.series[k]); return Array.from({ length: n }, (_, i) => m.get(end - (n - 1 - i) * hist.step) || 0); };
  const a = val('OOS'), b = val('OOC');
  const max = Math.max(4, ...a.map((v, i) => v + b[i])), bw = w / n, u = h / max;
  return html`<svg class="cols" width=${w} height=${h} aria-hidden="true">${a.map((v, i) => html`
    ${b[i] > 0 && html`<rect class="OOC" x=${i * bw} width=${Math.max(1, bw - 1)} y=${h - (v + b[i]) * u} height=${b[i] * u} />`}
    ${v > 0 && html`<rect class="OOS" x=${i * bw} width=${Math.max(1, bw - 1)} y=${h - v * u} height=${v * u} />`}`)}
    <line class="base" x1="0" x2=${w} y1=${h - 0.5} y2=${h - 0.5} /></svg>`;
}
export { stamp };
