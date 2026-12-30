// Shared interface pieces.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.js';
import icons from './icons.js';
import { NAMES, S, api, href, parse, set, useStore } from './core.js';

export const Icon = ({ n, s = 20 }) => html`<svg class="ic" width=${s} height=${s} viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
  dangerouslySetInnerHTML=${{ __html: icons[n] || '' }} />`;

// Shape and color both carry severity: diamond = spec, triangle = control.
export const Sev = ({ t, s = 11, label }) => {
  if (!t) return null;
  const shape = t === 'OOS' ? html`<path d="M6 0 12 6 6 12 0 6z" />`
    : t === 'OOC' ? html`<path d="M6 .8 12 11.2H0z" />` : html`<circle cx="6" cy="6" r="4.5" />`;
  return html`<span class="sev"><svg class="sevm ${t}" width=${s} height=${s} viewBox="0 0 12 12" role="img"
    aria-label=${NAMES[t]}>${shape}</svg>${label && html`<span>${label === true ? t : label}</span>`}</span>`;
};

export const IconBtn = ({ n, label, onClick, cls = '', ...p }) => html`
  <button type="button" class="ibtn ${cls}" aria-label=${label} title=${label} onClick=${onClick} ...${p}><${Icon} n=${n} /></button>`;

export function Seg({ options, value, onChange, label }) {
  return html`<div class="seg" role="radiogroup" aria-label=${label}>
    ${options.map((o) => {
      const [v, t] = Array.isArray(o) ? o : [o, o];
      return html`<button type="button" role="radio" aria-checked=${v === value} class=${v === value ? 'on' : ''}
        onClick=${() => onChange(v)}>${t}</button>`;
    })}</div>`;
}

export const Empty = ({ title, children, action }) => html`
  <div class="empty"><p class="et">${title}</p>${children && html`<p>${children}</p>`}${action}</div>`;
export const Problem = ({ msg }) => html`<div class="problem"><${Icon} n="unplug" s=${16} /><span>${msg}</span></div>`;

// Bottom sheet on phones, side panel on wide screens.
export function Sheet({ title, onClose, children, foot, tall }) {
  const ref = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const el = ref.current, was = document.activeElement;
    el.focus();
    const key = (e) => {
      const top = [...document.querySelectorAll('.sheet')].at(-1) === el;
      if (!top) return;
      if (e.key === 'Escape') { e.stopPropagation(); close.current(); }
      if (e.key === 'Tab') {
        const f = [...el.querySelectorAll('button,input,select,textarea,a[href],[tabindex="0"]')].filter((x) => !x.disabled && x.offsetParent);
        if (!f.length) return;
        const [a, z] = [f[0], f.at(-1)];
        if (e.shiftKey && (document.activeElement === a || document.activeElement === el)) { e.preventDefault(); z.focus(); }
        else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    document.body.classList.add('locked');
    return () => {
      document.removeEventListener('keydown', key);
      if (!document.querySelector('.sheet')) document.body.classList.remove('locked');
      was?.focus?.({ preventScroll: true });
    };
  }, []);
  // Drag the header down to dismiss.
  const drag = useRef(null);
  const down = (e) => { if (innerWidth < 900 && !e.target.closest('button')) { drag.current = e.clientY; e.currentTarget.setPointerCapture(e.pointerId); } };
  const move = (e) => { if (drag.current != null) ref.current.style.transform = `translateY(${Math.max(0, e.clientY - drag.current)}px)`; };
  const up = (e) => {
    if (drag.current == null) return;
    const far = e.clientY - drag.current > 110;
    drag.current = null;
    if (far) close.current(); else ref.current.style.transform = '';
  };
  return html`<div class="scrim" onClick=${(e) => e.target === e.currentTarget && onClose()}>
    <div class="sheet ${tall ? 'tall' : ''}" role="dialog" aria-modal="true" aria-label=${title} tabindex="-1" ref=${ref}>
      <header onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up}>
        <h2>${title}</h2><${IconBtn} n="x" label="Close" onClick=${onClose} /></header>
      <div class="sbody">${children}</div>
      ${foot && html`<footer>${foot}</footer>`}
    </div></div>`;
}

