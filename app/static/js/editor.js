// Board editor: arrange on the real layout, configure in a sheet with live preview.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.js';
import { RANGES, S, api, go, href, reloadBoot, set, stamp, toast, uid, useStore } from './core.js';
import { Danger, Empty, Field, Icon, IconBtn, KpiPicker, PromInput, Seg, Select, Sheet, Text, Toggle } from './ui.js';
import { FabSwitch, layout } from './screens.js';
import { TYPES, Widget } from './widgets.js';

const e = encodeURIComponent;
const clone = (x) => JSON.parse(JSON.stringify(x));
const blank = (type) => ({
  id: uid(), type, title: '', width: ['stat', 'alarm_count'].includes(type) ? 'half' : 'full', height: 'm',
  action: { type: 'auto', value: '' }, kpi: '', queries: [], unit: '', decimals: null, range: '', ucl: '', lcl: '', usl: '', lsl: '',
  severity: 'all', group: '', kpis: [], list_mode: 'picked', match: '', limit: type === 'ranking' ? 8 : type === 'ai_summary' ? 4 : 5, label: '', text: '', buttons: [], columns: 2,
});

export async function loadConfig() {
  const c = await api('config');
  S.fabVars = Object.fromEntries(c.fabs.map((f) => [f.id, Object.keys(f.vars)]));
  set({ config: c });
  return c;
}

function ActionFields({ a, onChange, fab, auto = true }) {
  const { boot } = useStore();
  const [pick, setPick] = useState(false);
  const types = [...(auto ? [['auto', 'Default']] : []), ['board', 'Open a board'], ['kpi', 'Open a KPI'], ['alarms', 'Open alarms'], ['url', 'Open a link'], ['none', 'Do nothing']];
  const setType = (type) => onChange({ type, value: type === 'board' ? boot.boards[0]?.id || '' : type === 'url' ? 'https://' : '' });
  return html`<${Field} label="When tapped"><${Select} value=${a.type} options=${types} onChange=${setType} /></${Field}>
    ${a.type === 'board' && html`<${Field} label="Board"><${Select} value=${a.value} options=${boot.boards.map((b) => [b.id, b.name])} onChange=${(value) => onChange({ ...a, value })} /></${Field}>`}
    ${a.type === 'alarms' && html`<${Field} label="Which alarms"><${Select} value=${a.value} options=${[['', 'All'], ['OOS', 'OOS only'], ['OOC', 'OOC only'], ...boot.groups.map((g) => [g, `Group: ${g}`])]} onChange=${(value) => onChange({ ...a, value })} /></${Field}>`}
    ${a.type === 'url' && html`<${Field} label="Address" hint="For example a Grafana dashboard"><${Text} value=${a.value} onInput=${(value) => onChange({ ...a, value })} inputmode="url" /></${Field}>`}
    ${a.type === 'kpi' && html`<${Field} label="KPI"><button type="button" class="pickbtn" onClick=${() => setPick(true)}>${boot.kpis[a.value]?.title || a.value || 'Choose a KPI'}<${Icon} n="chevron-right" s=${16} /></button></${Field}>`}
    ${pick && html`<${KpiPicker} fab=${fab} onClose=${() => setPick(false)} onChange=${([value]) => onChange({ ...a, value })} />`}`;
}

function QueryList({ w, patch, fab, one }) {
  const qs = w.queries.length ? w.queries : [{ expr: '', legend: '' }];
  const upd = (i, p) => patch({ queries: qs.map((q, k) => (k === i ? { ...q, ...p } : q)) });
  const vars = ['$fab', '$__interval', '$__rate_interval', '$__range'];
  return html`${qs.map((q, i) => html`<div class="field"><span class="fl">PromQL${qs.length > 1 ? ` ${i + 1}` : ''}
      ${qs.length > 1 && html`<button type="button" class="link" onClick=${() => patch({ queries: qs.filter((_, k) => k !== i) })}>Remove</button>`}</span>
      <${PromInput} value=${q.expr} fab=${fab} vars=${vars} placeholder=${'avg by (TOOL) (my_metric{FAB="$fab"})'} onInput=${(expr) => upd(i, { expr })} />
      <${Text} value=${q.legend} placeholder=${'Series name, e.g. {{TOOL}}'} aria-label="Series name" onInput=${(legend) => upd(i, { legend })} /></div>`)}
    ${!one && qs.length < 8 && html`<button type="button" class="link" onClick=${() => patch({ queries: [...qs, { expr: '', legend: '' }] })}><${Icon} n="plus" s=${16} /> Add query</button>`}`;
}

