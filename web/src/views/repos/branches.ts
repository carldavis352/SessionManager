// Branches: the Branches section (each with Switch, and New branch), the dialog that switches to a
// branch or makes one (asking what becomes of uncommitted changes, and naming the sessions working
// in the folder), and changes left on a branch, to bring back or throw away. A switch is never
// forced: changes come along, or are left on their branch and come back when it is checked out.
import type { RepoBranch, RepoChange } from '../../../../src/shared/protocol/index.ts';
import { h } from '../../lib/dom.ts';
import { load, save } from '../../lib/storage.ts';
import { plural } from '../../logic/repoboard.ts';
import { aiNames } from '../../logic/models.ts';
import { ago, sessionName } from '../../logic/sessions.ts';
import { app } from '../../app/state.ts';
import { hint, lazy, makeDialog } from '../../ui/dialog.ts';
import { act, ask, branchesChanged, can, copyOf, deviceName, deviceOf, mark, note, redraw, rs, sameInfo } from './state.ts';
import { choose } from './choose.ts';
import { forgetDiffs } from './diffview.ts';
import { followFile } from './editor.ts';
import { keepChoice } from './commit.ts';
import { loadDir } from './files.ts';

type Item = { branch: RepoBranch; create?: undefined } | { create: string; branch?: undefined };
let items: Item[] = [];
let picked = -1;
/** The one to choose once it is listed (Switch in the Branches section). */
let wanted: string | null = null;

/** Uncommitted changes that move with a switch, or are left behind (a repository inside this one stays where it is). */
const movable = (): RepoChange[] => (rs.status?.changes ?? []).filter(c => !c.path.endsWith('/'));
const currentBranch = () => (rs.status?.info ?? copyOf())?.branch;

/** Sessions running in the open copy's folder (or one inside it): a switch changes their files under them. */
function sessionsHere() {
  const windows = deviceOf()?.platform === 'win32';
  const plain = (path: string | undefined) => {
    const trimmed = String(path ?? '').replace(/[\\/]+$/, '');
    return windows ? trimmed.replace(/\//g, '\\').toLowerCase() : trimmed;
  };
  const repo = plain(rs.open!.path);
  const inside = (path: string | undefined) => { const p = plain(path); return p === repo || p.startsWith(`${repo}${windows ? '\\' : '/'}`); };
  return app.state.sessions.filter(s => s.deviceId === rs.open!.deviceId && s.status === 'running' && [s.cwd, ...(s.dirs ?? [])].some(inside));
}

/** Reads the open copy's branches; what was read before stays on show meanwhile. */
export async function loadBranches(): Promise<void> {
  const at = rs.open;
  if (!at || !can.switch() || (rs.branchList?.at === at && rs.branchList.reading)) return;
  const before = rs.branchList?.at === at && rs.branchList.branches ? rs.branchList : null;
  rs.branchList = { at, ...(before ? { branches: before.branches, truncated: before.truncated, defaultBranch: before.defaultBranch } : {}), reading: true };
  let readNow: typeof rs.branchList;
  try {
    const answer = await ask(at, 'branches');
    readNow = { at, branches: answer.branches ?? [], truncated: answer.truncated, defaultBranch: answer.defaultBranch };
  } catch (e) {
    readNow = { at, error: (e as Error).message };
  }
  if (rs.branchList?.at !== at) return;
  const again = !!rs.branchList.stale;
  rs.branchList = readNow;
  renderBranchList();
  redraw.nav();
  if (again) void loadBranches();
}

const dialog = lazy(() => {
  const filter = h('input', { type: 'search', autocomplete: 'off', spellcheck: false, placeholder: 'Find a branch, or type a name for a new one', attrs: { 'aria-label': 'Branch' } });
  const leave = h('input', { type: 'radio', name: 'br-changes', value: 'leave' });
  const bring = h('input', { type: 'radio', name: 'br-changes', value: 'bring' });
  const leaveLabel = h('span');
  const leaveHint = hint();
  const changesWhat = h('legend');
  const changes = h('fieldset', { className: 'br-changes' }, changesWhat,
    h('label', { className: 'check' }, leave, h('span', {}, leaveLabel, leaveHint)),
    h('label', { className: 'check' }, bring, h('span', {}, 'Bring them along', hint('They stay in the files; git refuses if the other branch changed the same files.'))));
  const sessions = h('p', { className: 'br-sessions' });
  const said = hint();
  const list = h('ul', { className: 'br-list', attrs: { role: 'listbox' } });
  const d = makeDialog({ id: 'repo-branch-dialog', title: 'Switch branch', className: 'branch-dialog' }, filter, changes, sessions, said, list);
  filter.dataset.enter = '1';
  filter.addEventListener('input', () => { picked = -1; wanted = null; renderBranchList(); });
  filter.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      for (let i = 0, next = picked; i < items.length; i++) {
        next = (next + step + items.length) % items.length;
        if (!items[next]!.branch?.current) { picked = next; break; }
      }
      showPicked();
    }
  });
  filter.addEventListener('enter', () => void switchBranch(items[picked]));
  for (const box of [leave, bring]) box.addEventListener('change', () => save('branch-changes', bring.checked ? 'bring' : 'leave'));
  d.dialog.addEventListener('cancel', event => { if (rs.switching) event.preventDefault(); });
  return { d, filter, leave, bring, leaveLabel, leaveHint, changes, changesWhat, sessions, said, list };
});

