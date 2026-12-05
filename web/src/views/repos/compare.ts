// The Compare section, as a pull request shows it: what one branch (head) changed since it split
// from another (base), so what base gained meanwhile is not counted as head's: the files with their
// lines added and removed, and the commits on each side. Committed work only.
import type { RepoCommit, RepoCompare } from '../../../../src/shared/protocol/index.ts';
import { $, h } from '../../lib/dom.ts';
import type { BranchPair } from '../../logic/repoboard.ts';
import { compareChoices, guessPair, plural } from '../../logic/repoboard.ts';
import { ask, can, deviceOf, note, place, redraw, rs } from './state.ts';
import type { Compared } from './state.ts';
import { changeRow } from './rows.ts';
import { closeFile, openCompareFile } from './editor.ts';
import { commitRow } from './history.ts';

/** The two branches chosen (or swapped) in the section itself. A file of the comparison before is closed. */
export function chooseCompare(pair: BranchPair): void {
  if (!rs.open) return;
  rs.comparing = { at: rs.open, ...pair, chosen: true };
  rs.compareLists = new Set();
  if (rs.shown?.id.startsWith('compare:')) {
    closeFile();
    $('repos').classList.remove('at-file');
  }
  void loadCompare();
  redraw.address(true);
  redraw.nav();
}

/** Once the branches are known, and nothing was chosen, a guess at what to compare. */
export function startComparing(): void {
  const list = rs.branchList?.at === rs.open ? rs.branchList : null;
  if (!rs.open || !can.compare() || !list?.branches || list.branches.length < 2) return;
  if (rs.comparing?.at !== rs.open) rs.comparing = { at: rs.open, ...guessPair({ branches: list.branches, defaultBranch: list.defaultBranch }), chosen: false };
  void loadCompare();
}

/** Asks the device to compare the two chosen, unless it said already (and nothing moved since). */
export function loadCompare(fresh = false): Promise<RepoCompare | null> {
  const at = rs.open;
  const pick = rs.comparing;
  if (!at || pick?.at !== at || (deviceOf() && !can.compare()) || !pick.base || !pick.head || pick.base === pick.head) return Promise.resolve(null);
  const before = rs.compared;
  const same = before?.at === at && before.base === pick.base && before.head === pick.head;
  if (same && before.loading && before.promise) return before.promise;
  if (same && !fresh && !before.stale) return Promise.resolve(before.result ?? null);
  const asking: Compared = { at, base: pick.base, head: pick.head, loading: true, ...(same && before.result ? { result: before.result } : {}) };
  asking.promise = ask(at, 'compare', { base: pick.base, head: pick.head }).then(
    answer => ({ result: answer.compare }), (e: Error) => ({ error: e.message })).then(said => {
    if (rs.compared !== asking) return ('result' in said ? said.result : undefined) ?? null;
    rs.compared = { at, base: pick.base, head: pick.head, ...(asking.result ? { result: asking.result } : {}), ...said, ...(asking.stale ? { stale: true } : {}) };
    rs.compareRead++;
    redraw.nav();
    return ('result' in said ? said.result : undefined) ?? null;
  });
  rs.compared = asking;
  rs.compareRead++;
  return asking.promise;
}

function commitList(name: string, text: string, commits: RepoCommit[], more: boolean, pairText: string): Node[] {
  const isOpen = rs.compareLists.has(name);
  const head = h('button', { type: 'button', className: 'cmp-fold', attrs: { 'aria-expanded': String(isOpen) } }, h('span', { className: 'fold', textContent: isOpen ? '▾' : '▸' }), text);
  head.addEventListener('click', () => {
    if (!rs.compareLists.delete(name)) rs.compareLists.add(name);
    redraw.nav();
  });
  if (!isOpen) return [head];
  return [head, h('ul', { className: 'rows' }, ...commits.map(c => commitRow(c, { compare: pairText }))), ...(more ? [note(`Only the newest ${commits.length} are listed.`)] : [])];
}