function Preview({ w, fab, range }) {
  const [st, setSt] = useState({ busy: true });
  const live = ['trend', 'stat', 'ranking'].includes(w.type);
  const ready = w.kpi || w.queries.some((q) => q.expr.trim());
  const sig = JSON.stringify(w);
  useEffect(() => {
    if (!live || !ready) return;
    let on = true;
    const t = setTimeout(() => {
      const body = { widget: { ...w, queries: w.queries.filter((q) => q.expr.trim()) }, fab, range };
      setSt((s) => ({ ...s, busy: true }));
      api('preview', { method: 'POST', body }).then((data) => on && setSt({ data, busy: false }), (x) => on && setSt({ error: x.message, busy: false }));
    }, 500);
    return () => { on = false; clearTimeout(t); };
  }, [sig, fab, range]);
  if (live && !ready) return html`<div class="preview"><p class="none">Pick a KPI or write a query to see a preview.</p></div>`;
  return html`<div class="preview ${w.width}"><${Widget} still w=${w} ctx=${{ fab, range, preview: live ? st : undefined }} /></div>`;
}

function WidgetSheet({ start, fab, range, isNew, onSave, onClose, onDelete }) {
  const { boot } = useStore();
  const [w, setW] = useState(start);
  const [src, setSrc] = useState(start.queries.length ? 'query' : 'kpi');
  const [pick, setPick] = useState(false);
  const patch = (p) => setW((o) => ({ ...o, ...p }));
  const t = w.type, data = t === 'trend' || t === 'stat';
  const groups = [['', 'Any group'], ...boot.groups.map((g) => [g, g])];
  const save = () => {
    const o = clone(w);
    o.queries = data && src === 'kpi' ? [] : o.queries.filter((q) => q.expr.trim());
    if (data && src === 'query') o.kpi = '';
    if (data && !o.kpi && !o.queries.length) return toast('Pick a KPI or add a query first', true);
    if (t === 'ranking' && !o.queries.length) return toast('Add a query first', true);
    if (t === 'heading' && !o.title.trim()) return toast('Type the heading first', true);
    if (t === 'buttons' && !o.buttons.length) return toast('Add at least one button', true);
    if (t === 'buttons' && o.buttons.some((b) => !b.label.trim())) return toast('Every button needs a label', true);
    return onSave(o);
  };
  return html`<${Sheet} tall title=${TYPES[t][1]} onClose=${onClose} foot=${html`${!isNew && html`<${Danger} onConfirm=${onDelete}>Delete</${Danger}>`}<button type="button" class="btn primary" onClick=${save}>${isNew ? 'Add to board' : 'Done'}</button>`}>
    <${Preview} w=${data ? (src === 'kpi' ? { ...w, queries: [] } : { ...w, kpi: '' }) : w} fab=${fab} range=${range} />
    ${data && html`<div class="field"><span class="fl">Show</span><${Seg} label="Source" options=${[['kpi', 'A KPI'], ['query', 'My own PromQL']]} value=${src} onChange=${setSrc} /></div>
      ${src === 'kpi' ? html`<${Field} label="KPI" hint="Limits, unit and the metric name of each fab come from the catalog.">
        <button type="button" class="pickbtn" onClick=${() => setPick(true)}>${boot.kpis[w.kpi]?.title || w.kpi || 'Choose a KPI'}<${Icon} n="chevron-right" s=${16} /></button></${Field}>`
      : html`<${QueryList} w=${w} patch=${patch} fab=${fab} one=${t === 'stat'} />`}`}
    ${t === 'ranking' && html`<${QueryList} w=${w} patch=${patch} fab=${fab} one />
      <${Field} label="Name rows by label" hint="Leave empty to use the labels that differ"><${Text} value=${w.label} placeholder="TOOL" onInput=${(label) => patch({ label })} /></${Field}>`}
    ${t !== 'text' && html`<${Field} label=${t === 'heading' ? 'Heading' : 'Title'} hint=${data && src === 'kpi' ? 'Empty uses the KPI name' : ''}><${Text} value=${w.title} onInput=${(title) => patch({ title })} /></${Field}>`}
    ${t === 'ai_summary' && html`<${Field} label="What to focus on" hint="Optional, for this block only. For example: put CMP first and mention repeat offenders."><textarea rows="3" maxlength="1000" value=${w.text} onInput=${(x) => patch({ text: x.target.value })}></textarea></${Field}>`}
    ${t === 'text' && html`<${Field} label="Note"><textarea rows="4" value=${w.text} onInput=${(x) => patch({ text: x.target.value })}></textarea></${Field}>`}

    ${t === 'kpi_list' && html`<div class="field"><span class="fl">Which KPIs</span><${Seg} label="Which KPIs" options=${[['picked', 'I choose'], ['group', 'A group'], ['alarming', 'In alarm']]} value=${w.list_mode} onChange=${(list_mode) => patch({ list_mode })} /></div>
      ${w.list_mode === 'picked' && html`<${Field} label="KPIs"><button type="button" class="pickbtn" onClick=${() => setPick(true)}>${w.kpis.length ? w.kpis.map((k) => boot.kpis[k]?.title || k).join(', ') : 'Choose KPIs'}<${Icon} n="chevron-right" s=${16} /></button></${Field}>`}`}
    ${(['alarm_count', 'alarm_list'].includes(t) || (t === 'kpi_list' && w.list_mode === 'alarming')) && html`
      <div class="field"><span class="fl">Severity</span><${Seg} label="Severity" options=${[['all', 'All'], ['OOS', 'OOS'], ['OOC', 'OOC']]} value=${w.severity} onChange=${(severity) => patch({ severity })} /></div>
      <${Field} label="Contains text" hint="Matches the KPI name and every alert label, e.g. a tool id"><${Text} value=${w.match} onInput=${(match) => patch({ match })} /></${Field}>`}
    ${(['ai_summary', 'alarm_count', 'alarm_list'].includes(t) || (t === 'kpi_list' && w.list_mode !== 'picked')) && html`<${Field} label="KPI group"><${Select} value=${w.group} options=${groups} onChange=${(group) => patch({ group })} /></${Field}>`}
    ${(['ai_summary', 'alarm_list', 'ranking'].includes(t) || (t === 'kpi_list' && w.list_mode !== 'picked')) && html`<${Field} label="Rows at most"><input type="number" min="1" max="50" value=${w.limit} onInput=${(x) => patch({ limit: Math.min(50, Math.max(1, +x.target.value || 1)) })} /></${Field}>`}

    ${t === 'buttons' && html`<div class="field"><span class="fl">Buttons per row</span><${Seg} label="Buttons per row" options=${[[1, '1'], [2, '2'], [3, '3'], [4, '4']]} value=${w.columns} onChange=${(columns) => patch({ columns })} /></div>
      ${w.buttons.map((b, i) => { const upd = (p) => patch({ buttons: w.buttons.map((x, k) => (k === i ? { ...x, ...p } : x)) }); return html`<fieldset><legend>Button ${i + 1}</legend>
        <${Field} label="Label"><${Text} value=${b.label} onInput=${(label) => upd({ label })} /></${Field}><${Field} label="Second line"><${Text} value=${b.note} onInput=${(note) => upd({ note })} /></${Field}>
        <${ActionFields} auto=${false} a=${b.action} fab=${fab} onChange=${(action) => upd({ action })} />
        <button type="button" class="link" onClick=${() => patch({ buttons: w.buttons.filter((_, k) => k !== i) })}>Remove button</button></fieldset>`; })}
      ${w.buttons.length < 12 && html`<button type="button" class="link" onClick=${() => patch({ buttons: [...w.buttons, { label: '', note: '', action: { type: 'board', value: boot.boards[0]?.id || '' } }] })}><${Icon} n="plus" s=${16} /> Add button</button>`}`}

    ${t !== 'heading' && html`<div class="field"><span class="fl">Width</span><${Seg} label="Width" options=${[['half', 'Half'], ['full', 'Full']]} value=${w.width} onChange=${(width) => patch({ width })} /></div>`}
    ${t === 'trend' && html`<div class="field"><span class="fl">Height</span><${Seg} label="Height" options=${[['s', 'Small'], ['m', 'Medium'], ['l', 'Large']]} value=${w.height} onChange=${(height) => patch({ height })} /></div>`}
    ${(data || t === 'ranking') && html`<details><summary>More options</summary>
      ${!(data && src === 'kpi') && html`<${Field} label="Unit"><${Text} value=${w.unit} onInput=${(unit) => patch({ unit })} /></${Field}>`}
      <${Field} label="Decimals"><input type="number" min="0" max="8" value=${w.decimals ?? ''} onInput=${(x) => patch({ decimals: x.target.value === '' ? null : Math.min(8, Math.max(0, +x.target.value)) })} /></${Field}>
      <${Field} label="Time range"><${Select} value=${w.range} options=${[['', 'Follow the board'], ...RANGES.map((r) => [r, `Always ${r}`])]} onChange=${(range) => patch({ range })} /></${Field}>
      ${data && src === 'query' && ['usl', 'ucl', 'lcl', 'lsl'].map((k) => html`<${Field} label=${k.toUpperCase()} hint=${k === 'usl' ? 'A number or a PromQL query' : ''}><${Text} value=${w[k]} onInput=${(v) => patch({ [k]: v })} /></${Field}>`)}
    </details>`}
    ${['trend', 'stat', 'alarm_count'].includes(t) && html`<${ActionFields} a=${w.action} fab=${fab} onChange=${(action) => patch({ action })} />`}
    ${pick && html`<${KpiPicker} fab=${fab} multi=${t === 'kpi_list'} value=${t === 'kpi_list' ? w.kpis : [w.kpi]} onClose=${() => setPick(false)}
      onChange=${(v) => patch(t === 'kpi_list' ? { kpis: v } : { kpi: v[0] })} />`}
  </${Sheet}>`;
}