function showPicked(): void {
  [...dialog().list.querySelectorAll<HTMLElement>('.br-item')].forEach((item, i) => {
    item.setAttribute('aria-selected', String(i === picked));
    if (i === picked) item.scrollIntoView({ block: 'nearest' });
  });
}

/** What becomes of the uncommitted changes, and who else is working in the folder. */
function renderContext(): void {
  const p = dialog();
  const current = currentBranch();
  const changed = movable().length;
  p.changes.hidden = !changed;
  if (changed) {
    p.changesWhat.textContent = `${plural(changed, 'file')} here ${changed === 1 ? 'has' : 'have'} uncommitted changes:`;
    const leftBefore = !!rs.status?.left;
    p.leave.disabled = !current || leftBefore;
    if (p.leave.disabled) p.bring.checked = true;
    p.leaveLabel.textContent = `Leave them on ${current ?? 'this branch'}`;
    p.leaveHint.textContent = !current ? 'No branch is checked out, so they can only come along.'
      : leftBefore ? `Changes left on ${current} before are still set aside, so these can only come along. Bring those back${deviceOf()?.discardLeft ? ' or discard them' : ''} first to leave these.`
        : `Set aside, and back when you switch to ${current} again.`;
  }
  const running = sessionsHere();
  p.sessions.hidden = !running.length;
  p.sessions.textContent = !running.length ? ''
    : `${running.length === 1 ? 'A session is' : `${running.length} sessions are`} running in this folder (${running.map(s => `${sessionName(s)}, ${aiNames[s.provider] ?? 'a terminal'}`).join('; ')}). Switching changes ${running.length === 1 ? 'its files under it' : 'their files under them'}.`;
}

function renderBranchList(): void {
  if (!dialog().d.dialog.open) return;
  const p = dialog();
  const typed = p.filter.value.trim();
  const list = rs.branchList?.at === rs.open ? rs.branchList : null;
  p.said.classList.toggle('error', !!list?.error);
  items = [];
  if (list?.error) p.said.textContent = list.error;
  else if (!list?.branches) p.said.textContent = 'Reading the branches…';
  else {
    const matching = list.branches.filter(b => b.name.toLowerCase().includes(typed.toLowerCase()));
    items = [...matching.filter(b => b.current), ...matching.filter(b => !b.current)].map(branch => ({ branch }));
    // What is typed, as a name for a new branch (git takes no spaces), unless there is one of that name.
    const name = typed.replace(/\s+/g, '-');
    if (name && !list.branches.some(b => (b.local ?? b.name) === name)) items.push({ create: name });
    p.said.textContent = !list.branches.length && !name ? 'No branches yet. Type a name to make one.'
      : !items.length ? 'No branch matches.' : list.truncated ? `Only the first ${list.branches.length} branches are listed.` : '';
  }
  const asked = wanted ? items.findIndex(item => item.branch?.name === wanted && !item.branch.current) : -1;
  if (asked >= 0) { picked = asked; wanted = null; }
  if (picked < 0 || picked >= items.length || items[picked]?.branch?.current) picked = items.findIndex(item => !item.branch?.current);
  const from = currentBranch();
  p.list.replaceChildren(...items.map((item, i) => {
    const branch = item.branch;
    const button = h('button', { type: 'button', className: 'br-item', disabled: !!rs.switching || !!branch?.current, attrs: { role: 'option', 'aria-selected': String(i === picked) } },
      item.create !== undefined
        ? h('span', { className: 'br-name' }, 'New branch ', h('strong', { textContent: item.create }), from ? ` from ${from}` : '')
        : h('span', { className: 'br-name', textContent: branch!.name }),
      branch?.current ? mark('current', 'checked out') : branch?.remote ? mark('remote', 'on the remote', `Makes the branch ${branch.local} here from ${branch.name}, following it`) : null,
      branch?.at ? h('span', { className: 'br-when', textContent: ago(branch.at, Date.now()) }) : null);
    button.title = branch?.subject ? `Last commit: ${branch.subject}` : item.create !== undefined ? `Make the branch ${item.create} at the commit checked out now, and switch to it` : '';
    button.addEventListener('mousemove', () => { if (picked !== i && !button.disabled) { picked = i; showPicked(); } });
    button.addEventListener('click', () => void switchBranch(item));
    return h('li', {}, button);
  }));
}

