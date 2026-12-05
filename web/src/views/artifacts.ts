// The Artifacts view: the owner's claude.ai artifacts (their list there, read through Claude Code on
// the manager's machine) and any others sessions mentioned, newest first. Each opens on claude.ai
// in a new tab (they are private to the owner's login there); beside it is the session that
// mentioned it first, and any others, which open here. /artifacts?session=<id> shows one session's
// only, as its header links to.
import type { ArtifactLink, ArtifactList } from '../../../src/shared/protocol/index.ts';
import { api } from '../lib/api.ts';
import type { Child } from '../lib/dom.ts';
import { $, h } from '../lib/dom.ts';
import { ago, sessionName } from '../logic/sessions.ts';
import { app, deviceById, onChange, sessionById } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { lazy } from '../ui/dialog.ts';

type About = Omit<ArtifactList, 'artifacts'>;

/** What to call an artifact: its title on claude.ai, what a message called it, the line it was on, or the end of its link. */
export const artifactName = (a: ArtifactLink): string => a.title || a.label || a.context || a.url.split('/').pop() || a.url;

let list: ArtifactLink[] | null = null;
let about: About = { canList: false };
let error = '';
let visible = false;
/** A session's id: only the ones it mentioned. */
let only: string | null = null;
/** How many the manager last said there are, and when its list was read: read again when that changes. */
let seen = '';
let loading = false;
let again = false;
/** The count the list was last read for, from a session's header. */
let wantedCount = -1;

const deviceName = (id: string) => deviceById(id)?.name ?? 'a device';

/** A plain click goes there in this page; a click with a key held (or the middle button) opens a tab as usual. */
function leads(a: HTMLAnchorElement, go: () => void): HTMLAnchorElement {
  a.addEventListener('click', event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go();
  });
  return a;
}

const parts = lazy(() => {
  const filter = h('input', { type: 'search', placeholder: 'Filter by name, session or device', autocomplete: 'off', attrs: { 'aria-label': 'Filter artifacts' } });
  const refreshButton = h('button', { type: 'button', textContent: 'Refresh from claude.ai', title: 'Read your list on claude.ai again now (it is read every six hours by itself)' });
  const onlyLine = h('p', { className: 'hint', hidden: true });
  const listed = h('p', { className: 'hint artifacts-listed' });
  const errorLine = h('p', { className: 'error', hidden: true, attrs: { role: 'alert' } });
  const items = h('ul', { className: 'artifact-list' });
  $('artifacts').replaceChildren(h('div', { className: 'artifacts-view' },
    h('div', { className: 'artifacts-head' }, h('h1', { textContent: 'Artifacts' }), filter, refreshButton),
    onlyLine,
    h('p', { className: 'hint', textContent: 'Your artifacts on claude.ai, published by you or shared with you, and any others your sessions mentioned. Each opens on claude.ai in a new tab (you need to be signed in there); a session beside one is the one that mentioned it first.' }),
    listed, errorLine, items));
  filter.addEventListener('input', render);
  refreshButton.addEventListener('click', () => void refresh());
  return { filter, refreshButton, onlyLine, listed, errorLine, items };
});

async function load(): Promise<void> {
  if (loading) { again = true; return; }
  loading = true;
  try {
    const answer = await api<ArtifactList>('GET', '/api/artifacts');
    ({ artifacts: list, ...about } = answer);
    error = '';
  } catch (e) {
    error = (e as Error).message;
  } finally {
    loading = false;
  }
  if (again) { again = false; return load(); }
  render();
}

/** Reads the list on claude.ai again now; the manager answers once it has. */
async function refresh(): Promise<void> {
  about = { ...about, listing: true };
  render();
  try {
    const answer = await api<ArtifactList>('POST', '/api/artifacts/refresh', {});
    ({ artifacts: list, ...about } = answer);
    error = '';
  } catch (e) {
    error = (e as Error).message;
    about = { ...about, listing: false };
  }
  render();
}

function sessionLink(id: string): Child {
  const s = sessionById(id);
  if (!s) return h('span', { className: 'hint', textContent: 'a session no longer here' });
  return leads(h('a', { className: 'artifact-session', href: `/sessions/${encodeURIComponent(id)}`, textContent: `${sessionName(s)} (${s.provider} on ${deviceName(s.deviceId)})` }),
    () => nav.openSession(id));
}

/** The words an artifact is found by: its name, where it was mentioned, and its sessions. */
const words = (a: ArtifactLink): string => [artifactName(a), a.label ?? '', a.context ?? '', a.owner === 'shared' ? 'shared' : '', a.url, ...a.mentions.flatMap(m => {
  const s = sessionById(m.sessionId);
  return s ? [s.name ?? '', s.title ?? '', s.cwd, s.provider, deviceName(s.deviceId)] : [];
})].join('\n').toLowerCase();

