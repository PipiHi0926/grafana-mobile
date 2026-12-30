// Board widgets. Each one renders the same on a board, in the editor and in the live preview.
import { html, useEffect, useMemo, useState } from '../vendor/preact-htm.js';
import { S, ago, api, countBy, filterAlarms, fmt, go, href, hm, qs, runAction, stamp, useQuery, useStore, useVisible } from './core.js';
import { Icon, Problem, Sev } from './ui.js';
import { Chart, H, Spark, state } from './chart.js';

const e = encodeURIComponent;
export const alarmsPath = (fab) => `fabs/${e(fab)}/alarms`;

export const TYPES = {
  ai_summary: ['scan-text', 'AI summary', 'What needs attention in this fab, in words'],
  trend: ['chart-line', 'Trend chart', 'One KPI with its limits, or your own queries'],
  stat: ['hash', 'Single value', 'Latest value with a small trend'],
  kpi_list: ['list', 'KPI list', 'Many KPIs as compact rows with sparklines'],
  alarm_count: ['triangle-alert', 'Alarm count', 'How many OOS or OOC right now'],
  alarm_list: ['bell', 'Alarm list', 'Newest alarms, tap to open the trend'],
  ranking: ['list-ordered', 'Ranking', 'Top values of a query as bars'],
  buttons: ['square-mouse-pointer', 'Buttons', 'Jump to a board, KPI, alarm filter or link'],
  heading: ['heading', 'Section heading', 'Separates parts of a long board'],
  text: ['type', 'Note', 'A short text for whoever reads the board'],
};

export function AlarmRow({ a, showFab, onOpen }) {
  return html`<li><a class="row alarm" href=${href.kpi(a.fab, a.kpi, a.entity)} onClick=${onOpen}>
    <${Sev} t=${a.type} s=${13} />
    <span class="grow"><b>${a.title}</b><small>${[showFab && a.fab, Object.values(a.entity).join(' / '), !showFab && a.group].filter(Boolean).join(' · ')}</small></span>
    <span class="meta">${a.type !== 'OTHER' && a.type}<small>${a.since ? ago(a.since) : ''}</small></span></a></li>`;
}

export function KpiRow({ fab, row, alarms }) {
  const [ref, vis] = useVisible();
  const { data, error } = useQuery(`fabs/${e(fab)}/spark?key=${e(row.id)}`, vis);
  const mine = alarms.filter((a) => a.kpi === row.id);
  const worst = mine[0];
  // Show the series that is in alarm, otherwise the first one.
  const pick = useMemo(() => {
    if (!data?.series.length) return null;
    const hit = (s) => worst && Object.entries(worst.entity).every(([k, v]) => s.labels[k] === v);
    const s = data.series.find(hit) || data.series[0];
    const same = JSON.stringify(s.labels);
    return { s, v: data.latest.find((l) => JSON.stringify(l.labels) === same)?.v ?? s.points.at(-1)?.[1] };
  }, [data, worst?.id]);
  return html`<li ref=${ref}><a class="row kpi" href=${href.kpi(fab, row.id, worst?.entity)}>
    <span class="grow"><b>${row.title}</b><small>${worst && html`<${Sev} t=${worst.type} s=${9} /> `}${mine.length > 1 ? `${mine.length} alarms` : worst ? `${worst.type} ${Object.values(worst.entity).join(' / ')}` : pick?.s.name || row.group || ''}</small></span>
    ${error ? html`<small class="muted">no data</small>` : pick ? html`<${Spark} points=${pick.s.points} step=${data.step} type=${worst?.type} />` : html`<span class="spark"></span>`}
    <span class="val">${data ? fmt(pick?.v, row.decimals) : ''}<small>${row.unit}</small></span></a></li>`;
}

const Head = ({ w, title, right, sub }) => html`<div class="whead"><div class="grow"><h3>${title}</h3>${sub && html`<small>${sub}</small>`}</div>${right}</div>`;

function useData(w, ctx) {
  // The editor passes ready-made data; a board asks the server by widget id.
  const q = useQuery(ctx.preview ? null : `boards/${e(ctx.board)}/widgets/${e(w.id)}` + qs({ fab: ctx.fab, range: ctx.range }), !ctx.preview && ctx.visible);
  return ctx.preview || q;
}

