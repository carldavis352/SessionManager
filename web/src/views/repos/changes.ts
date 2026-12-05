// The Changes section: every file with uncommitted changes, each with its box for the next commit
// (cleared: left out; half: only some of its lines, chosen in the change on show) and a button that
// discards it; changes left on the branch; and discarding whole files or a block of lines, once
// the owner says so.
import type { RepoChange, RepoPick } from '../../../../src/shared/protocol/index.ts';
import { $, h } from '../../lib/dom.ts';
import { countKinds, forgetDiff, pickState } from '../../logic/repodiff.ts';
import { plural } from '../../logic/repoboard.ts';
import { act, can, deviceName, deviceOf, note, place, redraw, repoName, rs } from './state.ts';
import { choose } from './choose.ts';
import { changeRow } from './rows.ts';
import { leftView } from './branches.ts';
import { loadDiff, openChange } from './diffview.ts';

/** git lists a repository inside this one as its folder; that is left alone. */
export const discardable = (change: RepoChange): boolean => can.discard() && !change.path.endsWith('/');
/** Not in the last commit: discarding it deletes it. */
const isNew = (change: RepoChange) => change.kind === 'untracked' || change.kind === 'added';

/** What is chosen changed: the list, the commit button and the lines on show say so. */
export function pickedChanged(): void {
  redraw.nav();
  redraw.commit();
  redraw.diff();
}

function pickBox(change: RepoChange): HTMLInputElement {
  const state = pickState(rs.picks.get(change.path));
  const box = h('input', { type: 'checkbox', checked: state === 'all', indeterminate: state === 'some', attrs: { 'aria-label': `Commit ${change.path}` } });
  box.dataset.path = change.path;
  box.title = state === 'some' ? 'Only some of its lines go in; tick for all of it' : state === 'all' ? 'Goes into the commit' : 'Left out of the commit';
  box.addEventListener('change', () => {
    if (state === 'all') rs.picks.set(change.path, { none: true });
    else rs.picks.delete(change.path);
    rs.focusPick = change.path;
    pickedChanged();
  });
  return box;
}

function discardButton(change: RepoChange): HTMLButtonElement {
  const title = isNew(change) ? `Delete ${change.path} (it is new)` : `Discard the changes to ${change.path}`;
  const button = h('button', { type: 'button', className: 'change-discard', textContent: '↶', title, disabled: rs.discarding || !deviceOf()?.connected, attrs: { 'aria-label': title } });
  button.addEventListener('click', () => void discardFiles([change]));
  return button;
}

export function changesView(): Node[] {
  const open = rs.open!;
  if (rs.statusError) return [note(rs.statusError, true)];
  if (!rs.status) return [note('Looking for uncommitted changes…')];
  const changes = rs.status.changes ?? [];
  const ahead = rs.status.info?.ahead;
  const said = (changes.length ? `${plural(changes.length, 'file')}${rs.status.truncated ? ' and more' : ''} with uncommitted changes.` : 'Nothing uncommitted here.')
    + (ahead ? ` ${plural(ahead, 'commit')} not pushed yet (see History).` : '');
  const rows = changes.map(c => {
    const li = changeRow(c, `change:${c.path}`, place(open, { change: c.path }), () => openChange(c));
    if (can.commit()) { li.prepend(pickBox(c)); li.classList.add('pick'); }
    if (can.commit() && discardable(c)) li.append(discardButton(c));
    return li;
  });
  const told = [...(rs.discardSaid ? [note(rs.discardSaid.text, rs.discardSaid.error)] : []), ...leftView(changes)];
  if (!changes.length || !can.commit()) {
    const old = changes.length && deviceOf() && !can.commit() ? [note(`To commit from here, update the app on ${deviceName(open.deviceId)}.`)] : [];
    return [note(said), ...told, ...old, h('ul', { className: 'rows' }, ...rows)];
  }
  // One box for all of them: ticked when every file is in whole.
  const states = changes.map(c => pickState(rs.picks.get(c.path)));
  const chosen = states.filter(s => s !== 'none').length;
  const all = h('input', { type: 'checkbox', checked: states.every(s => s === 'all'), indeterminate: chosen > 0 && !states.every(s => s === 'all'), attrs: { 'aria-label': 'Commit every file' } });
  all.dataset.path = '';
  all.addEventListener('change', () => {
    rs.picks = all.checked ? new Map() : new Map(changes.map(c => [c.path, { none: true }]));
    rs.focusPick = '';
    pickedChanged();
  });
  const toDiscard = changes.filter(discardable);
  const discardAll = can.discard() && toDiscard.length > 1
    ? h('button', { type: 'button', className: 'discard-all', textContent: 'Discard all…', disabled: rs.discarding || !deviceOf()?.connected, title: 'Put every file back as it is in the last commit (new files are deleted)' })
    : null;
  discardAll?.addEventListener('click', () => void discardFiles(toDiscard));
  return [note(said), ...told,
    h('div', { className: 'changes-bar' }, h('label', { className: 'pick-all' }, all, `${chosen} of ${plural(changes.length, 'file')} chosen to commit`), discardAll),
    h('ul', { className: 'rows' }, ...rows)];
}

