// The Repos view: every git repository on every connected device, by company, with the copies of
// one repository on different devices together. For the copy open: its uncommitted changes (to
// commit whole or line by line, or discard), its branches, a comparison of two of them, its history
// and its files, in an editor that saves back to the device. Its address names the copy and what
// is shown in it: /repos?device=…&repo=…[&file=…|&change=…|&commit=…&diff=<hash>:<path>|&compare=a...b&cfile=…].
import type { DashboardMessage, RepoChange, RepoCopy, RepoGroup } from '../../../../src/shared/protocol/index.ts';
import { $ } from '../../lib/dom.ts';
import { pairOf } from '../../logic/repoboard.ts';
import { openNewSession } from '../../dialogs/newsession.ts';
import { ask, deviceName, groupOf, keyAt, place, redraw, rs } from './state.ts';
import { buildLayout } from './layout.ts';
import { listHooks, loadBoard, renderList, wireList } from './list.ts';
import { renderHead, wireHead } from './head.ts';
import { forgetNav, loadSections, loadStatus, renderNav, showSection, wireNav } from './nav.ts';
import { renderCommit, restoreChoice, wireCommit } from './commit.ts';
import { loadDiff, openChange, renderDiff, wireDiff } from './diffview.ts';
import { closeFile, followFile, leaveFile, openCommitFile, openCompareFile, openFile, renderFile, showFile, wireEditor } from './editor.ts';
import { openBranches } from './branches.ts';
import { loadCompare } from './compare.ts';
import { toggleCommit } from './history.ts';
import { reveal } from './files.ts';
import { wireChanges } from './changes.ts';
import { wireFind } from './find.ts';
import { copyPath } from './rows.ts';

/** Where an address leads in the view. */
interface To { deviceId?: string; path?: string; file?: string; change?: string; commit?: string; diff?: string; compare?: string; cfile?: string }

function renderAll(): void {
  renderList();
  renderHead();
  renderNav();
  renderCommit();
  redraw.address();
}

/** Makes a copy the one looked at, with nothing known about it yet but what was chosen there before. */
function enter(key: string | undefined, deviceId: string, path: string): void {
  rs.open = { key, deviceId, path };
  Object.assign(rs, {
    status: null, statusError: '', commits: null, moreCommits: false, logError: '', commitOpen: null, comparing: null, compared: null,
    compareLists: new Set(), tree: new Map(), expanded: new Set(), here: '', diffs: new Map(), commitSaid: null, syncSaid: null, discardSaid: null, wanted: null,
  });
  restoreChoice(deviceId, path);
  forgetNav();
  closeFile();
  void loadStatus();
}

async function openRepo(group: RepoGroup, copy: RepoCopy): Promise<void> {
  if (!(rs.open && rs.open.deviceId === copy.deviceId && rs.open.path === copy.path)) {
    if (!(await leaveFile())) return;
    enter(group.key, copy.deviceId, copy.path);
    loadSections();
  }
  $('repos').classList.add('at-repo');
  $('repos').classList.remove('at-file');
  renderAll();
  redraw.address(true);
}

/** The uncommitted change to a file an address named; with no change left, the file as it is. */
async function showChange(path: string): Promise<void> {
  const at = rs.open!;
  let change: RepoChange | undefined = { path, kind: 'modified' };
  try { change = (await ask(at, 'status')).changes?.find(c => c.path === path); } catch { /* the file says what is wrong when it is read */ }
  if (rs.open !== at || rs.wanted !== `change:${path}`) return;
  return change ? openChange(change, false) : openFile(path, false);
}

/** What a commit did to a file, named by an address as <hash>:<path>. */
async function showCommitFile(diff: string): Promise<void> {
  const at = rs.open!;
  const hash = diff.slice(0, diff.indexOf(':'));
  const path = diff.slice(hash.length + 1);
  let change: RepoChange | undefined;
  try { change = (await ask(at, 'commit', { hash })).changes?.find(c => c.path === path); } catch { /* said when read */ }
  if (rs.open !== at || rs.wanted !== `commit:${diff}`) return;
  return openCommitFile(hash, change ?? { path, kind: 'modified' }, false);
}

