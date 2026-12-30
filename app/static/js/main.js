import { html, render, useEffect, useState } from '../vendor/preact-htm.js';
import { S, api, href, parse, reloadBoot, set, startRefresh, useStore } from './core.js';
import { Empty, Nav, Problem, Toast } from './ui.js';
import { Alarms, Board, Fabs, KpiDetail, Kpis } from './screens.js';
import { Editor } from './editor.js';
import { Login, Setup } from './setup.js';

S.depth = 0;

async function boot() {
  set({ failed: null });
  try {
    const me = await api('me');
    set({ me });
    document.title = me.title;
    if (me.role) { await reloadBoot(); startRefresh(); }
  } catch (e) { set({ failed: e.message }); }
}

function App() {
  const { boot: b, me, failed } = useStore();
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => { S.depth++; force((n) => n + 1); };
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  if (failed) return html`<main class="page"><${Problem} msg=${failed} /><p class="pad"><button class="btn primary" onClick=${boot}>Try again</button></p></main>`;
  if (me && !me.role) return html`<main class="page"><${Login} title=${me.title} text="Sign in to see the fabs." onDone=${boot} /></main>`;
  if (!b) return null;
  const { parts: [a, fab, kind, id, sub] } = parse();
  let screen, nav = true;
  if (a === 'setup') screen = html`<${Setup} page=${fab} />`;
  else if (a === 'f') {
    const known = b.fabs.some((f) => f.id === fab);
    if (!known && !(fab === '*' && kind === 'alarms')) screen = html`<main class="page"><${Empty} title=${b.fabs.length ? 'This fab does not exist' : 'No fabs yet'} action=${html`<a class="btn primary" href=${b.fabs.length ? href.fabs() : '#/setup'}>${b.fabs.length ? 'See all fabs' : 'Open Setup'}</a>`} /></main>`;
    else {
      if (known && S.fab !== fab) { S.fab = fab; localStorage.setItem('fab', fab); }
      if (kind === 'alarms') screen = html`<${Alarms} key=${fab} fab=${fab} />`;
      else if (kind === 'kpis') screen = html`<${Kpis} key=${fab} fab=${fab} />`;
      else if (kind === 'k') screen = html`<${KpiDetail} fab=${fab} id=${id} />`;
      else if (kind === 'b' && sub === 'edit' && b.role === 'editor') { screen = html`<${Editor} key=${id} fab=${fab} id=${id} />`; nav = false; }
      else screen = html`<${Board} fab=${fab} id=${kind === 'b' ? id : null} />`;
    }
  } else screen = html`<${Fabs} />`;
  return html`<div class="shell ${nav ? '' : 'nonav'}">${nav && html`<${Nav} />`}<div class="view">${screen}</div></div><${Toast} />`;
}
render(html`<${App} />`, document.getElementById('app'));
boot();