function Trend({ w, ctx }) {
  const { data, prev, error, busy } = useData(w, ctx);
  const [scrub, setScrub] = useState(null);
  const d = data || prev;
  const half = w.width === 'half';
  const h = H[w.height];
  const meta = w.kpi ? S.boot.kpis[w.kpi] : null;
  const title = w.title || meta?.title || w.kpi || 'Trend';
  const unit = w.unit || (w.kpi ? d?.unit ?? meta?.unit : '') || '';
  const dec = w.decimals ?? d?.decimals;
  if (error && !data) return html`<${Head} title=${title} /><div style=${{ minHeight: h }}><${Problem} msg=${error} /></div>`;
  const ss = d?.series || [];
  const hasLim = !!w.kpi || !!(w.ucl || w.lcl || w.usl || w.lsl);
  const focus = hasLim || ss.length === 1 ? 0 : null;
  const f = focus == null ? null : ss[0];
  const v = scrub && focus != null ? scrub.values[0] : f?.latest;
  const st = f ? (scrub ? state(v, f.limits) : f.state) : '';
  const sub = scrub ? stamp(scrub.t) : f && ss.length > 1 ? `${f.name}${half ? '' : `, worst of ${d.total}`}` : f?.name !== title ? f?.name : '';
  return html`<${Head} title=${title} sub=${sub || ' '} right=${f && html`<div class="now ${st}"><span><${Sev} t=${st} s=${11} />${fmt(v, dec)}</span><small>${unit}</small></div>`} />
    <div class=${busy && !data ? 'stale' : ''} style=${{ minHeight: h }}>
      ${d && (ss.length ? html`<${Chart} data=${d} focus=${focus} height=${h} decimals=${dec} narrow=${half} onScrub=${setScrub} label=${title} />` : html`<div class="nodata" style=${{ height: h }}>No data in this period</div>`)}</div>
    ${focus == null && ss.length > 0 && html`<ul class="legend">${ss.map((s, i) => html`<li><i class=${'c' + (i % 8)}></i><span>${s.name}</span><b>${fmt(scrub ? scrub.values[i] : s.latest, dec)}</b></li>`)}</ul>`}
    ${ctx.preview && d?.notes?.map((n) => html`<p class="note">${n}</p>`)}`;
}

function Stat({ w, ctx }) {
  const { data, prev, error } = useData(w, ctx);
  const d = data || prev;
  const s = d?.series[0];
  const meta = w.kpi ? S.boot.kpis[w.kpi] : null;
  const title = w.title || meta?.title || w.kpi || 'Value';
  if (error && !data) return html`<${Head} title=${title} /><${Problem} msg=${error} />`;
  const dec = w.decimals ?? d?.decimals;
  return html`<${Head} title=${title} sub=${s && d.total > 1 ? s.name : ' '} />
    <div class="stat"><div class="big ${s?.state || ''}"><${Sev} t=${s?.state} s=${14} />${d ? fmt(s?.latest, dec) : ' '}<small>${w.unit || d?.unit || ''}</small></div>
    ${s && html`<${Spark} points=${s.points} step=${d.step} type=${s.state} w=${w.width === 'half' ? 50 : 140} h=${32} />`}</div>`;
}

function Ranking({ w, ctx }) {
  const { data, prev, error } = useData(w, ctx);
  const d = data || prev;
  const max = Math.max(...(d?.rows || []).map((r) => Math.abs(r.v)), 1e-9);
  return html`<${Head} title=${w.title || 'Ranking'} right=${w.unit && html`<small class="muted">${w.unit}</small>`} />
    ${error && !data ? html`<${Problem} msg=${error} />` : d && !d.rows.length ? html`<p class="none">Nothing to rank right now</p>` : html`
    <ol class="rank">${d?.rows.map((r) => html`<li><span class="rn">${r.name}</span><span class="rb"><i style=${{ width: `${(Math.abs(r.v) / max) * 100}%` }}></i></span><b>${fmt(r.v, w.decimals)}</b></li>`)}</ol>`}`;
}

