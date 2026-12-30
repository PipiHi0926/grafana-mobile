// Viewing: fabs, boards, alarms, KPI search, KPI detail.
import { html, useEffect, useMemo, useState } from '../vendor/preact-htm.js';
import {
  NAMES, RANGES, S, ago, back, countBy, fmt, go, href, hm, invalidate, parse, qs, set, stamp, toast, useQuery, useStore,
} from './core.js';
import { Empty, Icon, IconBtn, Problem, Seg, Sev, Sheet } from './ui.js';
import { Chart, Columns, H, state } from './chart.js';
import { AlarmRow, KpiRow, Widget, alarmsPath } from './widgets.js';

const e = encodeURIComponent;

export function Counts({ alarms }) {
  const c = countBy(alarms);
  return html`<span class="counts">
    <span class=${c.OOS ? '' : 'zero'}><${Sev} t="OOS" s=${12} /><b>${c.OOS}</b><small>OOS</small></span>
    <span class=${c.OOC ? '' : 'zero'}><${Sev} t="OOC" s=${12} /><b>${c.OOC}</b><small>OOC</small></span></span>`;
}

function Fresh() {
  const { tick } = useStore();
  const at = useMemo(() => hm(Date.now() / 1000), [tick]);
  const [spin, setSpin] = useState(0);
  return html`<button type="button" class="fresh" onClick=${() => { setSpin(spin + 1); invalidate(); }} aria-label="Refresh. Updated ${at}">
    <span>${at}</span><i key=${spin} class=${spin ? 'spin' : ''}><${Icon} n="refresh-cw" s=${17} /></i></button>`;
}

// ---- Fabs ----
function FabRow({ f }) {
  const a = useQuery(alarmsPath(f.id));
  const h = useQuery(`fabs/${e(f.id)}/history`);
  return html`<li><a class="row fab" href=${href.board(f.id)}>
    <span class="grow"><b class="code">${f.id}</b><small>${f.name}</small></span>
    ${a.error && !a.data ? html`<${Problem} msg=${a.error} />` : html`
      ${h.data && html`<${Columns} hist=${h.data} w=${84} h=${30} />`}
      ${a.data ? html`<${Counts} alarms=${a.data.alarms} />` : html`<span class="counts"></span>`}`}
  </a></li>`;
}
export function Fabs() {
  const { boot } = useStore();
  const demo = boot.fabs.some((f) => f.demo);
  return html`<header class="top"><div class="bar"><h1>${boot.title}</h1><${Fresh} /></div></header>
    <main class="page">
      ${boot.fabs.length ? html`<div class="colhead"><span class="grow">Fab</span><span>Last 24 h</span><span class="c">Firing now</span></div>
      <ul class="rows fabs">${boot.fabs.map((f) => html`<${FabRow} key=${f.id} f=${f} />`)}</ul>
      <p class="note pad"><a class="link" href=${href.alarms('*')}>See alarms of all fabs</a></p>
      ${demo && html`<p class="note pad">These fabs show simulated data. Connect your own Prometheus in Setup, Data sources.</p>`}`
    : html`<${Empty} title="No fabs yet" action=${html`<a class="btn primary" href="#/setup">Open Setup</a>`}>Add a data source, then a fab that uses it.</${Empty}>`}
    </main>`;
}

export function FabSwitch({ fab, onClose, all, to }) {
  const { boot } = useStore();
  const Row = ({ f }) => {
    const a = useQuery(alarmsPath(f.id));
    return html`<li><button type="button" class="row" onClick=${() => { onClose(); go(to(f.id)); }}>
      <span class="grow"><b>${f.id}</b><small>${f.name}</small></span>${a.data && html`<${Counts} alarms=${a.data.alarms} />`}
      <span class="tickbox">${f.id === fab && html`<${Icon} n="check" s=${18} />`}</span></button></li>`;
  };
  return html`<${Sheet} title="Switch fab" onClose=${onClose}><ul class="rows">
    ${all && html`<li><button type="button" class="row" onClick=${() => { onClose(); go(to('*')); }}><span class="grow"><b>All fabs</b></span><span class="tickbox">${fab === '*' && html`<${Icon} n="check" s=${18} />`}</span></button></li>`}
    ${boot.fabs.map((f) => html`<${Row} key=${f.id} f=${f} />`)}</ul></${Sheet}>`;
}
export function FabTitle({ fab, all, to, sub }) {
  const { boot } = useStore();
  const [open, setOpen] = useState(false);
  const f = boot.fabs.find((x) => x.id === fab);
  return html`<button type="button" class="fabbtn" onClick=${() => setOpen(true)} aria-label="Switch fab. Now ${f?.id || 'all fabs'}">
    <b>${fab === '*' ? 'All fabs' : fab}</b><${Icon} n="chevron-down" s=${18} /><small>${sub ?? f?.name}</small></button>
    ${open && html`<${FabSwitch} fab=${fab} all=${all} to=${to} onClose=${() => setOpen(false)} />`}`;
}

