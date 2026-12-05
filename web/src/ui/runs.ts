// Under a session's header: the session it was started from ("Run by the overseer:" with a link
// back), what it runs ("Runs 2 tasks and 5 sessions", each a link; a dozen sessions until All is
// pressed; folded on a phone until opened, remembered either way), and the artifacts it mentioned
// with a link to Artifacts showing only its own.
import type { BoardTask, SessionInfo } from '../../../src/shared/protocol/index.ts';
import { $, h, setHref } from '../lib/dom.ts';
import { load, save } from '../lib/storage.ts';
import { isOverseerSession, runBy, runsText } from '../logic/runs.ts';
import { sessionName } from '../logic/sessions.ts';
import { COLUMNS, workAddress } from '../logic/work.ts';
import { app, current, deviceOf, narrow, status } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { onWork, work } from '../app/work.ts';
import { artifactName, artifactsView } from '../views/artifacts.ts';

/** The sessions it runs are many: a dozen are shown until all are asked for. */
const RUNS_SHOWN = 12;
let runsOpen = load('runs-open') === null ? !narrow.matches : load('runs-open') === '1';
let runsAll = false;
let runsKey = '';
let artifactsKey = '';

/** A plain click goes there in this page; with a key held (or the middle button) the browser opens a tab as usual. */
function leads(a: HTMLAnchorElement, href: string, go: () => void): HTMLAnchorElement {
  setHref(a, href);
  a.addEventListener('click', event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go();
  });
  return a;
}

function sessionChip(x: SessionInfo): HTMLAnchorElement {
  const [cls, label] = status(x);
  return leads(h('a', { className: 'run-chip', title: `${sessionName(x)} on ${deviceOf(x)?.name ?? 'an unknown device'} · ${label}` },
    h('span', { className: `pill ${cls}`, textContent: label }), h('span', { className: 'name', textContent: sessionName(x) })),
  `/sessions/${encodeURIComponent(x.id)}`, () => nav.openSession(x.id));
}

function taskChip(t: BoardTask): HTMLAnchorElement {
  const state = t.archivedAt ? 'archived' : COLUMNS.find(([s]) => s === t.status)?.[1] ?? t.status;
  const href = workAddress({ companyId: t.companyId, ...(t.projectId ? { projectId: t.projectId } : {}) }, t.id);
  return leads(h('a', { className: `run-chip task${t.status === 'done' ? ' done' : ''}`, title: `Task #${t.id}: ${t.title} · ${state}` },
    h('span', { className: 'task-id', textContent: `#${t.id}` }), h('span', { className: 'name', textContent: t.title }), h('span', { className: 'task-status', textContent: state })),
  href, () => nav.go(href));
}

function renderRuns(s: SessionInfo): void {
  const origins = app.state.origins ?? {};
  const origin = origins[s.id];
  const { sessions, tasks } = runBy(s.id, origins, app.state.sessions, work.now.tasks);
  const from = origin ? app.state.sessions.find(x => x.id === origin.from) : undefined;
  const key = JSON.stringify([s.id, origin, from && [sessionName(from), status(from)], runsAll, sessions.map(x => [x.id, sessionName(x), status(x)]),
    tasks.map(t => [t.id, t.title, t.status, t.archivedAt])]);
  if (key === runsKey) return;
  runsKey = key;
  const box = $('s-runs');
  box.hidden = !from && !sessions.length && !tasks.length;
  if (box.hidden) return box.replaceChildren();
  const parts: Node[] = [];
  if (from) {
    parts.push(h('p', { className: 's-from' }, isOverseerSession(from, app.state.overseer) ? 'Run by the overseer: ' : 'Started from ', sessionChip(from),
      origin?.guessed ? h('span', { className: 'guessed', textContent: ' (going by when it started)', title: 'Its tools did not say which session asked for it, so it is the overseer session that was busy when it started.' }) : null));
  }
  if (sessions.length || tasks.length) {
    const details = h('details', { className: 'runs', open: runsOpen }, h('summary', { textContent: `Runs ${runsText(tasks.length, sessions.length)}` }));
    details.addEventListener('toggle', () => { runsOpen = details.open; save('runs-open', runsOpen ? '1' : '0'); });
    if (tasks.length) details.append(h('div', { className: 'runs-row' }, h('span', { className: 'runs-label', textContent: 'Tasks' }), ...tasks.map(taskChip)));
    if (sessions.length) {
      const shown = runsAll ? sessions : sessions.slice(0, RUNS_SHOWN);
      const more = sessions.length > shown.length
        ? h('button', { type: 'button', className: 'subtle runs-more', textContent: `All ${sessions.length}`, on: { click: () => { runsAll = true; renderRuns(s); } } }) : null;
      details.append(h('div', { className: 'runs-row' }, h('span', { className: 'runs-label', textContent: 'Sessions' }), ...shown.map(sessionChip), more));
    }
    parts.push(details);
  }
  box.replaceChildren(...parts);
}

function renderArtifacts(s: SessionInfo): void {
  const found = artifactsView.ofSession(s.id);
  const key = `${s.id}\n${found.map(a => `${a.url} ${artifactName(a)}`).join('\n')}`;
  if (key === artifactsKey) return;
  artifactsKey = key;
  const box = $('s-artifacts');
  box.hidden = !found.length;
  if (!found.length) return box.replaceChildren();
  const href = `/artifacts?${new URLSearchParams({ session: s.id })}`;
  const all = leads(h('a', { textContent: found.length > 3 ? `all ${found.length}` : 'in Artifacts' }), href, () => nav.go(href));
  const each = (a: (typeof found)[number]) => { const link = h('a', { textContent: artifactName(a), title: `${a.url} (opens on claude.ai)` }); setHref(link, a.url); return link; };
  box.replaceChildren('Artifacts: ', ...found.slice(0, 3).flatMap((a, i) => [i ? ', ' : '', each(a)]), ' · ', all);
}

/** Brings them up to date with the session open. */
export function renderSessionExtras(s: SessionInfo | undefined): void {
  if (!s) return;
  renderRuns(s);
  artifactsView.wanted(app.state.artifacts ?? 0, () => { const now = app.state.sessions.find(x => x.id === s.id); if (now) renderArtifacts(now); });
  renderArtifacts(s);
}

/** Another session opened: its runs are shown a dozen at a time again. */
export function resetSessionExtras(): void {
  runsAll = false;
  runsKey = artifactsKey = '';
}

// A task given or done: what the session runs follows.
onWork(() => { const s = current(); if (s && app.view === 'sessions') renderRuns(s); });