async function showCompareFile(pairText: string, path: string): Promise<void> {
  const at = rs.open!;
  const id = `compare:${pairText}:${path}`;
  const result = await loadCompare();
  if (rs.open !== at || rs.wanted !== id) return;
  if (!result) {
    const why = rs.compared?.at === at && rs.compared.error ? rs.compared.error : 'The branches could not be compared.';
    return showFile({ id, path, title: path, load: async () => { throw new Error(why); } }, false, false);
  }
  return openCompareFile(result, result.files.find(f => f.path === path) ?? { path, kind: 'modified' }, false);
}

/** Goes where an address says. Resolves to false when it stayed, because unsaved edits are kept. */
async function go(to: To): Promise<boolean> {
  const there = !!to.deviceId && !!to.path;
  const pair = pairOf(to.compare);
  const id = !there ? null : to.file ? `file:${to.file}` : to.change ? `change:${to.change}`
    : pair && to.cfile ? `compare:${to.compare}:${to.cfile}` : to.diff && to.diff.indexOf(':') > 0 ? `commit:${to.diff}` : null;
  const same = there && !!rs.open && rs.open.deviceId === to.deviceId && rs.open.path === to.path;
  if (!(same && (rs.shown?.id ?? rs.wanted) === id) && !(await leaveFile())) return false;
  if (!there) {
    rs.open = null;
    rs.wanted = null;
    closeFile();
    $('repos').classList.remove('at-repo', 'at-file');
    renderAll();
    return true;
  }
  if (!same) enter(keyAt(to.deviceId!, to.path!), to.deviceId!, to.path!);
  if (pair && !(rs.comparing?.at === rs.open && rs.comparing.base === pair.base && rs.comparing.head === pair.head)) rs.comparing = { at: rs.open!, ...pair, chosen: true };
  const section = pair ? 'compare' : to.commit || to.diff ? 'history' : to.file ? 'files' : to.change ? 'changes' : null;
  if (section) showSection(section);
  if ((to.commit ?? null) !== (rs.commitOpen?.hash ?? null)) {
    rs.commitOpen = null;
    if (to.commit) void toggleCommit(to.commit);
  }
  loadSections();
  $('repos').classList.add('at-repo');
  $('repos').classList.toggle('at-file', !!id);
  if (to.file) reveal(to.file);
  if (rs.shown && rs.shown.id !== id) closeFile();
  if (!id) rs.wanted = null;
  else if (rs.shown?.id !== id) {
    rs.wanted = id;
    if (to.file) void openFile(to.file, false);
    else if (to.change) void showChange(to.change);
    else if (id.startsWith('compare:')) void showCompareFile(to.compare!, to.cfile!);
    else void showCommitFile(to.diff!);
  }
  renderAll();
  return true;
}

let built = false;
function build(): void {
  if (built) return;
  built = true;
  buildLayout();
  Object.assign(redraw, {
    all: renderAll, list: renderList, head: renderHead, nav: renderNav, commit: renderCommit, file: renderFile, diff: renderDiff,
    status: loadStatus, sections: loadSections, board: loadBoard,
  });
  listHooks.openCopy = (group, copy) => void openRepo(group, copy);
  wireList();
  wireHead(() => openBranches(), () => { if (rs.open) openNewSession(rs.open.deviceId, undefined, rs.open.path); });
  wireNav();
  wireCommit();
  wireDiff();
  wireEditor();
  wireChanges();
  wireFind();
  $('r-back').addEventListener('click', () => $('repos').classList.remove('at-repo', 'at-file'));
  $('r-file-back').addEventListener('click', () => $('repos').classList.remove('at-file'));
  $('r-copy-path').addEventListener('click', () => { if (rs.shown?.path && rs.open) void copyPath(rs.shown.path, $<HTMLButtonElement>('r-copy-path')); });
  // While the view is in front: the open copy's changes every few seconds (sessions work in it), and every device's list once a minute.
  setInterval(() => {
    if (!rs.visible || document.visibilityState !== 'visible') return;
    if (rs.open) { void loadStatus(); void followFile(); }
    if (Date.now() - rs.boardAt > 60_000) void loadBoard();
  }, 10_000);
  document.addEventListener('visibilitychange', () => {
    if (!rs.visible || document.visibilityState !== 'visible' || !rs.open) return;
    void loadStatus();
    void followFile();
  });
}