export const Field = ({ label, hint, error, children }) => html`<label class="field">
  <span class="fl">${label}</span>${children}
  ${error ? html`<span class="fe">${error}</span>` : hint && html`<span class="fh">${hint}</span>`}</label>`;

export const Text = ({ value, onInput, ...p }) => html`<input type="text" autocomplete="off" autocapitalize="off"
  spellcheck=${false} value=${value ?? ''} onInput=${(e) => onInput(e.target.value)} ...${p} />`;

export const Select = ({ value, options, onChange }) => html`<select value=${value} onChange=${(e) => onChange(e.target.value)}>
  ${options.map(([v, t]) => html`<option value=${v} selected=${v === value}>${t}</option>`)}</select>`;

export const Toggle = ({ value, onChange, label }) => html`<button type="button" class="toggle" role="switch"
  aria-checked=${!!value} onClick=${() => onChange(!value)}><span>${label}</span><i></i></button>`;

// A destructive button that asks once, in place.
export function Danger({ children, ask = 'Tap again to delete', onConfirm }) {
  const [armed, arm] = useState(false);
  useEffect(() => { if (armed) { const t = setTimeout(() => arm(false), 3500); return () => clearTimeout(t); } }, [armed]);
  return html`<button type="button" class="btn danger" onClick=${() => (armed ? onConfirm() : arm(true))}>${armed ? ask : children}</button>`;
}

const VARS = ['$fab', '$metric', '$kpi', '$entity', '$__interval', '$__rate_interval', '$__range'];
// PromQL editor made for thumbs: variables one tap away, metric names completed from the real source.
export function PromInput({ value, onInput, fab, kpi, rows = 3, placeholder, vars = VARS, test = true }) {
  const ref = useRef(null);
  const [sug, setSug] = useState([]);
  const [res, setRes] = useState(null);
  const [focus, setFocus] = useState(false);
  const fabVars = S.fabVars?.[fab] || [];
  const word = () => {
    const el = ref.current;
    return el.value.slice(0, el.selectionStart).match(/(?<![$"\w{])[A-Za-z_:][\w:]*$/)?.[0] || '';
  };
  const timer = useRef();
  const lookup = () => {
    clearTimeout(timer.current);
    const w = word();
    if (w.length < 2) return setSug([]);
    timer.current = setTimeout(async () => {
      try {
        const d = await api(`fabs/${encodeURIComponent(fab)}/names?q=${encodeURIComponent(w)}`);
        if (ref.current && word() === w) setSug(d.names.filter((n) => n !== w).slice(0, 12));
      } catch { setSug([]); }
    }, 220);
  };
  const insert = (t, replaceWord) => {
    const el = ref.current, w = replaceWord ? word() : '';
    const a = el.selectionStart - w.length, z = el.selectionEnd;
    const next = el.value.slice(0, a) + t + el.value.slice(z);
    // Write the field first, so the caret is right before the next key press arrives.
    el.value = next;
    el.focus();
    el.setSelectionRange(a + t.length, a + t.length);
    onInput(next);
    setSug([]);
  };
  const run = async () => {
    setRes({ busy: true });
    try { setRes(await api('try', { method: 'POST', body: { expr: value, fab, kpi: kpi || '' } })); }
    catch (e) { setRes({ error: e.message }); }
  };
  return html`<div class="prom ${focus ? 'focus' : ''}">
    <textarea ref=${ref} rows=${rows} spellcheck=${false} autocapitalize="off" autocomplete="off" autocorrect="off"
      placeholder=${placeholder} value=${value} onInput=${(e) => { onInput(e.target.value); setRes(null); lookup(); }}
      onFocus=${() => setFocus(true)} onBlur=${() => setFocus(false)} aria-label="PromQL"></textarea>
    <div class="chips" onPointerDown=${(e) => e.pointerType === 'mouse' && e.preventDefault()}>
      ${sug.length ? sug.map((n) => html`<button type="button" class="chip mono on" onClick=${() => insert(n, true)}>${n}</button>`)
        : [...vars, ...fabVars.map((v) => '$' + v)].map((v) => html`<button type="button" class="chip mono" onClick=${() => insert(v)}>${v}</button>`)}
    </div>
    ${test && value && html`<div class="ptest"><button type="button" class="link" onClick=${run}><${Icon} n="play" s=${14} /> Test on ${fab}</button>
      ${res?.busy && html`<span class="muted">Running…</span>`}
      ${res?.error && html`<p class="fe">${res.error}</p>`}
      ${res?.query && html`<p class="muted">${res.total ? `${res.total} series` : 'No data for this query'}</p>
        <code>${res.query}</code>
        ${res.rows.slice(0, 5).map((r) => html`<div class="prow"><span>${Object.entries(r.labels).filter(([k]) => k !== '__name__').map(([k, v]) => `${k}=${v}`).join(' ') || r.labels.__name__ || 'value'}</span><b>${r.v}</b></div>`)}`}
    </div>`}
  </div>`;
}

export function KpiPicker({ fab, value = [], multi, onChange, onClose }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState(null);
  const [sel, setSel] = useState(value);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => api(`fabs/${encodeURIComponent(fab)}/kpis?limit=80&q=${encodeURIComponent(q)}`)
      .then((d) => live && setRows(d), (e) => live && setRows({ rows: [], total: 0, error: e.message })), 150);
    return () => { live = false; clearTimeout(t); };
  }, [q, fab]);
  const pick = (id) => {
    if (!multi) { onChange([id]); onClose(); return; }
    setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  };
  const typed = q.trim();
  return html`<${Sheet} tall title=${multi ? 'Choose KPIs' : 'Choose a KPI'} onClose=${onClose}
    foot=${multi && html`<button type="button" class="btn primary" onClick=${() => { onChange(sel); onClose(); }}>Use ${sel.length} KPI${sel.length === 1 ? '' : 's'}</button>`}>
    <div class="searchbox stick"><${Icon} n="search" s=${18} /><input type="search" placeholder="Search name or group" value=${q} onInput=${(e) => setQ(e.target.value)} /></div>
    ${rows?.error && html`<${Problem} msg=${rows.error} />`}
    <ul class="rows">
      ${rows?.rows.map((r) => html`<li><button type="button" class="row" aria-pressed=${sel.includes(r.id)} onClick=${() => pick(r.id)}>
        <span class="grow"><b>${r.title}</b><small>${[r.group, r.id !== r.title && r.id].filter(Boolean).join(' · ')}</small></span>
        ${sel.includes(r.id) && html`<${Icon} n="check" s=${18} />`}</button></li>`)}
      ${typed && rows && !rows.rows.some((r) => r.id === typed) && html`<li><button type="button" class="row" onClick=${() => pick(typed)}>
        <span class="grow"><b>Use “${typed}”</b><small>Not in the catalog. The default trend query is applied.</small></span></button></li>`}
    </ul>
    ${rows && rows.total > rows.rows.length && html`<p class="note">${rows.total - rows.rows.length} more. Type to narrow down.</p>`}
  </${Sheet}>`;
}

