// Setup: everything an editor configures outside of a board.
import { html, useEffect, useMemo, useState } from '../vendor/preact-htm.js';
import { S, api, go, href, invalidate, parse, reloadBoot, set, startRefresh, toast, uid, useStore } from './core.js';
import { Danger, Empty, Field, Icon, IconBtn, PromInput, Seg, Select, Sev, Sheet, Text, Toggle } from './ui.js';
import { boardsFor } from './screens.js';
import { loadConfig } from './editor.js';

const e = encodeURIComponent;
const clone = (x) => JSON.parse(JSON.stringify(x));
const LIMS = [['ucl', 'UCL'], ['lcl', 'LCL'], ['usl', 'USL'], ['lsl', 'LSL'], ['target', 'Target / CL']];
const TREND = { value: '', ucl: '', lcl: '', usl: '', lsl: '', target: '' };
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

async function save(kind, id, body) {
  await api(`config/${kind}/${e(id)}`, { method: 'PUT', body });
  await Promise.all([loadConfig(), reloadBoot()]);
  invalidate();
  startRefresh();
}
async function remove(kind, id) {
  await api(`config/${kind}/${e(id)}`, { method: 'DELETE' });
  await Promise.all([loadConfig(), reloadBoot()]);
  invalidate();
}

const Page = ({ title, to = '#/setup', right, children }) => html`<header class="top"><div class="bar">
  ${to && html`<a class="ibtn" href=${to} aria-label="Back"><${Icon} n="arrow-left" /></a>`}<h1 class="grow">${title}</h1>${right}</div></header>
  <main class="page">${children}</main>`;

// A sheet that edits a copy and saves it; server messages show up next to the button.
function Form({ title, kind, start, isNew, onClose, children, valid, canDelete = true }) {
  const [d, setD] = useState(() => clone(start));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const patch = (p) => { setErr(''); setD((o) => ({ ...o, ...p })); };
  const run = async (f, msg) => {
    setBusy(true);
    try { await f(); toast(msg); onClose(); } catch (x) { setErr(x.message); setBusy(false); }
  };
  const submit = () => {
    const bad = valid?.(d);
    if (bad) return setErr(bad);
    return run(() => save(kind, kind === 'settings' ? 'main' : d.id, d), 'Saved');
  };
  return html`<${Sheet} tall title=${title} onClose=${onClose} foot=${html`${err && html`<p class="fe wide">${err}</p>`}
    ${!isNew && canDelete && html`<${Danger} onConfirm=${() => run(() => remove(kind, d.id), 'Deleted')}>Delete</${Danger}>`}
    <button type="button" class="btn primary" disabled=${busy} onClick=${submit}>Save</button>`}>${children(d, patch)}</${Sheet}>`;
}

function Pairs({ value, onChange, k, v }) {
  const [rows, setRows] = useState(() => Object.entries(value));
  const upd = (r) => { setRows(r); onChange(Object.fromEntries(r.filter(([a]) => a.trim()).map(([a, b]) => [a.trim(), b]))); };
  return html`<div class="pairs">${rows.map(([a, b], i) => html`<div><${Text} value=${a} placeholder=${k} aria-label=${k} onInput=${(x) => upd(rows.map((r, j) => (j === i ? [x, r[1]] : r)))} />
    <${Text} value=${b} placeholder=${v} aria-label=${v} onInput=${(x) => upd(rows.map((r, j) => (j === i ? [r[0], x] : r)))} />
    <${IconBtn} n="x" label="Remove" onClick=${() => upd(rows.filter((_, j) => j !== i))} /></div>`)}
    <button type="button" class="link" onClick=${() => setRows([...rows, ['', '']])}><${Icon} n="plus" s=${16} /> Add</button></div>`;
}

function TrendFields({ t, onChange, fab, kpi, inherit }) {
  return html`<div class="field"><span class="fl">Trend query</span><${PromInput} value=${t.value} fab=${fab} kpi=${kpi} placeholder=${inherit?.value || '$metric{FAB="$fab",$entity}'} onInput=${(value) => onChange({ ...t, value })} /></div>
    ${LIMS.map(([k, n]) => html`<div class="field"><span class="fl">${n}</span><${PromInput} rows=${1} value=${t[k]} fab=${fab} kpi=${kpi} placeholder=${inherit?.[k] || 'Number or PromQL'} onInput=${(v) => onChange({ ...t, [k]: v })} /></div>`)}
    <p class="note">${inherit ? 'Empty fields inherit the grey text. ' : ''}A single “-” switches a limit off.</p>`;
}