function BoardSheet({ b, patch, onClose, onRestore }) {
  const { boot } = useStore();
  const [hist, setHist] = useState(null);
  const every = !b.fabs.length;
  return html`<${Sheet} tall title="Board settings" onClose=${onClose} foot=${html`<button type="button" class="btn primary" onClick=${onClose}>Done</button>`}>
    <${Field} label="Name"><${Text} value=${b.name} onInput=${(name) => patch({ name })} /></${Field}>
    <${Field} label="Opens with"><${Select} value=${b.default_range} options=${RANGES.map((r) => [r, `Last ${r}`])} onChange=${(default_range) => patch({ default_range })} /></${Field}>
    <div class="field"><span class="fl">Shown in</span>
      <${Toggle} label="Every fab" value=${every} onChange=${(v) => patch({ fabs: v ? [] : boot.fabs.map((f) => f.id) })} />
      ${!every && boot.fabs.map((f) => html`<${Toggle} label=${f.id} value=${b.fabs.includes(f.id)} onChange=${(v) => { const n = v ? [...b.fabs, f.id] : b.fabs.filter((x) => x !== f.id); if (n.length) patch({ fabs: n }); else toast('Keep at least one fab', true); }} />`)}</div>
    <div class="field"><span class="fl">Saved versions</span>
      ${!hist ? html`<button type="button" class="link" onClick=${() => api(`history/board/${e(b.id)}`).then(setHist, (x) => toast(x.message, true))}><${Icon} n="history" s=${16} /> Show versions</button>`
        : html`<ul class="rows">${hist.map((h, i) => html`<li><div class="row"><span class="grow"><b>${stamp(h.updated)}</b><small>${h.body.widgets.length} widgets</small></span>
          ${i === 0 ? html`<small class="muted">Current</small>` : html`<button type="button" class="link" onClick=${() => { onRestore(h.body); onClose(); }}>Bring back</button>`}</div></li>`)}</ul>`}</div>
  </${Sheet}>`;
}

