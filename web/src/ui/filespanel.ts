// Files changed: beside a session's terminal or chat (or hidden; remembered in this browser), the
// files with changes in the repositories it works in, uncommitted and in commits made while it ran;
// for the overseer's session, where the sessions it runs work. Each opens its change in Repos. Read
// again as the session works, at most every 20 seconds, and never while the page is out of sight.
import type { SessionFiles, SessionInfo } from '../../../src/shared/protocol/index.ts';
import { api, path as apiPath } from '../lib/api.ts';
import { $, h } from '../lib/dom.ts';
import { load, save } from '../lib/storage.ts';
import { repoAddress } from '../logic/repoboard.ts';
import { ago, countText, sessionName } from '../logic/sessions.ts';
import { app, current, deviceById } from '../app/state.ts';
import { nav } from '../app/nav.ts';

const EVERY_MS = 20_000;
const LETTERS: Record<string, string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: 'U', conflict: '!' };

let shown = load('files-panel') === '1';
let read: { id: string; loading?: boolean; data?: SessionFiles; error?: string; at: number; activity?: string } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let key = '';
/** The overseer sessions whose Files take in the sessions only guessed to be theirs too. */
const withGuessed = new Set<string>();

const toggle = h('button', { type: 'button', className: 'tool files-toggle', id: 'files-toggle', textContent: 'Files', title: 'Show or hide the files changed where this session works', attrs: { 'aria-pressed': 'false', 'aria-controls': 'files-panel' } });
const refresh = h('button', { type: 'button', className: 'subtle', textContent: 'Refresh' });
const close = h('button', { type: 'button', className: 'subtle', textContent: '×', title: 'Hide the files', attrs: { 'aria-label': 'Hide the files' } });
const hintLine = h('p', { className: 'hint fp-hint' });
const list = h('div', { className: 'fp-list' });
const panel = h('aside', { className: 'files-panel', id: 'files-panel', hidden: true, attrs: { 'aria-label': 'Files changed' } },
  h('div', { className: 'files-panel-head' }, h('h2', { textContent: 'Files changed' }), refresh, close), hintLine, list);
$('copy-open').before(toggle);
$('pane-chat').after(panel);

function setShown(on: boolean): void {
  shown = on;
  save('files-panel', on ? '1' : '0');
  renderFiles();
  if (on) void loadFiles(true);
}
toggle.addEventListener('click', () => setShown(!shown));
close.addEventListener('click', () => setShown(false));
refresh.addEventListener('click', () => void loadFiles(true));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void loadFiles(); });

/** Reads them for the open session; unless `now`, only when it has worked since, and not in the last 20 seconds. */
async function loadFiles(now = false): Promise<void> {
  const s = current();
  if (!s || !shown || document.visibilityState === 'hidden') return;
  const same = read?.id === s.id;
  if (!now && same && (read!.loading || read!.activity === s.lastActivityAt)) return;
  clearTimeout(timer);
  if (!now && same && Date.now() - read!.at < EVERY_MS) {
    timer = setTimeout(() => void loadFiles(), EVERY_MS - (Date.now() - read!.at));
    return;
  }
  const id = s.id;
  read = { ...(same ? read! : {}), id, loading: true, error: '', at: Date.now(), activity: s.lastActivityAt };
  renderFiles();
  try {
    const data = await api<SessionFiles>('GET', `${apiPath`/api/sessions/${id}/changes`}${withGuessed.has(id) ? '?guessed=1' : ''}`);
    if (read?.id === id) Object.assign(read, { data, loading: false, at: Date.now() });
  } catch (e) {
    if (read?.id === id) Object.assign(read, { error: (e as Error).message, loading: false, at: Date.now() });
  }
  if (read?.id === id) renderFiles();
}

const nameOf = (id: string) => { const x = app.state.sessions.find(y => y.id === id); return x ? sessionName(x) : 'a removed session'; };
const isOverseer = (s: SessionInfo) => !!app.state.overseer && s.deviceId === app.state.overseer.deviceId && s.cwd === app.state.overseer.folder;