// ---- Data sources ----
function SourceForm({ start, isNew, onClose }) {
  const { config } = useStore();
  const [res, setRes] = useState(null);
  const py = (u) => /^python:\/\/([^/]*)\/?(.*)$/.exec(u);
  const test = async (d) => {
    setRes({ busy: true });
    try { const r = await api('test-source', { method: 'POST', body: strip({ ...d, id: d.id || 'test' }) }); setRes({ ok: `Connected in ${r.ms} ms. ${r.firing} alerts firing.` }); }
    catch (x) { setRes({ bad: x.message }); }
  };
  return html`<${Form} title=${isNew ? 'New data source' : start.name || start.id} kind="source" start=${start} isNew=${isNew} onClose=${onClose}
    valid=${(d) => (!d.id ? 'Give it a short id' : S.config.sources.some((s) => s.id === d.id) && isNew ? 'That id is taken' : '')}>${(d, patch) => html`
    ${isNew && html`<${Field} label="Id" hint="Short and permanent, e.g. prom-f12"><${Text} value=${d.id} onInput=${(id) => patch({ id })} /></${Field}>`}
    <${Field} label="Name"><${Text} value=${d.name} onInput=${(name) => patch({ name })} /></${Field}>
    <div class="field"><span class="fl">Get data through</span><${Seg} label="Get data through" options=${[['url', 'Address'], ['py', 'Python code']]} value=${py(d.url) ? 'py' : 'url'}
      onChange=${(v) => { setRes(null); patch({ url: v === 'py' ? `python://${config.connectors[0] || 'example'}/` : '', auth: 'none' }); }} /></div>
    ${py(d.url) ? html`<${Field} label="File" hint="Files in the connectors folder on the server. Copy example.py to start your own."><${Select} value=${py(d.url)[1]} options=${config.connectors.map((c) => [c, `${c}.py`])} onChange=${(c) => patch({ url: `python://${c}/${py(d.url)[2]}` })} /></${Field}>
      <${Field} label="Site" hint="Handed to your code as site, e.g. F12, so one file can serve every fab"><${Text} value=${py(d.url)[2]} onInput=${(v) => patch({ url: `python://${py(d.url)[1]}/${v.trim()}` })} /></${Field}>` : html`
    <${Field} label="URL" hint="Prometheus, Thanos, Mimir or VictoriaMetrics. A Grafana data source proxy also works: https://grafana/api/datasources/proxy/uid/<uid>"><${Text} value=${d.url} inputmode="url" placeholder="http://prometheus-f12:9090" onInput=${(url) => patch({ url })} /></${Field}>
    <div class="field"><span class="fl">Sign in with</span><${Seg} label="Authentication" options=${[['none', 'Nothing'], ['basic', 'Password'], ['bearer', 'Token']]} value=${d.auth} onChange=${(auth) => patch({ auth })} /></div>
    ${d.auth === 'basic' && html`<${Field} label="User"><${Text} value=${d.username} onInput=${(username) => patch({ username })} /></${Field}>`}
    ${d.auth !== 'none' && html`<${Field} label=${d.auth === 'basic' ? 'Password' : 'Token'} hint="Or env:PROM_F12_TOKEN to read it from the server environment"><input type="password" autocomplete="new-password" value=${d.secret} onFocus=${(x) => x.target.select()} onInput=${(x) => patch({ secret: x.target.value })} /></${Field}>`}`}
    <details><summary>More options</summary>
      <${Toggle} label="Check TLS certificate" value=${d.verify_tls} onChange=${(verify_tls) => patch({ verify_tls })} />
      <${Field} label="Scrape interval, seconds" hint="Charts never ask for a finer step than this"><input type="number" min="1" value=${d.scrape_seconds} onInput=${(x) => patch({ scrape_seconds: +x.target.value || 30 })} /></${Field}>
      <${Field} label="Time out after, seconds"><input type="number" min="1" max="120" value=${d.timeout_seconds} onInput=${(x) => patch({ timeout_seconds: +x.target.value || 10 })} /></${Field}>
      <${Field} label="Request method"><${Select} value=${d.method} options=${[['POST', 'POST (long queries)'], ['GET', 'GET (strict proxies)']]} onChange=${(method) => patch({ method })} /></${Field}>
      <div class="field"><span class="fl">Extra headers</span><${Pairs} value=${d.headers} k="X-Scope-OrgID" v="value" onChange=${(headers) => patch({ headers })} /></div>
    </details>
    <button type="button" class="btn wide" onClick=${() => test(d)} disabled=${res?.busy || !d.url}>${res?.busy ? 'Connecting…' : 'Test connection'}</button>
    ${res?.ok && html`<p class="okmsg"><${Icon} n="check" s=${16} /> ${res.ok}</p>`}${res?.bad && html`<p class="fe">${res.bad}</p>`}`}</${Form}>`;
}
const strip = ({ rev, ...d }) => d;

// ---- Fabs ----
function FabForm({ start, isNew, onClose }) {
  const { config } = useStore();
  const st = config.settings;
  const test = isNew ? S.boot.fabs[0]?.id || '' : start.id;
  return html`<${Form} title=${isNew ? 'New fab' : start.id} kind="fab" start=${start} isNew=${isNew} onClose=${onClose}
    valid=${(d) => (!d.id ? 'Enter the fab code' : isNew && config.fabs.some((f) => f.id === d.id) ? 'That fab exists already' : !d.source ? 'Choose a data source' : '')}>${(d, patch) => html`
    ${isNew && html`<${Field} label="Fab code" hint="Exactly as in the FAB label, e.g. F12. It fills $fab in every query."><${Text} value=${d.id} onInput=${(id) => patch({ id })} /></${Field}>`}
    <${Field} label="Name"><${Text} value=${d.name} onInput=${(name) => patch({ name })} /></${Field}>
    <${Field} label="Data source"><${Select} value=${d.source} options=${[['', 'Choose…'], ...config.sources.map((s) => [s.id, s.name || s.id])]} onChange=${(source) => patch({ source })} /></${Field}>
    <${Field} label="Position in the list"><input type="number" value=${d.order} onInput=${(x) => patch({ order: +x.target.value || 0 })} /></${Field}>
    <div class="field"><span class="fl">Variables</span><${Pairs} value=${d.vars} k="prefix" v="f12_" onChange=${(vars) => patch({ vars })} /><span class="fh">Use them as $prefix in any query, for whatever differs between fabs.</span></div>
    <details open=${Object.values(d.trend).some(Boolean)}><summary>This fab names its metrics differently</summary>
      <${TrendFields} t=${d.trend} fab=${test} kpi=${config.kpis[0]?.id} inherit=${st.trend} onChange=${(trend) => patch({ trend })} /></details>
    <details open=${!!(d.alert_query || d.kpi_label || d.type_label)}><summary>This fab labels its alerts differently</summary>
      <div class="field"><span class="fl">Alert query</span><${PromInput} value=${d.alert_query} fab=${test} vars=${['$fab']} placeholder=${st.alert_query} onInput=${(alert_query) => patch({ alert_query })} /></div>
      ${[['kpi_label', 'KPI label'], ['type_label', 'OOC/OOS label'], ['oos_value', 'Value that means OOS'], ['ooc_value', 'Value that means OOC']].map(([k, n]) => html`<${Field} label=${n}><${Text} value=${d[k]} placeholder=${st[k]} onInput=${(v) => patch({ [k]: v })} /></${Field}>`)}
      <${Field} label="Tool labels"><${Text} value=${d.entity_labels?.join(', ') ?? ''} placeholder=${st.entity_labels.join(', ')} onInput=${(v) => patch({ entity_labels: v.trim() ? v.split(',').map((x) => x.trim()).filter(Boolean) : null })} /></${Field}>
    </details>`}</${Form}>`;
}

// ---- KPIs ----
function KpiForm({ start, isNew, onClose }) {
  const { config, boot } = useStore();
  const [fab, setFab] = useState(boot.fabs[0]?.id || '');
  const fabCfg = config.fabs.find((f) => f.id === fab);
  return html`<${Form} title=${isNew ? 'New KPI' : start.title || start.id} kind="kpi" start=${start} isNew=${isNew} onClose=${onClose}
    valid=${(d) => (!d.id ? 'Enter the KPI key' : isNew && config.kpis.some((k) => k.id === d.id) ? 'That KPI exists already' : '')}>${(d, patch) => {
      const over = d.fabs[fab] || { ...TREND, metric: '' };
      const setOver = (o) => { const f = { ...d.fabs, [fab]: o }; if (!Object.values(o).some(Boolean)) delete f[fab]; patch({ fabs: f }); };
      const inh = Object.fromEntries(Object.keys(TREND).map((k) => [k, fabCfg?.trend[k] || config.settings.trend[k]]));
      return html`
      ${isNew ? html`<${Field} label="KPI key" hint=${`Exactly as in the ${config.settings.kpi_label} label of ALERTS`}><${Text} value=${d.id} onInput=${(id) => patch({ id })} /></${Field}>` : html`<p class="note mono">${d.id}</p>`}
      <${Field} label="Name on screen"><${Text} value=${d.title} onInput=${(title) => patch({ title })} /></${Field}>
      <div class="two"><${Field} label="Unit"><${Text} value=${d.unit} onInput=${(unit) => patch({ unit })} /></${Field}>
        <${Field} label="Decimals"><input type="number" min="0" max="8" value=${d.decimals ?? ''} onInput=${(x) => patch({ decimals: x.target.value === '' ? null : +x.target.value })} /></${Field}></div>
      <${Field} label="Group" hint="Etch, Litho… Boards and filters use it"><${Text} value=${d.group} list="groups" onInput=${(group) => patch({ group })} /></${Field}><datalist id="groups">${boot.groups.map((g) => html`<option value=${g} />`)}</datalist>
      <${Field} label="Metric name" hint="Only if it is not the same as the key. Fills $metric."><${Text} value=${d.metric} placeholder=${d.id} onInput=${(metric) => patch({ metric })} /></${Field}>
      <details open=${Object.values(d.queries).some(Boolean)}><summary>Own queries and limits, all fabs</summary><${TrendFields} t=${d.queries} fab=${fab} kpi=${d.id} inherit=${inh} onChange=${(queries) => patch({ queries })} /></details>
      <details open=${Object.keys(d.fabs).length > 0}><summary>Different in one fab${Object.keys(d.fabs).length ? `: ${Object.keys(d.fabs).join(', ')}` : ''}</summary>
        <div class="field"><${Seg} label="Fab" options=${boot.fabs.map((f) => f.id)} value=${fab} onChange=${setFab} /></div>
        <${Field} label="Metric name in ${fab}"><${Text} value=${over.metric} placeholder=${d.metric || d.id} onInput=${(metric) => setOver({ ...over, metric })} /></${Field}>
        <${TrendFields} key=${fab} t=${over} fab=${fab} kpi=${d.id} inherit=${Object.fromEntries(Object.keys(TREND).map((k) => [k, d.queries[k] || inh[k]]))} onChange=${setOver} /></details>`;
    }}</${Form}>`;
}
const NEW = {
  sources: { id: '', name: '', url: '', auth: 'none', username: '', secret: '', headers: {}, verify_tls: true, method: 'POST', timeout_seconds: 10, scrape_seconds: 30 },
  fabs: { id: '', name: '', source: '', order: 0, vars: {}, alert_query: '', kpi_label: '', type_label: '', oos_value: '', ooc_value: '', entity_labels: null, trend: TREND },
  kpis: { id: '', title: '', unit: '', decimals: null, group: '', metric: '', queries: TREND, fabs: {} },
};
const FORMS = { sources: SourceForm, fabs: FabForm, kpis: KpiForm };
const INFO = {
  sources: ['Data sources', 'No data source yet', 'Each fab reads from one Prometheus. Add them here first.', (d) => [d.name || d.id, d.url]],
  fabs: ['Fabs', 'No fab yet', 'A fab connects a code such as F12 to its data source.', (d) => [d.id, [d.name, S.config.sources.find((s) => s.id === d.source)?.name || d.source].filter(Boolean).join(' · ')]],
  kpis: ['KPI catalog', 'The catalog is empty', 'KPIs work without it. Add them here to give them a name, unit, group or their own query.', (d) => [d.title || d.id, [d.group, d.id].filter(Boolean).join(' · ')]],
};

function List({ kind }) {
  const { config } = useStore();
  const [open, setOpen] = useState(null);
  const [q, setQ] = useState(parse().q.q || '');
  const [csv, setCsv] = useState(false);
  const [title, none, why, text] = INFO[kind];
  const Fm = FORMS[kind];
  const all = config[kind];
  const rows = all.filter((d) => !q || text(d).join(' ').toLowerCase().includes(q.toLowerCase()));
  const add = () => setOpen({ d: kind === 'fabs' ? { ...NEW.fabs, source: config.sources[0]?.id || '', order: all.length } : { ...NEW[kind], id: kind === 'kpis' && !rows.length ? q : '' }, isNew: true });
  return html`<${Page} title=${title} right=${html`${kind === 'kpis' && html`<${IconBtn} n="upload" label="Import from spreadsheet" onClick=${() => setCsv(true)} />`}<${IconBtn} n="plus" label="Add" onClick=${add} />`}>
    ${kind === 'kpis' && html`<div class="filters"><div class="searchbox"><${Icon} n="search" s=${18} /><input type="search" placeholder="Search the catalog" value=${q} onInput=${(x) => setQ(x.target.value)} /></div></div>`}
    ${!rows.length && html`<${Empty} title=${all.length ? 'Nothing found' : none} action=${html`<button type="button" class="btn primary" onClick=${add}>Add${kind === 'kpis' && q ? ` “${q}”` : ''}</button>`}>${all.length ? '' : why}</${Empty}>`}
    <ul class="rows">${rows.slice(0, 200).map((d) => { const [a, b] = text(d); return html`<li key=${d.id}><button type="button" class="row" onClick=${() => setOpen({ d })}><span class="grow"><b>${a}</b><small>${b}</small></span><${Icon} n="chevron-right" s=${16} /></button></li>`; })}</ul>
    ${rows.length > 200 && html`<p class="note pad">${rows.length - 200} more. Search to narrow down.</p>`}
    ${open && html`<${Fm} start=${open.d} isNew=${open.isNew} onClose=${() => setOpen(null)} />`}
    ${csv && html`<${CsvSheet} onClose=${() => setCsv(false)} />`}</${Page}>`;
}

function CsvSheet({ onClose }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const run = async () => {
    try { const r = await api('import/kpis', { method: 'POST', body: { text } }); await Promise.all([loadConfig(), reloadBoot()]); invalidate(); toast(`${r.count} KPIs imported`); onClose(); }
    catch (x) { setErr(x.message); }
  };
  return html`<${Sheet} tall title="Import KPIs" onClose=${onClose} foot=${html`${err && html`<p class="fe wide">${err}</p>`}<button type="button" class="btn primary" disabled=${!text.trim()} onClick=${run}>Import</button>`}>
    <p>Copy the cells from Excel and paste them here, header row included. Only <code>kpi</code> is required.</p>
    <pre>kpi,title,unit,group,metric,usl,ucl,lcl,lsl${'\n'}etch_rate,Etch rate,nm/min,Etch,,427,421,403,397</pre>
    <p class="note">Columns: kpi, fab, title, unit, decimals, group, metric, value, ucl, lcl, usl, lsl, target. With a <code>fab</code> the row only changes that fab. Blank cells keep what is there.</p>
    <${Field} label="Cells"><textarea rows="9" class="mono" value=${text} onInput=${(x) => { setText(x.target.value); setErr(''); }}></textarea></${Field}></${Sheet}>`;
}

// ---- Boards ----
function Boards() {
  const { boot, config } = useStore();
  const [add, setAdd] = useState(false);
  const [list, setList] = useState(config.boards);
  useEffect(() => setList(config.boards), [config]);
  const move = async (i, d) => {
    const n = [...list];
    [n[i], n[i + d]] = [n[i + d], n[i]];
    setList(n);
    try {
      for (const [k, b] of n.entries()) if (b.order !== k) await api(`config/board/${e(b.id)}`, { method: 'PUT', body: { ...b, order: k } });
      await Promise.all([loadConfig(), reloadBoot()]);
    } catch (x) { toast(x.message, true); loadConfig(); }
  };
  const fabFor = (b) => b.fabs[0] || S.fab || boot.fabs[0]?.id;
  const open = (b) => (boot.fabs.length ? go(href.edit(fabFor(b), b.id)) : toast('Add a fab first', true));
  const del = async (b) => { try { await remove('board', b.id); toast(`${b.name} deleted`); } catch (x) { toast(x.message, true); } };
  return html`<${Page} title="Boards" right=${html`<${IconBtn} n="plus" label="New board" onClick=${() => setAdd(true)} />`}>
    <p class="note pad">Boards are the tabs people see under a fab, in this order.</p>
    ${!list.length && html`<${Empty} title="No boards yet" action=${html`<button type="button" class="btn primary" onClick=${() => setAdd(true)}>New board</button>`} />`}
    <ul class="rows">${list.map((b, i) => html`<li key=${b.id}><div class="row brow"><button type="button" class="grow plainbtn" onClick=${() => open(b)}><b>${b.name}</b><small>${b.widgets.length} widgets · ${b.fabs.length ? b.fabs.join(', ') : 'every fab'}</small></button>
      <${IconBtn} n="arrow-up" label="Move up" disabled=${!i} onClick=${() => move(i, -1)} /><${IconBtn} n="arrow-down" label="Move down" disabled=${i === list.length - 1} onClick=${() => move(i, 1)} />
      <${Danger} ask="Sure?" onConfirm=${() => del(b)}>Delete</${Danger}></div></li>`)}</ul>
    ${add && html`<${NewBoard} onClose=${() => setAdd(false)} count=${list.length} />`}</${Page}>`;
}
function NewBoard({ onClose, count }) {
  const { boot } = useStore();
  const [name, setName] = useState('');
  const [from, setFrom] = useState('');
  const [mode, setMode] = useState('new');
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState(null);
  const open = (id) => { if (boot.fabs.length) go(href.edit(S.fab || boot.fabs[0].id, id)); else { toast('Board created. Add a fab to edit it.'); onClose(); } };
  const run = async () => {
    try {
      if (mode === 'grafana') {
        let doc; try { doc = JSON.parse(text); } catch { return setErr('That is not valid JSON'); }
        const r = await api('import/grafana', { method: 'POST', body: { doc } });
        await reloadBoot();
        return setDone(r);
      }
      if (!name.trim()) return setErr('Give the board a name');
      const id = `${slug(name) || 'board'}-${uid().slice(0, 4)}`;
      const base = boot.boards.find((b) => b.id === from);
      await save('board', id, { id, name, order: count, fabs: base?.fabs || [], default_range: base?.default_range || '24h', widgets: (base?.widgets || []).map((w) => ({ ...w, id: uid() })) });
      return open(id);
    } catch (x) { return setErr(x.message); }
  };
  if (done) return html`<${Sheet} title="Dashboard imported" onClose=${onClose} foot=${html`<button type="button" class="btn primary" onClick=${() => open(done.id)}>Open in editor</button>`}>
    <p>${done.widgets} widgets were created.</p>${done.warnings.length > 0 && html`<p><b>Please check</b></p><ul class="plain">${done.warnings.map((w) => html`<li>${w}</li>`)}</ul>`}</${Sheet}>`;
  return html`<${Sheet} tall title="New board" onClose=${onClose} foot=${html`${err && html`<p class="fe wide">${err}</p>`}<button type="button" class="btn primary" onClick=${run}>${mode === 'grafana' ? 'Import' : 'Create'}</button>`}>
    <div class="field"><${Seg} label="Start with" options=${[['new', 'Build here'], ['grafana', 'From Grafana']]} value=${mode} onChange=${(m) => { setMode(m); setErr(''); }} /></div>
    ${mode === 'new' ? html`<${Field} label="Name"><${Text} value=${name} placeholder="Etch night shift" onInput=${(v) => { setName(v); setErr(''); }} /></${Field}>
      <${Field} label="Start from"><${Select} value=${from} options=${[['', 'Empty board'], ...boot.boards.map((b) => [b.id, `Copy of ${b.name}`])]} onChange=${setFrom} /></${Field}>`
    : html`<p>In Grafana open the dashboard, then Export, and copy the JSON. Panels become phone-sized widgets with the same PromQL.</p>
      <${Field} label="Dashboard JSON"><textarea rows="10" class="mono" value=${text} onInput=${(x) => { setText(x.target.value); setErr(''); }}></textarea></${Field}>`}</${Sheet}>`;
}

// ---- Rules shared by all fabs ----
function Rules() {
  const { config, boot } = useStore();
  const [d, setD] = useState(() => clone(config.settings));
  const [tool, setTool] = useState(config.settings.entity_labels.join(', '));
  const [err, setErr] = useState('');
  const patch = (p) => { setErr(''); setD({ ...d, ...p }); };
  const fab = S.fab || boot.fabs[0]?.id;
  const dirty = JSON.stringify(d) !== JSON.stringify(config.settings);
  const run = async () => { try { await save('settings', 'main', d); setD(clone(S.config.settings)); toast('Saved'); } catch (x) { setErr(x.message); } };
  return html`<${Page} title="Alarm and trend rules" right=${html`<button type="button" class="btn primary" disabled=${!dirty} onClick=${run}>Save</button>`}><div class="form">
    ${err && html`<p class="fe">${err}</p>`}
    <p class="note">These apply to every fab. A fab or a KPI can override any of them.</p>
    <h2 class="sect">Alarms</h2>
    <div class="field"><span class="fl">Alert query</span><${PromInput} value=${d.alert_query} fab=${fab} vars=${['$fab']} onInput=${(alert_query) => patch({ alert_query })} /><span class="fh">Prometheus writes this metric in capitals: ALERTS.</span></div>
    <div class="two"><${Field} label="KPI label"><${Text} value=${d.kpi_label} onInput=${(kpi_label) => patch({ kpi_label })} /></${Field}><${Field} label="OOC/OOS label"><${Text} value=${d.type_label} onInput=${(type_label) => patch({ type_label })} /></${Field}></div>
    <div class="two"><${Field} label="Value for OOS"><${Text} value=${d.oos_value} onInput=${(oos_value) => patch({ oos_value })} /></${Field}><${Field} label="Value for OOC"><${Text} value=${d.ooc_value} onInput=${(ooc_value) => patch({ ooc_value })} /></${Field}></div>
    <${Field} label="Tool labels" hint="Labels that say where it happened, e.g. TOOL, CHAMBER. They fill $entity, so an alarm opens the trend of exactly that tool."><${Text} value=${tool} onInput=${(v) => { setTool(v); patch({ entity_labels: v.split(',').map((x) => x.trim()).filter(Boolean) }); }} /></${Field}>
    <h2 class="sect">Trend of a KPI</h2>
    <p class="note">One pattern draws every KPI. $kpi is the KPI name from the alarm, $metric its metric name (the same unless the catalog says otherwise).</p>
    <${TrendFields} t=${d.trend} fab=${fab} kpi=${config.kpis[0]?.id} onChange=${(trend) => patch({ trend })} />
    <h2 class="sect">App</h2>
    <${Field} label="Name"><${Text} value=${d.title} onInput=${(title) => patch({ title })} /></${Field}>
    <${Field} label="Refresh every, seconds"><input type="number" min="10" max="3600" value=${d.refresh_seconds} onInput=${(x) => patch({ refresh_seconds: +x.target.value || 30 })} /></${Field}></div></${Page}>`;
}

// ---- Spec limits from a company API or Oracle ----
const COLS = [['col_kpi', 'KPI'], ['col_fab', 'Fab'], ['col_usl', 'USL'], ['col_lsl', 'LSL'], ['col_ucl', 'UCL'], ['col_lcl', 'LCL'], ['col_target', 'Target / CL']];
function Specs() {
  const { config } = useStore();
  const [d, setD] = useState(() => clone(config.spec));
  const [lab, setLab] = useState(config.spec.match_labels.join(', '));
  const [res, setRes] = useState(null);
  const [now, setNow] = useState(null);
  useEffect(() => { api('spec-status').then(setNow, () => {}); }, [config]);
  const patch = (p) => { setRes(null); setD((o) => ({ ...o, ...p })); };
  const dirty = JSON.stringify(d) !== JSON.stringify(config.spec);
  const test = async () => { setRes({ busy: true }); try { setRes(await api('test-spec', { method: 'POST', body: strip(d) })); } catch (x) { setRes({ bad: x.message }); } };
  const run = async () => { try { await save('spec', 'main', d); setD(clone(S.config.spec)); toast('Saved'); } catch (x) { setRes({ bad: x.message }); } };
  const ora = d.type === 'oracle';
  return html`<${Page} title="Spec limits" right=${html`<button type="button" class="btn primary" disabled=${!dirty} onClick=${run}>Save</button>`}><div class="form">
    <p class="note">For limits that are not in Prometheus. The table is read in the background and kept in memory, so charts never wait for it. Limits set on a KPI itself still win.</p>
    <${Seg} label="Where limits come from" options=${[['off', 'Not used'], ['http', 'Web API'], ['oracle', 'Oracle']]} value=${d.type} onChange=${(type) => patch({ type, auth: type === 'http' ? d.auth : 'none' })} />
    ${d.type === 'http' && html`<${Field} label="URL" hint="Returns JSON (a list of objects) or CSV"><${Text} value=${d.url} inputmode="url" placeholder="https://spec-api/limits" onInput=${(url) => patch({ url })} /></${Field}>
      <${Field} label="Path to the rows" hint="Only if the list is inside another object, e.g. data.items"><${Text} value=${d.json_path} onInput=${(json_path) => patch({ json_path })} /></${Field}>
      <div class="field"><span class="fl">Sign in with</span><${Seg} label="Authentication" options=${[['none', 'Nothing'], ['basic', 'Password'], ['bearer', 'Token']]} value=${d.auth} onChange=${(auth) => patch({ auth })} /></div>`}
    ${ora && html`<${Field} label="Connection" hint="host:port/service, or a full TNS descriptor"><${Text} value=${d.dsn} placeholder="db-host:1521/SPECPDB" onInput=${(dsn) => patch({ dsn })} /></${Field}>`}
    ${(ora || (d.type === 'http' && d.auth === 'basic')) && html`<${Field} label="User" hint=${ora ? 'Use an account that can only read' : ''}><${Text} value=${d.username} onInput=${(username) => patch({ username })} /></${Field}>`}
    ${(ora || (d.type === 'http' && d.auth !== 'none')) && html`<${Field} label=${d.auth === 'bearer' ? 'Token' : 'Password'} hint="Or env:SPEC_PASSWORD to read it from the server environment"><input type="password" autocomplete="new-password" value=${d.secret} onFocus=${(x) => x.target.select()} onInput=${(x) => patch({ secret: x.target.value })} /></${Field}>`}
    ${ora && html`<${Field} label="SQL"><textarea rows="5" class="mono" value=${d.sql} placeholder="SELECT fab, kpi, usl, ucl, lcl, lsl FROM spec_limits WHERE active = 1" onInput=${(x) => patch({ sql: x.target.value })}></textarea></${Field}>`}
    ${d.type !== 'off' && html`<h2 class="sect">Columns</h2><p class="note">Which column holds what. Upper or lower case does not matter. Leave out what the table does not have.</p>
      <div class="two">${COLS.map(([k, n]) => html`<${Field} label=${n}><${Text} value=${d[k]} onInput=${(v) => patch({ [k]: v })} /></${Field}>`)}</div>
      <${Field} label="Limits differ by" hint="Columns that match a metric label, e.g. TOOL. Leave empty if a KPI has one set of limits per fab."><${Text} value=${lab} onInput=${(v) => { setLab(v); patch({ match_labels: v.split(',').map((x) => x.trim()).filter(Boolean) }); }} /></${Field}>
      <${Field} label="Read again every, minutes"><input type="number" min="1" max="1440" value=${d.refresh_minutes} onInput=${(x) => patch({ refresh_minutes: +x.target.value || 15 })} /></${Field}>
      <button type="button" class="btn wide" disabled=${res?.busy} onClick=${test}>${res?.busy ? 'Reading…' : 'Test'}</button>`}
    ${res?.bad && html`<p class="fe">${res.bad}</p>`}
    ${res?.columns && html`<p class="okmsg"><${Icon} n="check" s=${16} /> ${res.rows.toLocaleString('en-US')} rows. ${res.matched} of ${res.catalog} catalog KPIs have limits.</p>
      ${res.missing.length > 0 && html`<p class="note">Without: ${res.missing.join(', ')}</p>`}
      ${res.sample[0] && html`<pre>${Object.entries(res.sample[0]).map(([k, v]) => `${k} = ${v ?? ''}`).join('\n')}</pre>`}`}
    ${!dirty && d.type !== 'off' && now && (now.error ? html`<p class="fe">Last read failed: ${now.error}${now.loaded ? '. The previous limits are still used.' : ''}</p>` : now.loaded > 0 && html`<p class="note">In use: ${now.rows.toLocaleString('en-US')} rows</p>`)}
  </div></${Page}>`;
}

// ---- AI ----
function Ai() {
  const { config, boot } = useStore();
  const [d, setD] = useState(() => clone(config.ai));
  const [list, setList] = useState(null);
  const [res, setRes] = useState(null);
  const [fab, setFab] = useState(S.fab || boot.fabs[0]?.id || '');
  const patch = (p) => { setRes(null); setD((o) => ({ ...o, ...p })); };
  const dirty = JSON.stringify(d) !== JSON.stringify(config.ai);
  const find = async () => { setList({ busy: true }); try { const r = await api('ai-models', { method: 'POST', body: strip(d) }); setList(r); if (!d.model && r.models[0]) patch({ model: r.models[0] }); } catch (x) { setList({ bad: x.message }); } };
  const test = async () => { setRes({ busy: true }); try { setRes(await api('test-ai', { method: 'POST', body: { settings: strip(d), fab } })); } catch (x) { setRes({ bad: x.message }); } };
  const run = async () => { try { await save('ai', 'main', d); setD(clone(S.config.ai)); toast('Saved'); } catch (x) { setRes({ bad: x.message }); } };
  return html`<${Page} title="AI summary" right=${html`<button type="button" class="btn primary" disabled=${!dirty} onClick=${run}>Save</button>`}><div class="form">
    <p class="note">Fills the “AI summary” block on boards. Fabline measures alarms and trends itself; the model only ranks and explains them. Everyone shares one summary per fab.</p>
    <${Toggle} label="Use AI" value=${d.enabled} onChange=${(enabled) => patch({ enabled })} />
    <${Field} label="Address" hint="LiteLLM or any OpenAI-compatible endpoint"><${Text} value=${d.url} inputmode="url" placeholder="http://litellm:4000" onInput=${(url) => { patch({ url }); setList(null); }} /></${Field}>
    <${Field} label="Token" hint="Or env:LLM_TOKEN to read it from the server environment"><input type="password" autocomplete="new-password" value=${d.secret} onFocus=${(x) => x.target.select()} onInput=${(x) => patch({ secret: x.target.value })} /></${Field}>
    <div class="field"><span class="fl">Model <button type="button" class="link" disabled=${!d.url || list?.busy} onClick=${find}>${list?.busy ? 'Loading…' : 'Load list'}</button></span>
      ${list?.models?.length ? html`<${Select} value=${d.model} options=${[...(list.models.includes(d.model) ? [] : [[d.model, d.model || 'Choose…']]), ...list.models.map((m) => [m, m])]} onChange=${(model) => patch({ model })} />`
        : html`<${Text} value=${d.model} aria-label="Model" onInput=${(model) => patch({ model })} />`}
      ${list?.bad && html`<span class="fe">${list.bad}</span>`}</div>
    <div class="field"><span class="fl">Language</span><${Seg} label="Language" options=${[['English', 'English'], ['Traditional Chinese', '繁體中文']]} value=${d.language} onChange=${(language) => patch({ language })} /></div>
    <${Field} label="What the model should know" hint="Which KPIs are critical, how tools are named, what to check first"><textarea rows="5" maxlength="8000" value=${d.instructions} placeholder="Tools starting with ETX are etch. Overlay OOS always comes first because it cannot be reworked." onInput=${(x) => patch({ instructions: x.target.value })}></textarea></${Field}>
    <${Field} label="Write again at most every, minutes" hint="Only when alarms changed. Unchanged alarms are rewritten once an hour."><input type="number" min="1" max="1440" value=${d.refresh_minutes} onInput=${(x) => patch({ refresh_minutes: +x.target.value || 10 })} /></${Field}>
    <details><summary>More options</summary>
      <${Toggle} label="Check TLS certificate" value=${d.verify_tls} onChange=${(verify_tls) => patch({ verify_tls })} />
      <${Field} label="Time out after, seconds"><input type="number" min="5" max="600" value=${d.timeout_seconds} onInput=${(x) => patch({ timeout_seconds: +x.target.value || 90 })} /></${Field}>
      <div class="field"><span class="fl">Extra headers</span><${Pairs} value=${d.headers} k="X-Project" v="value" onChange=${(headers) => patch({ headers })} /></div></details>
    ${boot.fabs.length > 0 && html`<h2 class="sect">Try it</h2><${Field} label="Fab"><${Select} value=${fab} options=${boot.fabs.map((f) => [f.id, f.id])} onChange=${setFab} /></${Field}>
      <button type="button" class="btn wide" disabled=${res?.busy || !d.url || !d.model} onClick=${test}>${res?.busy ? 'Waiting for the model…' : 'Write a summary now'}</button>`}
    ${res?.bad && html`<p class="fe">${res.bad}</p>`}
    ${res?.sent && html`<p class="okmsg"><${Icon} n="check" s=${16} /> Answered in ${res.seconds} s</p>
      <div class="aitext"><p class="aihead">${res.headline}</p><p>${res.summary}</p></div>
      <ul class="plain">${res.items.map((i) => html`<li><${Sev} t=${i.type} /> <b>${i.title}</b>: ${i.why} ${i.check}</li>`)}</ul>
      <details><summary>What was sent to the model</summary><pre>${JSON.stringify(res.sent, null, 1)}</pre></details>`}
  </div></${Page}>`;
}

// ---- Transfer ----
const PARTS = [['boards', 'Boards'], ['kpis', 'KPI catalog'], ['settings', 'Alarm and trend rules'], ['spec', 'Spec limits'], ['ai', 'AI summary'], ['fabs', 'Fabs'], ['sources', 'Data sources']];
function Transfer() {
  const [doc, setDoc] = useState(null);
  const [parts, setParts] = useState(PARTS.map((p) => p[0]));
  const file = async (x) => {
    const f = x.target.files[0];
    if (!f) return;
    try { const d = JSON.parse(await f.text()); if (d.fabline !== 1) throw 0; setDoc(d); } catch { toast('This is not a Fabline export file', true); }
  };
  const run = async () => {
    try { const r = await api('import', { method: 'POST', body: { doc, parts } }); await Promise.all([loadConfig(), reloadBoot()]); invalidate(); toast(`${r.count} items imported`); setDoc(null); }
    catch (x) { toast(x.message, true); }
  };
  return html`<${Page} title="Export and import"><div class="form">
    <h2 class="sect">Export</h2><p>One JSON file with all boards, KPIs and rules. Passwords, tokens and extra headers are left out.</p>
    <a class="btn wide" href="/api/export" download="fabline-config.json"><${Icon} n="download" s=${18} /> Download configuration</a>
    <h2 class="sect">Import</h2><p>Items with the same id are replaced, everything else stays.</p>
    ${!doc ? html`<label class="btn wide"><${Icon} n="upload" s=${18} /> Choose a file<input type="file" class="sr" accept=".json,application/json" onChange=${file} /></label>`
      : html`${PARTS.map(([k, n]) => html`<${Toggle} label=${`${n}${Array.isArray(doc[k]) ? ` (${doc[k].length})` : ''}`} value=${parts.includes(k)} onChange=${(v) => setParts(v ? [...parts, k] : parts.filter((p) => p !== k))} />`)}
        <button type="button" class="btn primary wide" disabled=${!parts.length} onClick=${run}>Import</button><button type="button" class="btn wide" onClick=${() => setDoc(null)}>Cancel</button>`}</div></${Page}>`;
}

export function Login({ title, text, onDone }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const go2 = async (x) => {
    x.preventDefault();
    try { const r = await api('login', { method: 'POST', body: { password: pw } }); await onDone(r.role); } catch (y) { setErr(y.message); }
  };
  return html`<form class="login" onSubmit=${go2}><h1>${title}</h1><p>${text}</p>
    <${Field} label="Password" error=${err}><input type="password" autocomplete="current-password" autofocus value=${pw} onInput=${(x) => { setPw(x.target.value); setErr(''); }} /></${Field}>
    <button class="btn primary wide">Sign in</button></form>`;
}

export function Setup({ page }) {
  const { boot, config } = useStore();
  const editor = boot.role === 'editor';
  const [err, setErr] = useState('');
  useEffect(() => { if (editor) loadConfig().catch((x) => setErr(x.message)); }, [editor]);
  if (!editor) return html`<header class="top"><div class="bar"><h1>Setup</h1></div></header><main class="page"><${Login} title="Editors only" text="Viewing needs no sign-in here. Changing boards and data sources does."
    onDone=${async (role) => { if (role !== 'editor') throw new Error('That is the viewer password. Setup needs the editor password.'); await reloadBoot(); }} /></main>`;
  if (!config) return html`<header class="top"><div class="bar"><h1>Setup</h1></div></header><main class="page">${err && html`<p class="fe pad">${err}</p>`}</main>`;
  if (page === 'boards') return html`<${Boards} />`;
  if (page in FORMS) return html`<${List} key=${page} kind=${page} />`;
  if (page === 'rules') return html`<${Rules} />`;
  if (page === 'specs') return html`<${Specs} />`;
  if (page === 'ai') return html`<${Ai} />`;
  if (page === 'transfer') return html`<${Transfer} />`;
  const items = [
    ['boards', 'layout-dashboard', 'Boards', `${config.boards.length} boards. What people see under each fab`],
    ['kpis', 'chart-line', 'KPI catalog', `${config.kpis.length} KPIs. Names, units, groups, special queries`],
    ['rules', 'sliders-horizontal', 'Alarm and trend rules', 'How ALERTS and metrics are read'],
    ['specs', 'table', 'Spec limits', { off: 'From Prometheus or typed in', http: 'From a web API', oracle: 'From Oracle' }[config.spec.type]],
    ['ai', 'scan-text', 'AI summary', config.ai.enabled ? config.ai.model : 'Off'],
    ['fabs', 'factory', 'Fabs', config.fabs.map((f) => f.id).join(', ') || 'None yet'],
    ['sources', 'database', 'Data sources', `${config.sources.length} Prometheus servers`],
    ['transfer', 'download', 'Export and import', 'Move the configuration to another server'],
  ];
  const out = async () => { await api('logout', { method: 'POST' }); set({ config: null }); const me = await api('me'); set({ me }); if (me.role) await reloadBoot(); else set({ boot: null }); };
  return html`<header class="top"><div class="bar"><h1>Setup</h1></div></header><main class="page">
    <ul class="rows">${items.map(([k, i, t, s]) => html`<li><a class="row" href=${`#/setup/${k}`}><span class="tico"><${Icon} n=${i} /></span><span class="grow"><b>${t}</b><small>${s}</small></span><${Icon} n="chevron-right" s=${16} /></a></li>`)}
    <li><button type="button" class="row" onClick=${out}><span class="tico"><${Icon} n="log-out" /></span><span class="grow"><b>Sign out</b><small>Signed in as editor</small></span></button></li></ul></main>`;
}