function listedText(now: number): string {
  if (about.listing) return 'Reading your list on claude.ai (Claude Code on the manager\'s machine looks it up; it takes a few seconds)…';
  if (about.listError) return `Your list on claude.ai could not be read${about.listedAt ? ` (last read ${ago(about.listedAt, now)})` : ''}: ${about.listError}`;
  if (about.listedAt) return `Your list on claude.ai was read ${ago(about.listedAt, now)}.`;
  if (about.canList) return 'Your list on claude.ai has not been read yet.';
  return 'Your list on claude.ai cannot be read on the manager\'s machine (no folder Claude Code trusts is set), so only what sessions mentioned is here.';
}

function item(a: ArtifactLink, now: number): HTMLLIElement {
  const [first, ...others] = a.mentions;
  // What a session said about it, when that is more than its title.
  const said = [a.label, a.context].find(text => text && text !== artifactName(a));
  return h('li', { className: 'artifact' },
    h('div', { className: 'artifact-top' },
      h('a', { className: 'artifact-name', href: a.url, textContent: artifactName(a), title: `${a.url} (opens on claude.ai)` }),
      a.owner === 'shared' ? h('span', { className: 'mark', textContent: 'shared with you' }) : null,
      !a.owner ? h('span', { className: 'mark', title: 'Mentioned by a session, but not in your list on claude.ai: someone else\'s, or one that was removed', textContent: 'not in your list' }) : null),
    said ? h('p', { className: 'hint', textContent: said }) : null,
    h('p', { className: 'artifact-meta' },
      a.updated ? `changed ${a.updated}` : '',
      ...(first ? [a.updated ? ' · ' : '', `mentioned ${ago(first.at, now)} in `, sessionLink(first.sessionId)] : []),
      ...(others.length ? [' · also in ', ...others.flatMap((m, i) => [i ? ', ' : '', sessionLink(m.sessionId)])] : [])));
}

function render(): void {
  if (!visible) return;
  const p = parts();
  const now = Date.now();
  p.errorLine.hidden = !error;
  p.errorLine.textContent = error;
  p.onlyLine.hidden = !only;
  if (only) {
    const s = sessionById(only);
    const all = leads(h('a', { href: '/artifacts', textContent: 'Show all' }), () => { only = null; render(); nav.addressChanged(true); });
    p.onlyLine.replaceChildren(`Only the ones ${s ? `"${sessionName(s)}"` : 'that session'} mentioned. `, all);
  }
  // How the list on claude.ai was last read, and the button that reads it again.
  p.refreshButton.hidden = !about.canList;
  p.refreshButton.disabled = !!about.listing;
  p.refreshButton.textContent = about.listing ? 'Reading claude.ai…' : 'Refresh from claude.ai';
  p.listed.classList.toggle('error', !!about.listError);
  p.listed.textContent = listedText(now);
  if (!list) return p.items.replaceChildren(h('li', { className: 'hint', textContent: error ? '' : 'Reading…' }));
  const filter = p.filter.value.trim().toLowerCase();
  const shown = list.filter(a => (!only || a.mentions.some(m => m.sessionId === only)) && (!filter || words(a).includes(filter)));
  p.items.replaceChildren(...(shown.length ? shown.map(a => item(a, now)) : [h('li', {
    className: 'hint',
    textContent: list.length ? 'None match.' : 'No artifacts yet. Your list on claude.ai shows here once it is read, and any a session mentions.',
  })]));
}

/** The list is read again when the manager says it has more, or read it on claude.ai since; else only redrawn. */
function freshen(): void {
  const s = app.state;
  const now = `${s.artifacts ?? 0}\n${s.artifactsListedAt ?? ''}\n${s.artifactsListing ? 'listing' : ''}`;
  if (now !== seen || !list) {
    seen = now;
    render();
    return void load();
  }
  render();
}

onChange(changed => {
  if (!visible) return;
  if (changed.all || changed.parts.has('artifacts') || changed.parts.has('artifactsListedAt') || changed.parts.has('artifactsListing')) freshen();
  // Session names and devices beside the artifacts (only when one of those sessions changed).
  else if (list?.length && (changed.parts.has('devices') || [...changed.sessions, ...changed.removed].some(id => list!.some(a => a.mentions.some(m => m.sessionId === id))))) render();
});

export const artifactsView = {
  /** Shown: every artifact, or (?session=<id>) one session's. */
  show(params: URLSearchParams): void {
    parts();
    visible = true;
    only = params.get('session') || null;
    freshen();
  },
  hide(): void { visible = false; },
  address: (): string => (only ? `/artifacts?${new URLSearchParams({ session: only })}` : '/artifacts'),
  /** The ones a session mentioned, from the list as last read. */
  ofSession: (id: string): ArtifactLink[] => (list ?? []).filter(a => a.mentions.some(m => m.sessionId === id)),
  /** The list is wanted (a session's header shows its own): read when the manager's count of them changed; `done` once read. */
  wanted(count: number, done: () => void): void {
    if (!count && !list) return;
    if (list && count === wantedCount) return;
    wantedCount = count;
    void load().then(done);
  },
  title: (): string => 'Artifacts',
};