/** The dialog; given a branch (Switch in the Branches section), that one is listed and chosen. */
export function openBranches(pick: RepoBranch | null = null): void {
  const at = rs.open;
  if (at && !can.switch()) {
    rs.syncSaid = { text: `To switch branches or make a new one on ${deviceName(at.deviceId)}, update the app there.`, error: true };
    return redraw.head();
  }
  if (!at || rs.switching) return;
  const p = dialog();
  p.filter.value = pick ? pick.local ?? pick.name : '';
  p.d.error();
  picked = -1;
  wanted = pick?.name ?? null;
  (load('branch-changes') === 'bring' ? p.bring : p.leave).checked = true;
  p.d.open();
  renderContext();
  renderBranchList();
  p.filter.focus();
  void redraw.status();
  branchesChanged(at);
  void loadBranches();
}

async function switchBranch(item: Item | undefined): Promise<void> {
  const at = rs.open;
  if (!at || rs.switching || !item || item.branch?.current) return;
  const p = dialog();
  const branch = item.branch;
  const body = {
    ...(item.create !== undefined ? { branch: item.create, create: true } : branch!.remote ? { branch: branch!.local, track: branch!.name } : { branch: branch!.name }),
    ...(movable().length && p.leave.checked && !p.leave.disabled ? { leave: true } : {}),
  };
  rs.switching = { at };
  rs.syncSaid = null;
  p.d.error();
  renderBranchList();
  redraw.all();
  try {
    const answer = await act(at, 'switch', body);
    rs.switching = null;
    if (rs.open !== at) return;
    p.d.close();
    const now = answer.info?.branch;
    if (rs.branchList?.at === at && rs.branchList.branches && now) rs.branchList.branches = rs.branchList.branches.map(b => ({ ...b, current: b.name === now || undefined }));
    branchesChanged(at);
    rs.syncSaid = { text: answer.said ?? 'Switched.' };
    afterSwitch(answer.info);
  } catch (e) {
    rs.switching = null;
    if (rs.open !== at) return;
    if (p.d.dialog.open) { p.d.error((e as Error).message); renderBranchList(); }
    else rs.syncSaid = { text: (e as Error).message, error: true };
    redraw.all();
    void redraw.status();
  }
}

/** Switch, from the Branches section: at once when nothing is in the way, else by the dialog. */
function switchFromList(branch: RepoBranch): void {
  if (!rs.status || movable().length || sessionsHere().length) return openBranches(branch);
  void switchBranch({ branch });
}

/** The copy is on another branch, or has its changes back: what was read from it is read again. */
function afterSwitch(info: Parameters<typeof sameInfo>[0]): void {
  sameInfo(info);
  rs.commits = null;
  rs.commitOpen = null;
  rs.commitSaid = null;
  rs.discardSaid = null;
  forgetDiffs();
  keepChoice();
  const dirs = [...rs.tree.keys()].filter(dir => dir === '' || rs.expanded.has(dir));
  rs.tree = new Map();
  redraw.all();
  for (const dir of dirs) void loadDir(dir);
  redraw.sections();
  void followFile();
}