export function compareView(): Node[] {
  const device = deviceOf();
  if (!device) return [note('Its device is not connected.')];
  if (!can.compare()) return [note(`To compare branches here, update the app on ${device.name}.`)];
  const list = rs.branchList?.at === rs.open ? rs.branchList : null;
  if (list?.error) return [note(list.error, true)];
  if (!list?.branches) return [note('Reading the branches…')];
  const names = compareChoices({ branches: list.branches });
  if (names.length < 2) return [note('There is only one branch here, so there is nothing to compare it with yet.')];
  const comparing = rs.comparing;
  if (comparing?.at !== rs.open) return [note('Comparing…')];
  const { base, head } = comparing;
  const pick = (side: 'base' | 'head') => {
    const box = h('select', { className: 'cmp-branch', attrs: { 'aria-label': side === 'head' ? 'The branch whose changes are shown' : 'The branch it is compared with' } });
    for (const name of names.includes(comparing[side]) ? names : [comparing[side], ...names]) box.append(h('option', { value: name, textContent: name, selected: name === comparing[side] }));
    box.addEventListener('change', () => chooseCompare({ base, head, [side]: box.value }));
    return box;
  };
  const swap = h('button', { type: 'button', className: 'cmp-swap', textContent: '⇄ Swap', title: `Show what ${base} changed since it split from ${head} instead` });
  swap.addEventListener('click', () => chooseCompare({ base: head, head: base }));
  const said = rs.compared?.at === rs.open && rs.compared.base === base && rs.compared.head === head ? rs.compared : null;
  const again = h('button', { type: 'button', textContent: said?.loading ? 'Comparing…' : 'Compare again', disabled: !!said?.loading || !device.connected || base === head, title: 'Compare them again, as they are now on the device' });
  again.addEventListener('click', () => void loadCompare(true));
  const top = [h('div', { className: 'cmp-pick' },
    h('label', {}, h('span', { textContent: 'Changes on' }), pick('head')),
    h('label', {}, h('span', { textContent: 'since it split from' }), pick('base')),
    h('div', { className: 'files-tools' }, swap, again))];
  if (base === head) return [...top, note('Choose two different branches.')];
  if (!said?.result) return [...top, said?.error ? note(said.error, true) : note('Comparing…')];
  const result = said.result;
  const pairText = `${result.base}...${result.head}`;
  const added = result.files.reduce((n, f) => n + (f.added ?? 0), 0);
  const removed = result.files.reduce((n, f) => n + (f.removed ?? 0), 0);
  const summary = result.ahead
    ? `${result.head} has ${plural(result.ahead, 'commit')} that ${result.base} does not${result.behind ? `, and ${result.base} has ${plural(result.behind, 'commit')} that ${result.head} does not` : ''}.`
    : `${result.head} has nothing that ${result.base} does not${result.behind ? `; ${result.base} has ${plural(result.behind, 'commit')} that ${result.head} does not` : ''}.`;
  const out: Node[] = [...top, h('p', { className: 'nav-note cmp-summary' }, summary,
    result.mergeBase ? null : ' They share no history, so the files are compared as they are on each.',
    said.error ? h('span', { className: 'error', textContent: ` Comparing again failed: ${said.error}` }) : null)];
  if (result.files.length) {
    out.push(h('p', { className: 'cmp-files' }, `${plural(result.files.length, 'file')}${result.truncated ? ' and more' : ''} changed`,
      h('span', { className: 'cmp-added', textContent: ` +${added}` }), h('span', { className: 'cmp-removed', textContent: ` −${removed}` })));
    out.push(h('ul', { className: 'rows' }, ...result.files.map(file => {
      const counts = file.binary ? h('span', { className: 'cmp-counts', textContent: 'not text' })
        : h('span', { className: 'cmp-counts' }, h('span', { className: 'cmp-added', textContent: `+${file.added ?? 0}` }), ' ', h('span', { className: 'cmp-removed', textContent: `−${file.removed ?? 0}` }));
      return changeRow(file, `compare:${pairText}:${file.path}`, place(rs.open, { compare: pairText, cfile: file.path }), () => openCompareFile(result, file), counts);
    })));
  } else if (result.ahead) {
    out.push(note(`Its commits leave the files as they were where it split from ${result.base}.`));
  }
  if (result.ahead) out.push(...commitList('ahead', `${plural(result.ahead, 'commit')} on ${result.head}`, result.commits, result.ahead > result.commits.length, pairText));
  if (result.behind) out.push(...commitList('behind', `${plural(result.behind, 'commit')} on ${result.base} that ${result.head} does not have`, result.behindCommits, result.behind > result.behindCommits.length, pairText));
  if (said.loading) out.push(note('Comparing again…'));
  return out;
}
