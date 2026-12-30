// State, routing, data fetching and formatting.
import { useEffect, useRef, useState } from '../vendor/preact-htm.js';

// ---- a tiny store ----
export const S = {
  boot: null, me: null, tick: 0, range: null, queue: [], toast: null,
  fab: localStorage.getItem('fab') || '',
};
const subs = new Set();
let version = 0;
export const set = (patch) => { version++; Object.assign(S, patch); subs.forEach((f) => f()); };
export function useStore() {
  const [, force] = useState(0);
  const seen = version;
  // Effects run after paint. A change that lands in between must still cause a render.
  useEffect(() => { const f = () => force((n) => n + 1); subs.add(f); if (seen !== version) f(); return () => subs.delete(f); }, []);
  return S;
}
let toastTimer;
export function toast(msg, bad = false) {
  clearTimeout(toastTimer);
  set({ toast: { msg, bad } });
  toastTimer = setTimeout(() => set({ toast: null }), bad ? 6000 : 2600);
}

// ---- api ----
export class ApiError extends Error { constructor(m, status) { super(m); this.status = status; } }
export async function api(path, { method = 'GET', body } = {}) {
  let r;
  try {
    r = await fetch('/api/' + path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
  } catch { throw new ApiError('No connection to the server', 0); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && path !== 'login') set({ boot: null, me: { ...S.me, role: null } });
    throw new ApiError(typeof d.detail === 'string' ? d.detail : `Request failed (${r.status})`, r.status);
  }
  return d;
}
export const qs = (o) => {
  const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();
  return p ? '?' + p : '';
};
export async function reloadBoot() { set({ boot: await api('bootstrap') }); }

// ---- queries: keep the previous picture while refreshing, share identical requests ----
const cache = new Map();
const pending = new Map();
export function invalidate() { cache.clear(); set({ tick: S.tick + 1 }); }
function load(path, tick) {
  const k = path + '@' + tick;
  if (!pending.has(k)) {
    pending.set(k, api(path).then((d) => {
      cache.set(path, { d, tick });
      if (cache.size > 300) cache.delete(cache.keys().next().value);
      return d;
    }).finally(() => pending.delete(k)));
  }
  return pending.get(k);
}
export function useQuery(path, enabled = true) {
  const { tick } = useStore();
  const [st, setSt] = useState({ path, data: cache.get(path)?.d, error: null, busy: true });
  useEffect(() => {
    if (!path || !enabled) return;
    const hit = cache.get(path);
    if (hit?.tick === tick) { setSt({ path, data: hit.d, error: null, busy: false }); return; }
    let live = true;
    setSt((s) => ({ path, data: hit?.d ?? (s.path === path ? s.data : undefined), prev: s.data ?? s.prev, error: null, busy: true }));
    load(path, tick).then(
      (d) => live && setSt({ path, data: d, error: null, busy: false }),
      (e) => live && setSt((s) => ({ ...s, error: e.message, busy: false })),
    );
    return () => { live = false; };
  }, [path, tick, enabled]);
  return st.path === path ? st : { data: cache.get(path)?.d, prev: st.data, error: null, busy: true };
}
export function useVisible() {
  const ref = useRef(null);
  const [v, setV] = useState(false);
  useEffect(() => {
    if (v || !ref.current) return;
    const o = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setV(true), { rootMargin: '300px' });
    o.observe(ref.current);
    return () => o.disconnect();
  }, [v]);
  return [ref, v];
}
let timer;
export function startRefresh() {
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden && !S.editing) set({ tick: S.tick + 1 }); }, S.boot.refresh * 1000);
}
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (S.boot && Date.now() - hiddenAt > 10000) set({ tick: S.tick + 1 });
});

// ---- router (hash based, so every screen can be shared as a link) ----
const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
export function parse() {
  const [p, q = ''] = location.hash.replace(/^#\/?/, '').split('?');
  return { parts: p.split('/').filter(Boolean).map(dec), q: Object.fromEntries(new URLSearchParams(q)) };
}
export const go = (hash, replace = false) => {
  if (replace) { history.replaceState(null, '', hash); dispatchEvent(new HashChangeEvent('hashchange')); }
  else location.hash = hash;
};
export const back = (fallback) => (S.depth > 0 ? history.back() : go(fallback, true));
const e = encodeURIComponent;
export const href = {
  fabs: () => '#/',
  board: (f, b) => `#/f/${e(f)}` + (b ? `/b/${e(b)}` : ''),
  edit: (f, b) => `#/f/${e(f)}/b/${e(b)}/edit`,
  alarms: (f, o = {}) => `#/f/${e(f)}/alarms` + qs(o),
  kpis: (f, o = {}) => `#/f/${e(f)}/kpis` + qs(o),
  kpi: (f, k, ent) => `#/f/${e(f)}/k/${e(k)}` + qs({ e: ent && Object.keys(ent).length ? JSON.stringify(ent) : '' }),
};
export function runAction(a, fab, fallback) {
  if (!a || a.type === 'auto') return fallback;
  return {
    none: null, board: href.board(fab, a.value), kpi: href.kpi(fab, a.value), url: a.value,
    alarms: href.alarms(fab, a.value === 'OOS' || a.value === 'OOC' ? { s: a.value } : a.value ? { g: a.value } : {}),
  }[a.type];
}

// ---- formatting ----
export function fmt(v, dec) {
  if (v == null || !isFinite(v)) return '–';
  const a = Math.abs(v);
  const d = dec ?? (a >= 1000 ? 0 : a >= 100 ? 1 : a >= 1 ? 2 : a === 0 ? 0 : Math.min(6, 2 - Math.floor(Math.log10(a))));
  return v.toLocaleString('en-US', { minimumFractionDigits: dec ?? 0, maximumFractionDigits: d });
}
const two = (n) => String(n).padStart(2, '0');
const MON = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
export const hm = (t) => { const d = new Date(t * 1000); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
export const md = (t) => { const d = new Date(t * 1000); return `${MON[d.getMonth()]} ${d.getDate()}`; };
export const stamp = (t) => `${md(t)}, ${hm(t)}`;
export function ago(t) {
  const m = Math.max(0, Math.round((Date.now() / 1000 - t) / 60));
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}
export const RANGES = ['1h', '6h', '24h', '7d', '30d'];
export const uid = () => Math.random().toString(36).slice(2, 10);
export const NAMES = { OOS: 'Out of spec', OOC: 'Out of control', OTHER: 'Other' };
export function countBy(alarms) {
  const c = { OOS: 0, OOC: 0, OTHER: 0 };
  alarms.forEach((a) => { c[a.type]++; });
  return c;
}
export function filterAlarms(list, w) {
  const m = (w.match || '').toLowerCase();
  return list.filter((a) =>
    (!w.severity || w.severity === 'all' || a.type === w.severity)
    && (!w.group || a.group === w.group)
    && (!w.kpis?.length || w.kpis.includes(a.kpi))
    && (!m || (a.title + ' ' + Object.values(a.labels).join(' ')).toLowerCase().includes(m)));
}