// ---- Board ----
export const boardsFor = (boot, fab) => boot.boards.filter((b) => !b.fabs.length || b.fabs.includes(fab));

// Two half widgets share a row; a lonely half gets an empty neighbour so the hairlines stay whole.
export function layout(ws) {
  const out = [];
  let col = 0;
  for (const w of ws) {
    if (w.width === 'full') { if (col) out.push(null); col = 0; } else col = 1 - col;
    out.push(w);
  }
  if (col) out.push(null);
  return out;
}

export function Board({ fab, id }) {
  const { boot, range } = useStore();
  const list = boardsFor(boot, fab);
  const b = id ? boot.boards.find((x) => x.id === id) : list[0];
  useEffect(() => { if (b) S.lastBoard = b.id; document.querySelector('.tabs .on')?.scrollIntoView({ inline: 'center', block: 'nearest' }); scrollTo(0, 0); }, [b?.id, fab]);
  const alarms = useQuery(alarmsPath(fab));
  const r = range || b?.default_range || '24h';
  return html`<header class="top"><div class="bar"><${FabTitle} fab=${fab} to=${(f) => href.board(f, boardsFor(boot, f).some((x) => x.id === b?.id) ? b.id : '')} />
      <${Fresh} />${boot.role === 'editor' && b && html`<a class="ibtn" href=${href.edit(fab, b.id)} aria-label="Edit board" title="Edit board"><${Icon} n="pencil" /></a>`}</div>
      <div class="tabs" role="navigation" aria-label="Boards">${list.map((x) => html`<a href=${href.board(fab, x.id)} class=${x.id === b?.id ? 'on' : ''} aria-current=${x.id === b?.id ? 'page' : null}>${x.name}</a>`)}</div></header>
    <main class="page">
      ${alarms.error && !alarms.data && html`<${Problem} msg=${`${fab}: ${alarms.error}`} />`}
      ${!b ? html`<${Empty} title="No boards for this fab" action=${html`<a class="btn primary" href="#/setup/boards">Open boards</a>`}>Create one in Setup.</${Empty}>` : html`
      <div class="ctl"><${Seg} label="Time range" options=${RANGES} value=${r} onChange=${(v) => set({ range: v })} /></div>
      ${b.widgets.length ? html`<div class="grid">${layout(b.widgets).map((w) => (w ? html`<${Widget} key=${b.id + w.id} w=${w} ctx=${{ fab, board: b.id, range: r }} />` : html`<section class="w half"></section>`))}</div>`
        : html`<${Empty} title="This board is empty" action=${boot.role === 'editor' && html`<a class="btn primary" href=${href.edit(fab, b.id)}>Add widgets</a>`} />`}`}
    </main>`;
}