export function branchesView(): Node[] {
  const device = deviceOf();
  if (!device) return [note('Its device is not connected.')];
  if (!can.switch()) return [note(`To see and switch branches here, update the app on ${device.name}.`)];
  const list = rs.branchList?.at === rs.open ? rs.branchList : null;
  const current = currentBranch();
  const able = !!device.connected && !rs.switching;
  const make = h('button', { type: 'button', textContent: 'New branch…', disabled: !able, title: current ? `Make a branch from ${current}, and switch to it` : 'Make a branch, and switch to it' });
  make.addEventListener('click', () => openBranches());
  const tools = h('div', { className: 'files-tools' }, make);
  if (list?.error) return [tools, note(list.error, true)];
  if (!list?.branches) return [tools, note('Reading the branches…')];
  if (!list.branches.length) return [tools, note('No branches yet.')];
  const busy = rs.switching?.at === rs.open;
  const ordered = [...list.branches.filter(b => b.current), ...list.branches.filter(b => !b.current)];
  const rows = ordered.map(branch => {
    const row = h('div', { className: 'row br-row', title: branch.subject ? `Last commit: ${branch.subject}` : '' },
      h('span', { className: 'br-name', textContent: branch.name }),
      branch.current ? mark('current', busy ? 'switching…' : 'checked out')
        : branch.remote ? mark('remote', 'on the remote', `Only on ${branch.remote}: Switch makes the branch ${branch.local} here, following it`) : null,
      branch.at ? h('span', { className: 'br-when', textContent: ago(branch.at, Date.now()) }) : null);
    if (branch.current) return h('li', {}, row);
    const title = branch.remote ? `Make the branch ${branch.local} here from ${branch.name}, following it, and switch to it` : `Switch to ${branch.name}`;
    const go = h('button', { type: 'button', className: 'br-switch', textContent: 'Switch', disabled: !able, title, attrs: { 'aria-label': title } });
    go.addEventListener('click', () => switchFromList(branch));
    return h('li', { className: 'with-copy' }, row, go);
  });
  return [tools, h('ul', { className: 'rows' }, ...rows), ...(list.truncated ? [note(`Only the first ${list.branches.length} branches are listed.`)] : [])];
}

// ---- Changes left on a branch -----------------------------------------------------------------

async function leftAction(what: 'restore' | 'discard-left', body: Record<string, unknown>, done: string): Promise<void> {
  const at = rs.open;
  if (!at || rs.switching) return;
  rs.switching = { at };
  rs.syncSaid = null;
  redraw.all();
  try {
    const answer = await act(at, what, body);
    rs.switching = null;
    if (rs.open !== at) return;
    rs.syncSaid = { text: answer.said ?? done };
    if (what === 'restore') return afterSwitch(answer.info);
  } catch (e) {
    rs.switching = null;
    if (rs.open !== at) return;
    rs.syncSaid = { text: (e as Error).message, error: true };
  }
  redraw.all();
  void redraw.status();
}

/** Changes left on the branch checked out, said above the changes, with buttons to bring them back or throw them away. */
export function leftView(changes: RepoChange[]): Node[] {
  const left = rs.status?.left;
  if (!left || !can.switch()) return [];
  const busy = rs.switching?.at === rs.open;
  const blocked = changes.some(c => !c.path.endsWith('/'));
  const online = !!deviceOf()?.connected;
  const back = h('button', { type: 'button', textContent: busy ? 'Bringing back…' : 'Bring them back', disabled: !!rs.switching || blocked || !online,
    title: blocked ? `Commit the changes here first, or switch to another branch leaving them on ${left.branch}` : 'Put them back in the files, as they were when you switched away' });
  back.addEventListener('click', () => void leftAction('restore', {}, 'They are back.'));
  const drop = deviceOf()?.discardLeft
    ? h('button', { type: 'button', className: 'left-drop', textContent: 'Discard them…', disabled: !!rs.switching || !online, title: 'Throw them away, without bringing them back' })
    : null;
  drop?.addEventListener('click', async () => {
    const at = rs.open;
    const text = `The changes to ${plural(left.files, 'file')} left on ${left.branch} ${ago(left.at, Date.now())} are thrown away on ${deviceName(at!.deviceId)}, without coming back. This cannot be undone. What is uncommitted here now is not touched.`;
    if (await choose('Discard the changes left here?', text, [{ value: 'discard', label: 'Discard them', className: 'danger' }]) !== 'discard' || rs.open !== at) return;
    await leftAction('discard-left', { id: left.id }, 'Discarded.');
  });
  return [h('div', { className: 'left-note' },
    h('span', { textContent: `Changes to ${plural(left.files, 'file')} were left on ${left.branch} ${ago(left.at, Date.now())}, and are set aside.` }), back, drop)];
}