/** The address's parts, as go takes them. */
const toOf = (params: URLSearchParams): To => {
  const get = (name: string) => params.get(name) ?? undefined;
  return { deviceId: get('device'), path: get('repo'), file: get('file'), change: get('change'), commit: get('commit'), diff: get('diff'), compare: get('compare'), cfile: get('cfile') };
};

export const reposView = {
  /** Shown: at the copy (and file) the address names, or where it was. */
  show(params: URLSearchParams, setAddress: (step?: boolean) => void): void {
    build();
    redraw.address = setAddress;
    rs.visible = true;
    if (!rs.board || Date.now() - rs.boardAt > 30_000) void loadBoard();
    if (params.has('device')) void go(toOf(params));
    else {
      if (rs.open) { void loadStatus(); void followFile(); }
      renderAll();
    }
  },
  hide(): void { rs.visible = false; },
  /** Back or Forward in the browser, to an address of this view. */
  goTo: (params: URLSearchParams): Promise<boolean> => go(toOf(params)),
  address(): string {
    if (!rs.open) return '/repos';
    const id = rs.shown?.id ?? rs.wanted ?? '';
    const kind = id.slice(0, Math.max(id.indexOf(':'), 0));
    const rest = id.slice(kind.length + 1);
    const pairText = kind === 'compare' ? rest.slice(0, rest.indexOf(':'))
      : rs.comparing?.at === rs.open && rs.comparing.chosen && $('rs-compare').classList.contains('open') ? `${rs.comparing.base}...${rs.comparing.head}` : '';
    return place(rs.open, {
      compare: pairText, commit: rs.commitOpen?.hash,
      file: kind === 'file' ? rest : '', change: kind === 'change' ? rest : '', diff: kind === 'commit' ? rest : '',
      cfile: kind === 'compare' ? rest.slice(rest.indexOf(':') + 1) : '',
    });
  },
  title(): string {
    if (!rs.open) return 'Repos';
    const name = groupOf()?.name ?? rs.open.path.split(/[\\/]/).filter(Boolean).pop() ?? rs.open.path;
    return `${rs.shown ? `${rs.shown.path.split('/').pop()} · ` : ''}${name} on ${deviceName(rs.open.deviceId)}`;
  },
  /** Devices came, went or were renamed. */
  devicesChanged(): void {
    if (!rs.visible || !built) return;
    renderList();
    renderHead();
    renderNav();
    renderFile();
  },
  /** From the manager: a file changed on a device, its repositories changed, or the companies did. */
  message(message: DashboardMessage): void {
    if (message.type === 'work') {
      // The companies and projects the list is grouped by, and the repository is filed in.
      const structure = (w: typeof rs.work) => JSON.stringify(w ? [w.companies, w.projects] : null);
      if (structure(rs.work) === structure(message.work as typeof rs.work)) return;
      rs.work = message.work as typeof rs.work;
      if (built && rs.visible) { renderList(); renderHead(); }
      return;
    }
    if (!built) return;
    if (message.type === 'reposChanged') {
      if (rs.visible) void loadBoard();
      return;
    }
    if (message.type !== 'fileChanged') return;
    const { deviceId, path, file } = message;
    const shown = rs.shown;
    if (shown?.diff && shown.path === file && rs.open?.deviceId === deviceId && rs.open.path === path) {
      void loadDiff(file, true, true);
      return void loadStatus();
    }
    if (!shown?.editor || shown.deviceId !== deviceId || shown.repo !== path || shown.path !== file) return;
    void followFile();
    if (rs.open?.deviceId === deviceId && rs.open.path === path) void loadStatus();
  },
};