function AlarmCount({ w, ctx }) {
  const { data, error } = useQuery(alarmsPath(ctx.fab));
  const list = data && filterAlarms(data.alarms, w);
  const c = list && countBy(list);
  const t = w.severity === 'all' ? (c?.OOS ? 'OOS' : c?.OOC ? 'OOC' : '') : list?.length ? w.severity : '';
  return html`<${Head} title=${w.title || 'Alarms'} />
    ${error && !data ? html`<${Problem} msg=${error} />` : html`<div class="stat"><div class="big"><${Sev} t=${t} s=${16} />${list ? list.length : ' '}</div>
    ${w.severity === 'all' && c && html`<small class="muted">${c.OOS} OOS, ${c.OOC} OOC</small>`}</div>`}`;
}

function AlarmList({ w, ctx }) {
  const { data, error } = useQuery(alarmsPath(ctx.fab));
  const list = data && filterAlarms(data.alarms, w).sort((a, b) => (b.since || 0) - (a.since || 0));
  const all = href.alarms(ctx.fab, { s: w.severity === 'all' ? '' : w.severity, g: w.group, q: w.match });
  return html`<${Head} title=${w.title || 'Alarms'} right=${list?.length > w.limit && html`<a class="link" href=${all}>All ${list.length}</a>`} />
    ${error && !data && html`<${Problem} msg=${error} />`}
    ${list && !list.length && html`<p class="none"><${Icon} n="check" s=${16} /> No alarms</p>`}
    <ul class="rows in">${list?.slice(0, w.limit).map((a) => html`<${AlarmRow} key=${a.id} a=${a} onOpen=${() => { S.queue = list; }} />`)}</ul>`;
}

function KpiList({ w, ctx }) {
  const { data, error } = useQuery(alarmsPath(ctx.fab));
  const { boot } = useStore();
  const alarms = data?.alarms || [];
  const meta = (id) => ({ id, title: id, unit: '', group: '', ...boot.kpis[id] });
  let rows;
  if (w.list_mode === 'picked') rows = w.kpis.map(meta);
  else if (w.list_mode === 'group') rows = Object.keys(boot.kpis).filter((k) => boot.kpis[k].group === w.group).map(meta);
  else rows = data && [...new Set(filterAlarms(alarms, { ...w, kpis: [] }).map((a) => a.kpi))].map(meta);
  const n = rows?.length || 0;
  if (w.list_mode !== 'picked') rows = rows?.slice(0, w.limit);
  return html`<${Head} title=${w.title || 'KPIs'} right=${n > (rows?.length || 0) && html`<a class="link" href=${href.kpis(ctx.fab, { g: w.group })}>All ${n}</a>`} />
    ${error && w.list_mode === 'alarming' && html`<${Problem} msg=${error} />`}
    ${rows && !rows.length && html`<p class="none">${w.list_mode === 'alarming' ? html`<${Icon} n="check" s=${16} /> No KPI is in alarm` : 'No KPIs chosen yet'}</p>`}
    <ul class="rows in">${rows?.map((r) => html`<${KpiRow} key=${r.id} fab=${ctx.fab} row=${r} alarms=${alarms} />`)}</ul>`;
}

function Buttons({ w, ctx }) {
  return html`${w.title && html`<${Head} title=${w.title} />`}
    <div class="btns n${w.columns}">${w.buttons.map((b) => {
      const to = runAction(b.action, ctx.fab, null), out = b.action.type === 'url';
      return html`<a class="tile" href=${to || undefined} target=${out ? '_blank' : null} rel=${out ? 'noopener' : null}>
        <span><b>${b.label}</b>${b.note && html`<small>${b.note}</small>`}</span><${Icon} n=${out ? 'external-link' : 'chevron-right'} s=${16} /></a>`;
    })}</div>`;
}