export function Editor({ fab, id }) {
  const { boot, range } = useStore();
  const saved = boot.boards.find((b) => b.id === id);
  const [b, setB] = useState(() => saved && clone(saved));
  const [undo, setUndo] = useState([]);
  const [open, setOpen] = useState(null); // {kind:'add'|'board'|'fab'} or {kind:'widget', w, isNew, at}
  const [drag, setDrag] = useState(null);
  const [busy, setBusy] = useState(false);
  const dirty = b && JSON.stringify(b) !== JSON.stringify(saved);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  useEffect(() => {
    S.editing = true;
    loadConfig().catch(() => {});
    const warn = (x) => { if (dirtyRef.current) x.preventDefault(); };
    addEventListener('beforeunload', warn);
    return () => { S.editing = false; removeEventListener('beforeunload', warn); };
  }, []);
  const latest = useRef(b);
  latest.current = b;
  const change = (next) => { setUndo((u) => [...u.slice(-40), latest.current]); setB(next); };
  const put = (widgets) => change({ ...latest.current, widgets });

  // Drag by the handle. Pointer events work the same for touch, pen and mouse.
  const live = useRef(null);
  const grab = (ev, wid) => {
    ev.preventDefault();
    const before = latest.current;
    live.current = { wid, y: ev.clientY, x: ev.clientX };
    setDrag(wid);
    const place = () => {
      const c = live.current;
      if (!c) return;
      const over = document.elementsFromPoint(c.x, c.y).map((n) => n.closest?.('[data-w]')).find(Boolean)?.dataset.w;
      if (!over || over === wid) return;
      const ws = [...latest.current.widgets], from = ws.findIndex((w) => w.id === wid), to = ws.findIndex((w) => w.id === over);
      const r = document.querySelector(`[data-w="${over}"]`).getBoundingClientRect();
      // Only swap once past the middle, otherwise tall and short widgets flicker.
      const beside = ws[to].width === 'half' && ws[from].width === 'half';
      const past = beside ? true : to > from ? c.y > r.top + r.height / 2 : c.y < r.top + r.height / 2;
      if (!past) return;
      ws.splice(to, 0, ...ws.splice(from, 1));
      latest.current = { ...latest.current, widgets: ws };
      setB(latest.current);
    };
    const move = (x) => { live.current.x = x.clientX; live.current.y = x.clientY; place(); };
    const scroll = setInterval(() => {
      const y = live.current.y;
      const by = y < 110 ? -12 : y > innerHeight - 110 ? 12 : 0;
      if (by) { scrollBy(0, by); place(); }
    }, 16);
    const end = () => {
      clearInterval(scroll);
      live.current = null;
      setDrag(null);
      if (JSON.stringify(before) !== JSON.stringify(latest.current)) setUndo((u) => [...u.slice(-40), before]);
      removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  };
  const nudge = (i, d) => {
    const ws = [...b.widgets], j = i + d;
    if (j < 0 || j >= ws.length) return;
    [ws[i], ws[j]] = [ws[j], ws[i]];
    put(ws);
  };

  if (!b) return html`<main class="page"><${Empty} title="This board no longer exists" action=${html`<a class="btn primary" href=${href.board(fab)}>Back to boards</a>`} /></main>`;
  const save = async () => {
    if (!b.name.trim()) return toast('The board needs a name', true);
    setBusy(true);
    try {
      await api(`config/board/${e(b.id)}`, { method: 'PUT', body: b });
      dirtyRef.current = false;
      await reloadBoot();
      toast('Board saved for everyone');
      go(href.board(fab, b.id), true);
    } catch (x) { toast(x.status === 409 ? 'Someone else saved this board meanwhile. Leave and open it again to get their version.' : x.message, true); setBusy(false); }
  };
  const r = range || b.default_range;
  return html`<header class="top edit"><div class="bar">
      ${dirty ? html`<${Danger} ask="Discard changes?" onConfirm=${() => go(href.board(fab, id), true)}>Cancel</${Danger}>` : html`<button type="button" class="btn plain" onClick=${() => go(href.board(fab, id), true)}>Cancel</button>`}
      <button type="button" class="grow edname" onClick=${() => setOpen({ kind: 'board' })}><b>${b.name || 'Untitled'}</b><small>Name, fabs, versions</small></button>
      <${IconBtn} n="undo-2" label="Undo" disabled=${!undo.length} onClick=${() => { setB(undo.at(-1)); setUndo(undo.slice(0, -1)); }} />
      <button type="button" class="btn primary" disabled=${busy || !dirty} onClick=${save}>${busy ? 'Saving…' : 'Save'}</button></div></header>
    <main class="page editing">
      <p class="note pad">Shown with data of <button type="button" class="link" onClick=${() => setOpen({ kind: 'fab' })}>${fab}</button>. Drag the handle to move, tap a widget to change it.</p>
      <div class="grid">${layout(b.widgets).map((w) => { if (!w) return html`<div class="slot half"></div>`; const i = b.widgets.indexOf(w); return html`
        <div key=${w.id} data-w=${w.id} class="slot ${w.width} ${drag === w.id ? 'dragging' : ''}">
          <div class="tools"><button type="button" class="ibtn grip" aria-label="Move ${TYPES[w.type][1]}. Arrow keys also work." onPointerDown=${(x) => grab(x, w.id)}
              onKeyDown=${(x) => { const d = { ArrowUp: -1, ArrowDown: 1 }[x.key]; if (d) { x.preventDefault(); nudge(i, d); } }}><${Icon} n="grip-vertical" s=${18} /></button>
            <span class="grow">${w.width === 'full' && TYPES[w.type][1]}</span>
            ${w.type !== 'heading' && html`<${IconBtn} n=${w.width === 'half' ? 'square' : 'columns-2'} label=${w.width === 'half' ? 'Make full width' : 'Make half width'} onClick=${() => put(b.widgets.map((x) => (x === w ? { ...w, width: w.width === 'half' ? 'full' : 'half' } : x)))} />`}
            <${IconBtn} n="copy" label="Duplicate" onClick=${() => put(b.widgets.flatMap((x) => (x === w ? [w, { ...clone(w), id: uid() }] : [x])))} />
            <${IconBtn} n="trash-2" label="Delete" onClick=${() => { put(b.widgets.filter((x) => x !== w)); toast('Deleted. Undo is at the top.'); }} /></div>
          <div class="hit" role="button" tabindex="0" aria-label="Change ${w.title || TYPES[w.type][1]}" onClick=${() => setOpen({ kind: 'widget', w })}
            onKeyDown=${(x) => x.key === 'Enter' && setOpen({ kind: 'widget', w })}><div class="inert"><${EditBody} w=${w} fab=${fab} range=${r} saved=${saved} /></div></div>
        </div>`; })}</div>
      ${!b.widgets.length && html`<${Empty} title="Start with a widget">Trend charts, alarm lists and buttons all work without writing PromQL.</${Empty}>`}
      <button type="button" class="btn wide add" onClick=${() => setOpen({ kind: 'add' })}><${Icon} n="plus" s=${18} /> Add widget</button>
    </main>
    ${open?.kind === 'add' && html`<${Sheet} tall title="Add widget" onClose=${() => setOpen(null)}><ul class="rows">${Object.entries(TYPES).map(([k, [ic, t, d]]) => html`
      <li><button type="button" class="row" onClick=${() => setOpen({ kind: 'widget', w: blank(k), isNew: true })}><span class="tico"><${Icon} n=${ic} /></span><span class="grow"><b>${t}</b><small>${d}</small></span></button></li>`)}</ul></${Sheet}>`}
    ${open?.kind === 'widget' && html`<${WidgetSheet} key=${open.w.id} start=${open.w} isNew=${open.isNew} fab=${fab} range=${r} onClose=${() => setOpen(null)}
      onDelete=${() => { put(b.widgets.filter((x) => x.id !== open.w.id)); setOpen(null); }}
      onSave=${(w) => { put(open.isNew ? [...b.widgets, w] : b.widgets.map((x) => (x.id === w.id ? w : x))); setOpen(null); if (open.isNew) requestAnimationFrame(() => scrollTo({ top: document.body.scrollHeight })); }} />`}
    ${open?.kind === 'board' && html`<${BoardSheet} b=${b} patch=${(p) => change({ ...latest.current, ...p })} onClose=${() => setOpen(null)} onRestore=${(body) => { change({ ...body, rev: b.rev }); toast('Version loaded. Save to keep it.'); }} />`}
    ${open?.kind === 'fab' && html`<${FabSwitch} fab=${fab} to=${(f) => { queueMicrotask(() => {}); return href.edit(f, id); }} onClose=${() => setOpen(null)} />`}`;
}

// Unsaved widgets are not known to the server yet, so they go through the preview endpoint.
function EditBody({ w, fab, range, saved }) {
  const same = saved.widgets.find((x) => x.id === w.id);
  if (same && JSON.stringify(same) === JSON.stringify(w)) return html`<${Widget} still w=${w} ctx=${{ fab, board: saved.id, range }} />`;
  return html`<${Preview} w=${w} fab=${fab} range=${range} />`;
}