function hintText(s: SessionInfo, data: SessionFiles | undefined): string {
  if (read?.error) return read.error;
  if (!data) return 'Looking at its repositories…';
  const overseer = isOverseer(s);
  return [
    overseer
      ? (data.sessionIds.length ? `Where the ${countText(data.sessionIds.length)} it runs work: uncommitted, and in commits made while each ran. ★ is named in their conversations.`
        : data.guessed?.length ? 'No session is known for sure to be its own.' : 'It runs no sessions yet: files show here once it gives work out.')
      : data.repos.length ? 'In the repositories it works in: uncommitted, and in commits made there while it ran. ★ is named in its conversation.'
        : data.unknown.length ? '' : 'Its folder is not in a git repository, so changes cannot be seen here.',
    data.unknown.length ? `Not known for ${data.unknown.map(nameOf).join(', ')}: offline, or its app is from before Repos.` : '',
    `As of ${ago(data.at, Date.now())}.`,
  ].filter(Boolean).join(' ');
}

export function renderFiles(): void {
  const s = current();
  const on = shown && !!s;
  const mine = s && read?.id === s.id ? read : null;
  const data = mine?.data;
  const now = JSON.stringify([on, s?.id, mine?.loading, mine?.error, data?.at, data && ago(data.at, Date.now()), app.state.sessions.length]);
  if (now === key) return;
  key = now;
  const count = data ? data.repos.reduce((n, r) => n + r.files.length, 0) : 0;
  toggle.setAttribute('aria-pressed', String(shown));
  toggle.textContent = data ? `Files (${count})` : 'Files';
  panel.hidden = !on;
  panel.parentElement?.classList.toggle('with-files', on);
  if (!on || !s) return;
  refresh.disabled = !!mine?.loading;
  refresh.textContent = mine?.loading ? 'Looking…' : 'Refresh';
  hintLine.textContent = hintText(s, data);
  const overseer = isOverseer(s);
  const guessed = overseer ? data?.guessed?.length ?? 0 : 0;
  const guessNote = !guessed || !data ? null : h('p', { className: 'fp-guessed' },
    data.guessedShown
      ? `${countText(guessed)} here ${guessed === 1 ? 'is' : 'are'} only guessed to be its own, so may be another one's. `
      : `Left out: ${countText(guessed)} only guessed to be its own. `,
    h('button', {
      type: 'button', className: 'subtle', textContent: data.guessedShown ? 'Leave them out' : 'Show them too',
      on: { click: () => { if (data.guessedShown) withGuessed.delete(s.id); else withGuessed.add(s.id); void loadFiles(true); } },
    }));
  list.replaceChildren(...(guessNote ? [guessNote] : []), ...(data?.repos ?? []).map(r => h('section', { className: 'fp-repo' },
    h('h3', { textContent: `${r.repo.split(/[\\/]/).filter(Boolean).pop()} on ${deviceById(r.deviceId)?.name ?? 'an unknown device'}`, title: r.repo }),
    overseer ? h('p', { className: 'fp-who', textContent: r.sessionIds.map(id => `${nameOf(id)}${data?.guessed?.includes(id) ? ' (guessed)' : ''}`).join(', ') }) : null,
    r.error ? h('p', { className: 'error', textContent: r.error })
      : !r.files.length ? h('p', { className: 'fp-none', textContent: 'Nothing changed.' })
        : h('ul', { className: 'rows' }, ...r.files.map(f => {
          const spec: Record<string, string> = f.commit ? { diff: `${f.commit}:${f.path}` } : { change: f.path };
          const href = repoAddress({ deviceId: r.deviceId, path: r.repo }, spec);
          const row = h('a', { className: `row task-file${f.named ? ' named' : ''}`, href, title: `${f.path} · ${f.commit ? `in commit ${f.commit.slice(0, 7)}` : f.kind}. Open it in Repos.` },
            h('span', { className: `kind ${f.kind}`, textContent: LETTERS[f.kind] ?? '?' }),
            h('span', { className: 'path', textContent: `${f.named ? '★ ' : ''}${f.path}` }),
            f.commit ? h('span', { className: 'branch', textContent: f.commit.slice(0, 7) }) : null);
          row.addEventListener('click', event => {
            if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            nav.openRepos(new URL(href, location.origin).searchParams);
          });
          return h('li', {}, row);
        })))));
}

/** The session open, or what it did, changed: read again when that is due. */
export function sessionFilesChanged(): void {
  renderFiles();
  void loadFiles();
}