// ---- Alarms ----
function useAlarms(fab) {
  // Hooks need a stable count, so "all fabs" asks each fab from one effect.
  const { boot, tick } = useStore();
  const one = useQuery(fab === '*' ? null : alarmsPath(fab));
  const [all, setAll] = useState(null);
  useEffect(() => {
    if (fab !== '*') return;
    let live = true;
    Promise.allSettled(boot.fabs.map((f) => fetch('/api/' + alarmsPath(f.id)).then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(`${f.id}: ${d.detail}`); return d.alarms; })))
      .then((rs) => live && setAll({ alarms: rs.flatMap((r) => r.value || []), errors: rs.filter((r) => r.reason).map((r) => r.reason.message) }));
    return () => { live = false; };
  }, [fab, tick]);
  return fab === '*' ? { data: all, errors: all?.errors || [] } : { data: one.data, errors: one.error && !one.data ? [one.error] : [] };
}
export function Alarms({ fab }) {
  const { q } = parse();
  const { data, errors } = useAlarms(fab);
  const [by, setBy] = useState(localStorage.getItem('by') || 'kpi');
  const [text, setText] = useState(q.q || '');
  const upd = (o) => go(href.alarms(fab, { s: q.s, g: q.g, q: text, ...o }), true);
  const all = data?.alarms || [];
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const base = all.filter((a) => (!q.g || a.group === q.g) && words.every((w) => `${a.fab} ${a.title} ${a.kpi} ${Object.values(a.labels).join(' ')}`.toLowerCase().includes(w)));
  const c = countBy(base);
  const list = base.filter((a) => !q.s || a.type === q.s);
  const key = { kpi: (a) => a.title, tool: (a) => Object.values(a.entity).join(' / ') || 'No tool', group: (a) => a.group || 'No group' }[by];
  const groups = [];
  if (by === 'time') groups.push(['', [...list].sort((a, b) => (b.since || 0) - (a.since || 0))]);
  else {
    const m = new Map();
    list.forEach((a) => m.set(key(a), [...(m.get(key(a)) || []), a]));
    groups.push(...m);
  }
  const queue = groups.flatMap((g) => g[1]);
  const open = () => { S.queue = queue; };
  const cats = [...new Set(all.map((a) => a.group).filter(Boolean))].sort();
  return html`<header class="top"><div class="bar"><${FabTitle} fab=${fab} all to=${(f) => href.alarms(f, { s: q.s })} sub="Alarms" /><${Fresh} /></div>
      <div class="ctl"><${Seg} label="Severity" value=${q.s || ''} onChange=${(s) => upd({ s })}
        options=${[['', html`All <em>${base.length}</em>`], ['OOS', html`<${Sev} t="OOS" /> OOS <em>${c.OOS}</em>`], ['OOC', html`<${Sev} t="OOC" /> OOC <em>${c.OOC}</em>`]]} /></div></header>
    <main class="page">
      <div class="filters"><div class="searchbox"><${Icon} n="search" s=${18} /><input type="search" placeholder="KPI, tool, any label" value=${text} onInput=${(ev) => setText(ev.target.value)} /></div>
        <label class="mini"><span class="sr">Group by</span><select value=${by} onChange=${(ev) => { setBy(ev.target.value); localStorage.setItem('by', ev.target.value); }}>
          <option value="kpi">By KPI</option><option value="tool">By tool</option><option value="group">By group</option><option value="time">Newest</option></select></label></div>
      ${cats.length > 1 && html`<div class="chips pad">${cats.map((g) => html`<button type="button" class="chip ${q.g === g ? 'on' : ''}" aria-pressed=${q.g === g} onClick=${() => upd({ g: q.g === g ? '' : g })}>${g}</button>`)}</div>`}
      ${errors.map((m) => html`<${Problem} msg=${m} />`)}
      ${data && !list.length && !errors.length && html`<${Empty} title=${all.length ? 'No alarm matches' : 'No alarms firing'}>${all.length ? 'Change the filter to see the others.' : 'Every KPI is within its limits.'}</${Empty}>`}
      ${groups.map(([name, rows]) => html`${name && by !== 'kpi' && html`<h2 class="gh">${name}<em>${rows.length}</em></h2>`}
        <ul class="rows">${rows.map((a) => html`<${AlarmRow} key=${a.id} a=${a} showFab=${fab === '*'} onOpen=${open} />`)}</ul>`)}
    </main>`;
}

// ---- KPI search ----
export function Kpis({ fab }) {
  const { boot } = useStore();
  const { q } = parse();
  const [text, setText] = useState(q.q || '');
  const [deb, setDeb] = useState(text);
  const [n, setN] = useState(60);
  useEffect(() => { const t = setTimeout(() => setDeb(text), 180); return () => clearTimeout(t); }, [text]);
  const { data, prev, error } = useQuery(`fabs/${e(fab)}/kpis` + qs({ q: deb, group: q.g, limit: n }));
  const alarms = useQuery(alarmsPath(fab)).data?.alarms || [];
  const d = data || prev;
  let last = null;
  return html`<header class="top"><div class="bar"><${FabTitle} fab=${fab} to=${(f) => href.kpis(f, { g: q.g })} sub="KPIs" /><${Fresh} /></div>
      <div class="filters"><div class="searchbox"><${Icon} n="search" s=${18} /><input type="search" placeholder="Search KPIs" value=${text} onInput=${(ev) => { setText(ev.target.value); setN(60); }} /></div></div>
      <div class="chips scroll">${boot.groups.map((g) => html`<button type="button" class="chip ${q.g === g ? 'on' : ''}" aria-pressed=${q.g === g} onClick=${() => go(href.kpis(fab, { g: q.g === g ? '' : g }), true)}>${g}</button>`)}</div></header>
    <main class="page">${error && !d && html`<${Problem} msg=${error} />`}
      ${d && !d.rows.length && html`<${Empty} title="No KPI found">Try part of the name, or clear the group.</${Empty}>`}
      <ul class="rows">${d?.rows.flatMap((r) => {
        const g = r.group || 'Not in catalog', head = g !== last && !q.g;
        last = g;
        return [head && html`<li key=${'g' + g} class="gh">${g}</li>`, html`<${KpiRow} key=${r.id} fab=${fab} row=${r} alarms=${alarms} />`];
      })}</ul>
      ${d && d.total > d.rows.length && html`<button type="button" class="btn wide" onClick=${() => setN(Math.min(200, n + 70))} disabled=${n >= 200}>${n >= 200 ? 'Search to narrow down' : `Show more of ${d.total}`}</button>`}
    </main>`;
}