/** Puts whole files back as they are in the last commit, once the owner says so. */
export function discardFiles(changes: RepoChange[]): Promise<void> {
  const where = deviceName(rs.open!.deviceId);
  const one = changes.length === 1 ? changes[0]! : null;
  const fresh = changes.filter(isNew).length;
  const text = !one
    ? `Every uncommitted change in ${repoName()} on ${where} is lost: ${plural(changes.length, 'file')} put back as they are in the last commit${fresh ? `, and the ${plural(fresh, 'new file')} among them deleted` : ''}.`
    : isNew(one) ? `${one.path} is new (it is not in the last commit), so discarding it deletes it from ${where}.`
      : one.kind === 'deleted' ? `${one.path} comes back on ${where}, as it is in the last commit.`
        : one.kind === 'renamed' ? `${one.path} is named ${one.from} again on ${where}, as it is in the last commit, and its uncommitted changes are lost.`
          : `${one.path} is put back on ${where} as it is in the last commit, and its uncommitted changes are lost.`;
  return discard(changes.map(c => ({ path: c.path, ...(c.from ? { from: c.from } : {}) })), {
    title: !one ? 'Discard all changes?' : isNew(one) ? 'Delete this new file?' : 'Discard the changes?',
    text: `${text} This cannot be undone.`,
    go: !one ? 'Discard all' : isNew(one) ? 'Delete it' : 'Discard',
  });
}

/** Takes back one block of the change on show: its new lines go, the lines it removed come back. */
export function discardLines(indexes: number[]): Promise<void> | undefined {
  const shown = rs.shown;
  const diff = shown && rs.diffs.get(shown.path);
  if (!shown || !diff || !('hunks' in diff) || diff.whole) return;
  const { added, removed } = countKinds(diff, indexes);
  const what = [
    added ? `${plural(added, 'new line')} ${added === 1 ? 'goes' : 'go'}` : '',
    removed ? `${plural(removed, 'removed line')} ${removed === 1 ? 'comes' : 'come'} back` : '',
  ].filter(Boolean).join(' and ');
  return discard([{ path: shown.path, lines: indexes, diff: diff.id }], {
    title: 'Discard this block?',
    text: `In ${shown.path} on ${deviceName(rs.open!.deviceId)}, ${what}, as in the last commit. The rest of its changes stay. This cannot be undone.`,
    go: 'Discard',
    done: `Discarded a block of ${shown.path}.`,
  });
}

/** Asks first, then has the device put back what `files` names. */
async function discard(files: RepoPick[], words: { title: string; text: string; go: string; done?: string }): Promise<void> {
  const at = rs.open;
  if (!at || rs.discarding || !files.length) return;
  if (await choose(words.title, words.text, [{ value: 'discard', label: words.go, className: 'danger' }]) !== 'discard' || rs.open !== at || rs.discarding) return;
  rs.discarding = true;
  rs.discardSaid = null;
  redraw.nav();
  redraw.file();
  let discarded: string[] = [];
  try {
    discarded = (await act(at, 'discard', { files })).discarded ?? [];
    rs.discardSaid = {
      text: !discarded.length ? 'Nothing was discarded: there were no changes there any more.'
        : words.done ?? `Discarded the changes to ${discarded.length === 1 ? discarded[0] : plural(discarded.length, 'file')}.`,
    };
  } catch (e) {
    rs.discardSaid = { text: `Not discarded: ${(e as Error).message}`, error: true, path: files.length === 1 ? files[0]!.path : undefined };
  }
  rs.discarding = false;
  if (rs.open !== at) return;
  for (const path of discarded) {
    // Lines left out of the commit are found again in what is left of the file.
    const pick = rs.picks.get(path);
    if (pick) rs.picks.set(path, forgetDiff(pick));
    rs.diffs.delete(path);
  }
  redraw.nav();
  redraw.file();
  void redraw.status();
  if (rs.shown?.diff && discarded.includes(rs.shown.path)) void loadDiff(rs.shown.path, false, true);
}

export function wireChanges(): void {
  $('r-discard').addEventListener('click', () => {
    const shown = rs.shown;
    const change = shown?.diff && rs.status?.changes?.find(c => c.path === shown.path);
    if (change && discardable(change)) void discardFiles([change]);
  });
}