export function Nav() {
  const { boot } = useStore();
  const { parts } = parse();
  const fab = S.fab || boot.fabs[0]?.id || '';
  const at = parts[0] === 'setup' ? 'setup' : parts[0] !== 'f' ? 'fabs' : parts[2] === 'alarms' ? 'alarms' : ['kpis', 'k'].includes(parts[2]) ? 'kpis' : 'boards';
  const items = [['fabs', 'factory', 'Fabs', href.fabs()], ['boards', 'layout-dashboard', 'Boards', href.board(fab, S.lastBoard)],
    ['alarms', 'bell', 'Alarms', href.alarms(fab)], ['kpis', 'search', 'KPIs', href.kpis(fab)], ['setup', 'sliders-horizontal', 'Setup', '#/setup']];
  return html`<nav class="nav" aria-label="Main">${items.map(([k, i, t, h]) => html`
    <a href=${h} class=${at === k ? 'on' : ''} aria-current=${at === k ? 'page' : null}><${Icon} n=${i} s=${22} /><span>${t}</span></a>`)}</nav>`;
}

export function Toast() {
  const { toast } = useStore();
  return html`<div class="toastbox" aria-live="polite">${toast && html`<div class="toast ${toast.bad ? 'bad' : ''}" onClick=${() => set({ toast: null })}>${toast.msg}</div>`}</div>`;
}