// ---- KPI detail ----
function reason(v, l) {
  if (v == null) return '';
  for (const [k, n, up] of [['usl', 'USL', 1], ['lsl', 'LSL', 0], ['ucl', 'UCL', 1], ['lcl', 'LCL', 0]]) {
    if (l[k] != null && (up ? v > l[k] : v < l[k])) return `${up ? 'above' : 'below'} ${n} ${l[k]}`;
  }
  return '';
}
export function KpiDetail({ fab, id }) {
  const { boot, range, queue } = useStore();
  const { q } = parse();
  const r = range || '24h';
  const { data, prev, error, busy } = useQuery(`fabs/${e(fab)}/kpi` + qs({ key: id, range: r }));
  const alarms = (useQuery(alarmsPath(fab)).data?.alarms || []).filter((a) => a.kpi === id);
  const [name, setName] = useState(null);
  const [scrub, setScrub] = useState(null);
  const [sheet, setSheet] = useState('');
  useEffect(() => { setName(null); setScrub(null); scrollTo(0, 0); }, [id, q.e, fab]);
  const ent = useMemo(() => { try { return JSON.parse(q.e || '{}') || {}; } catch { return {}; } }, [q.e]);
  const d = data || (prev?.kpi === id ? prev : null);
  const ss = d?.series || [];
  const want = ss.findIndex((s) => (name ? s.name === name : Object.keys(ent).length && Object.entries(ent).every(([k, v]) => s.labels[k] === v)));
  const i = Math.max(0, want), f = ss[i];
  const meta = boot.kpis[id] || {};
  const v = scrub ? scrub.values[i] : f?.latest;
  const st = f ? state(v, f.limits) : '';
  const vals = f?.points.map((p) => p[1]).filter((x) => x != null) || [];
  const pos = queue.findIndex((a) => a.fab === fab && a.kpi === id && JSON.stringify(a.entity) === JSON.stringify(ent));
  const jump = (k) => { const a = queue[k]; go(href.kpi(a.fab, a.kpi, a.entity), true); };
  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ title: `${fab} ${meta.title || id}`, url: location.href });
      else { await navigator.clipboard.writeText(location.href); toast('Link copied'); }
    } catch (x) { if (x.name !== 'AbortError') toast('Copy the address from the browser bar', true); }
  };
  return html`<header class="top"><div class="bar"><${IconBtn} n="arrow-left" label="Back" onClick=${() => back(href.kpis(fab))} />
      <div class="grow dt"><h1>${meta.title || id}</h1><small>${fab}${meta.group ? ` · ${meta.group}` : ''}</small></div>
      <${IconBtn} n="share-2" label="Share" onClick=${share} /></div></header>
    <main class="page detail ${pos >= 0 ? 'withq' : ''}">
      ${error && !data && html`<${Problem} msg=${error} />`}
      <div class="hero"><div class="big ${st}">${f ? fmt(v, d.decimals) : d ? '–' : ' '}<small>${d?.unit ?? meta.unit}</small></div>
        <p>${scrub ? html`<span>${stamp(scrub.t)}</span>` : f && html`<span>${f.name}</span>`}
        ${st && html`<span class="why"><${Sev} t=${st} s=${12} label=${`${NAMES[st]}, ${reason(v, f.limits)}`} /></span>`}
        ${f && !st && Object.values(f.limits).some((x) => x != null) && html`<span>Within limits</span>`}</p></div>
      <div class=${busy && !data ? 'stale' : ''} style=${{ minHeight: H.l + 20 }}>${d && (ss.length ? html`<${Chart} data=${d} focus=${i} height=${H.l + 20} decimals=${d.decimals} onScrub=${setScrub} label=${meta.title || id} />`
        : html`<${Empty} title="No data in this period">${d.known ? 'Try a longer range.' : 'This KPI is not in the catalog. An editor can set its metric name in Setup, KPI catalog.'}</${Empty}>`)}</div>
      <div class="ctl"><${Seg} label="Time range" options=${RANGES} value=${r} onChange=${(x) => set({ range: x })} /></div>
      ${d?.notes.map((n) => html`<p class="note pad">${n}</p>`)}
      ${ss.length > 0 && html`<div class="tblhead"><span class="grow">${ss.length > 1 ? 'Series' : 'Now'}</span><span>OOS pts</span><span>OOC pts</span><span class="nv">Latest</span></div>
      <ul class="rows">${ss.map((s, k) => html`<li><button type="button" class="row ser" aria-pressed=${k === i} onClick=${() => setName(s.name)}>
        <span class="grow"><i class="key"></i><b>${s.name}</b></span><span class=${s.oos ? '' : 'zero'}>${s.oos}</span><span class=${s.ooc ? '' : 'zero'}>${s.ooc}</span>
        <span class="nv"><${Sev} t=${s.state} s=${10} /> ${fmt(s.latest, d.decimals)}</span></button></li>`)}</ul>
      <dl class="facts"><div><dt>Min</dt><dd>${fmt(Math.min(...vals), d.decimals)}</dd></div><div><dt>Mean</dt><dd>${fmt(vals.reduce((a, b) => a + b, 0) / vals.length, d.decimals)}</dd></div><div><dt>Max</dt><dd>${fmt(Math.max(...vals), d.decimals)}</dd></div>
        <button type="button" class="link" onClick=${() => setSheet('data')}><${Icon} n="table" s=${16} /> Points</button></dl>`}
      ${alarms.length > 0 && html`<h2 class="gh">Firing alarms<em>${alarms.length}</em></h2><ul class="rows">${alarms.map((a) => html`<li><div class="row alarm">
        <${Sev} t=${a.type} s=${13} /><span class="grow"><b>${Object.values(a.entity).join(' / ') || a.labels.alertname || a.type}</b><small>${NAMES[a.type]}</small></span>
        <span class="meta">${a.since ? ago(a.since) : ''}<small>${a.since ? `since ${stamp(a.since)}` : ''}</small></span></div></li>`)}</ul>`}
      ${boot.fabs.length > 1 && html`<h2 class="gh">Same KPI in other fabs</h2><ul class="rows">${boot.fabs.filter((x) => x.id !== fab).map((x) => html`<${OtherFab} key=${x.id} fab=${x.id} id=${id} meta=${meta} />`)}</ul>`}
      ${boot.role === 'editor' && d && html`<p class="pad"><button type="button" class="link" onClick=${() => setSheet('query')}>Show the PromQL that ran</button></p>`}
    </main>
    ${pos >= 0 && queue.length > 1 && html`<div class="qbar"><button type="button" disabled=${pos === 0} onClick=${() => jump(pos - 1)}><${Icon} n="chevron-left" s=${18} /> Previous</button>
      <span>Alarm ${pos + 1} of ${queue.length}</span><button type="button" disabled=${pos === queue.length - 1} onClick=${() => jump(pos + 1)}>Next <${Icon} n="chevron-right" s=${18} /></button></div>`}
    ${sheet === 'data' && f && html`<${Sheet} tall title="${f.name}, last ${r}" onClose=${() => setSheet('')}><table class="pts"><thead><tr><th>Time</th><th>Value</th><th></th></tr></thead><tbody>
      ${[...f.points].reverse().map(([t, x]) => { const z = state(x, f.limits); return html`<tr><td>${stamp(t)}</td><td>${fmt(x, d.decimals)}</td><td>${z && html`<${Sev} t=${z} label=${true} s=${10} />`}</td></tr>`; })}</tbody></table></${Sheet}>`}
    ${sheet === 'query' && html`<${Sheet} title="PromQL" onClose=${() => setSheet('')}><pre>${d.queries.join('\n\n')}</pre><p class="note">Change it in <a class="link" href=${`#/setup/kpis?q=${e(id)}`}>KPI catalog</a>.</p></${Sheet}>`}`;
}
function OtherFab({ fab, id, meta }) {
  const alarms = useQuery(alarmsPath(fab)).data?.alarms || [];
  return html`<${KpiRow} fab=${fab} row=${{ id, title: fab, unit: meta.unit, decimals: meta.decimals }} alarms=${alarms} />`;
}
