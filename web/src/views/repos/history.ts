// The History section: the copy's commits, newest first, with those not pushed yet marked; a
// commit opens below its row with its message and the files it changed (each opens what it did).
import type { RepoCommit } from '../../../../src/shared/protocol/index.ts';
import { h } from '../../lib/dom.ts';
import { ago } from '../../logic/sessions.ts';
import { ask, leads, mark, note, place, redraw, rs } from './state.ts';
import { changeRow } from './rows.ts';
import { openCommitFile } from './editor.ts';

export async function loadCommits(older = false): Promise<void> {
  const at = rs.open;
  if (!at || rs.logBusy) return;
  rs.logBusy = true;
  redraw.nav();
  try {
    const answer = await ask(at, 'log', { limit: 50, skip: older ? rs.commits?.length ?? 0 : 0 });
    if (rs.open === at) {
      rs.commits = older ? [...(rs.commits ?? []), ...(answer.commits ?? [])] : answer.commits ?? [];
      rs.moreCommits = !!answer.truncated;
      rs.logError = '';
    }
  } catch (e) {
    if (rs.open === at) rs.logError = (e as Error).message;
  }
  rs.logBusy = false;
  if (rs.open === at) redraw.nav();
  else redraw.sections();
}

export async function toggleCommit(hash: string): Promise<void> {
  if (rs.commitOpen?.hash === hash) {
    rs.commitOpen = null;
    redraw.address();
    return redraw.nav();
  }
  const at = rs.open;
  if (!at) return;
  rs.commitOpen = { hash, loading: true };
  redraw.address();
  redraw.nav();
  const still = () => rs.open === at && rs.commitOpen?.hash === hash;
  try {
    const answer = await ask(at, 'commit', { hash });
    if (still()) rs.commitOpen = { hash, message: answer.message ?? '', changes: answer.changes ?? [], truncated: answer.truncated };
  } catch (e) {
    if (still()) rs.commitOpen = { hash, error: (e as Error).message };
  }
  redraw.nav();
}

export function commitDetail(commit: RepoCommit): HTMLElement {
  const detail = rs.commitOpen;
  if (!detail || 'loading' in detail) return h('div', { className: 'commit-detail' }, note('Reading the commit…'));
  if ('error' in detail) return h('div', { className: 'commit-detail' }, note(detail.error, true));
  const rest = detail.message.split('\n').slice(1).join('\n').trim(); // the first line is the row itself
  return h('div', { className: 'commit-detail' },
    rest ? h('pre', { className: 'message', textContent: rest }) : null,
    detail.changes.length
      ? h('ul', { className: 'rows' }, ...detail.changes.map(c => changeRow(c, `commit:${commit.hash}:${c.path}`,
        place(rs.open, { commit: commit.hash, diff: `${commit.hash}:${c.path}` }), () => openCommitFile(commit.hash, c))))
      : note(commit.merge ? 'A merge that changed nothing by itself.' : 'No files changed.'),
    detail.truncated ? note('More files than are listed.') : null);
}

/** A commit's row; its detail opens below it. more: the address's other parts (a comparison). */
export function commitRow(commit: RepoCommit, more: Record<string, string> = {}): HTMLLIElement {
  const isOpen = rs.commitOpen?.hash === commit.hash;
  const row = h('a', { className: 'row', title: new Date(commit.at).toLocaleString() },
    h('span', { className: 'subject', textContent: commit.subject || '(no message)' }),
    h('span', { className: 'meta' }, `${commit.author} · ${ago(commit.at, Date.now())} · ${commit.hash.slice(0, 7)}`,
      commit.local ? mark('ahead', 'not pushed', 'This commit is not on the remote branch yet') : null,
      commit.merge ? mark('', 'merge') : null,
      ...(commit.refs ?? []).map(ref => mark('', ref))));
  row.setAttribute('aria-expanded', String(isOpen));
  leads(row, place(rs.open, { ...more, commit: commit.hash }), () => toggleCommit(commit.hash));
  return h('li', { className: 'commit' }, row, isOpen ? commitDetail(commit) : null);
}

export function historyView(): Node[] {
  if (rs.logError) return [note(rs.logError, true)];
  if (!rs.commits) return [note('Reading the history…')];
  if (!rs.commits.length) return [note('No commits yet.')];
  const items = rs.commits.map(commit => commitRow(commit));
  if (rs.moreCommits) {
    const more = h('button', { type: 'button', textContent: rs.logBusy ? 'Reading…' : 'Older commits', disabled: rs.logBusy });
    more.addEventListener('click', () => void loadCommits(true));
    items.push(h('li', {}, more));
  }
  return [h('ul', { className: 'rows' }, ...items)];
}