function AiSummary({ w, ctx }) {
  const path = ctx.board && `boards/${e(ctx.board)}/ai/${e(w.id)}` + qs({ fab: ctx.fab });
  const { data, prev, error } = useQuery(path, !!path && ctx.visible);
  const [late, setLate] = useState(null);
  const d = (late?.path === path && late.base === data && late.d) || data || (prev?.items ? prev : null);
  // A slow model finishes after the first answer; ask again until the text is there.
  useEffect(() => {
    if (!path || d?.state !== 'pending') return undefined;
    const t = setTimeout(() => api(path).then((x) => setLate({ path, base: data, d: x }), () => {}), 3000);
    return () => clearTimeout(t);
  }, [path, d]);
  const title = w.title || 'Needs attention';
  if (!path) return html`<${Head} title=${title} /><p class="none">The summary appears here after you save the board.</p>`;
  if (error && !d) return html`<${Head} title=${title} /><${Problem} msg=${error} />`;
  if (!d) return html`<${Head} title=${title} /><div style=${{ minHeight: 120 }}></div>`;
  if (d.state === 'quiet') return html`<${Head} title=${title} /><p class="none"><${Icon} n="check" s=${16} /> No alarms${w.group ? ` in ${w.group}` : ''}</p>`;
  const ready = d.state === 'ready';
  const note = {
    ready: `Written by AI at ${hm(d.at)}. Values are live.${d.changed ? ` ${d.changed} alarm${d.changed > 1 ? 's' : ''} changed since.` : ''}`,
    pending: 'AI is reading the alarms. Until then, ranked by severity.',
    error: 'AI did not answer. Ranked by severity instead.',
    rules: 'Ranked by severity. AI is not set up.',
  }[d.state];
  return html`<${Head} title=${title} />
    ${ready && html`<div class="aitext">${d.headline && html`<p class="aihead">${d.headline}</p>`}${d.summary && html`<p>${d.summary}</p>`}</div>`}
    <ul class="rows in">${d.items.map((i) => html`<li key=${i.kpi}><a class="row airow ${i.cleared ? 'cleared' : ''}" href=${href.kpi(ctx.fab, i.kpi, i.tools > 1 ? {} : i.entity)}>
      <${Sev} t=${i.cleared ? '' : i.type} s=${13} />
      <span class="grow"><b>${i.title}</b><small>${i.cleared ? 'Cleared since' : [Object.values(i.entity).join(' / '), i.tools > 1 && `${i.tools} tools`].filter(Boolean).join(', ')}</small></span>
      <span class="val">${fmt(i.latest, i.decimals)}<small>${i.unit}</small></span>
      <span class="aiwhy">${i.why}${i.check && html`<span class="ck">${i.check}</span>`}</span></a></li>`)}</ul>
    <p class="note ainote">${note}</p>`;
}

const BODY = {
  ai_summary: AiSummary,
  trend: Trend, stat: Stat, ranking: Ranking, alarm_count: AlarmCount, alarm_list: AlarmList, kpi_list: KpiList, buttons: Buttons,
  heading: ({ w }) => html`<h2 class="sect">${w.title}</h2>`,
  text: ({ w }) => html`${w.title && html`<${Head} title=${w.title} />`}<p class="txt">${w.text}</p>`,
};

export function Widget({ w, ctx, still }) {
  const [ref, visible] = useVisible();
  const Body = BODY[w.type];
  const auto = {
    trend: w.kpi && href.kpi(ctx.fab, w.kpi), stat: w.kpi && href.kpi(ctx.fab, w.kpi),
    alarm_count: href.alarms(ctx.fab, { s: w.severity === 'all' ? '' : w.severity, g: w.group, q: w.match }),
  }[w.type];
  const to = still ? null : runAction(w.action, ctx.fab, auto || null);
  const open = to && ((ev) => {
    if (ev.target.closest('a,button')) return;
    if (/^https?:/.test(to)) window.open(to, '_blank', 'noopener'); else go(to);
  });
  return html`<section ref=${ref} class="w t-${w.type} ${w.width} ${to ? 'tap' : ''}" onClick=${open}>
    <${Body} w=${w} ctx=${{ ...ctx, visible }} />
    ${to && html`<a class="sr" href=${to} target=${/^https?:/.test(to) ? '_blank' : null} rel="noopener">Open ${w.title || w.kpi}</a>`}</section>`;
}
