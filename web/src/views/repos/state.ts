// What the Repos view knows and shows, shared by its parts: the list of repositories, the copy open
// (its status, history, files and branches), the file or change on show, and what is chosen for
// the next commit. The parts redraw each other through `redraw`, which index.ts fills in, so they
// need not import each other.
import type {
  DeviceView, RepoAnswer, RepoBoard, RepoBranch, RepoChange, RepoCommit, RepoCompare, RepoCopy, RepoDiff, RepoEntry, RepoFile, RepoGroup, Work,
} from '../../../../src/shared/protocol/index.ts';
import { api, path as apiPath } from '../../lib/api.ts';
import { h } from '../../lib/dom.ts';
import type { LinePick } from '../../logic/repodiff.ts';
import type { BranchPair } from '../../logic/repoboard.ts';
import { repoAddress } from '../../logic/repoboard.ts';
import { deviceById } from '../../app/state.ts';

/** The copy of a repository being looked at: which repository (once the list says), the device, and its folder there. */
export interface OpenCopy { key?: string; deviceId: string; path: string }

export type CommitOpen = { hash: string; loading: true } | { hash: string; error: string } | { hash: string; message: string; changes: RepoChange[]; truncated?: boolean };
export type Listing = { entries: RepoEntry[]; truncated?: boolean } | { error: string };
export type DiffRead = RepoDiff | { loading: true } | { error: string };
export interface BranchRead { at: OpenCopy; branches?: RepoBranch[]; truncated?: boolean; defaultBranch?: string; error?: string; reading?: boolean; stale?: boolean }
export interface Compared extends BranchPair { at: OpenCopy; loading?: boolean; promise?: Promise<RepoCompare | null>; result?: RepoCompare; error?: string; stale?: boolean }
export interface Said { text: string; error?: boolean; path?: string }

/** What a file view shows: the file itself, or two sides of it (a commit's, a comparison's). */
export interface FileSpec {
  id: string;
  path: string;
  title: string;
  /** Read-only, with this said about the two sides. */
  fixed?: string;
  load: () => Promise<{ now: RepoFile; before?: RepoFile }>;
}

/** The file or change on show, and the editor showing it. */
export interface Shown {
  id: string;
  path: string;
  title: string;
  /** An uncommitted change, shown as its lines to choose from (not in the editor). */
  diff?: boolean;
  spec?: FileSpec;
  loading?: boolean;
  failed?: boolean;
  note?: string;
  error?: boolean;
  // With the editor:
  editor?: MonacoEditor;
  model?: MonacoModel;
  before?: MonacoModel;
  readOnly?: boolean;
  deviceId?: string;
  repo?: string;
  version?: string;
  savedAt?: number;
  dirty?: boolean;
  behind?: boolean;
  saving?: boolean;
  said?: string;
  saidError?: boolean;
  about?: string;
  following?: boolean;
  again?: boolean;
}

// The editor (Monaco) is loaded by the page at run time; these are the few parts of it used here.
export interface MonacoModel {
  getValue(): string;
  setValue(text: string): void;
  getAlternativeVersionId(): number;
  onDidChangeContent(listener: () => void): unknown;
  dispose(): void;
}
export interface MonacoCodeEditor {
  saveViewState(): unknown;
  restoreViewState(state: unknown): void;
  focus(): void;
  addCommand(keys: number, run: () => void): unknown;
}
export interface MonacoEditor extends Partial<MonacoCodeEditor> {
  dispose(): void;
  getModifiedEditor?(): MonacoCodeEditor;
}

export const rs = {
  visible: false,
  board: null as RepoBoard | null,
  boardAt: 0,
  boardBusy: false,
  boardError: '',
  /** The owner's companies and projects, for grouping the list and filing a repository. */
  work: null as Work | null,
  open: null as OpenCopy | null,
  status: null as RepoAnswer | null,
  statusError: '',
  statusBusy: false,
  commits: null as RepoCommit[] | null,
  moreCommits: false,
  logBusy: false,
  logError: '',
  commitOpen: null as CommitOpen | null,
  tree: new Map<string, Listing>(),
  expanded: new Set<string>(),
  /** Where something new goes unless another folder is typed. */
  here: '',
  shown: null as Shown | null,
  /** The id of what an address named, until it is the one shown. */
  wanted: null as string | null,
  /** The latest file asked for; answers to earlier ones are dropped. */
  ticket: 0,
  picks: new Map<string, LinePick>(),
  diffs: new Map<string, DiffRead>(),
  committing: false,
  drafting: false,
  commitSaid: null as Said | null,
  focusPick: null as string | null,
  syncing: null as { at: OpenCopy; what: 'fetch' | 'pull' | 'push' } | null,
  syncSaid: null as Said | null,
  switching: null as { at: OpenCopy } | null,
  discarding: false,
  discardSaid: null as Said | null,
  branchList: null as BranchRead | null,
  comparing: null as (BranchPair & { at: OpenCopy; chosen: boolean }) | null,
  compared: null as Compared | null,
  compareLists: new Set<string>(),
  compareRead: 0,
};

/** Filled in by index.ts: each part redraws, or reads again, through these. */
export const redraw = {
  all: (): void => {},
  list: (): void => {},
  head: (): void => {},
  nav: (): void => {},
  commit: (): void => {},
  file: (): void => {},
  diff: (): void => {},
  address: (_step = false): void => {},
  status: (): Promise<void> => Promise.resolve(),
  sections: (): void => {},
  board: (_fresh = false): Promise<void> => Promise.resolve(),
};

/** Asks the device something about a copy (only what reads). */
export function ask(copy: { deviceId: string; path: string }, what: string, params: Record<string, string | number | undefined> = {}): Promise<RepoAnswer> {
  const query = new URLSearchParams({ path: copy.path, what });
  for (const [name, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(name, String(value));
  return api<RepoAnswer>('GET', `${apiPath`/api/devices/${copy.deviceId}/repo`}?${query}`);
}

/** Has the device do something to a copy (commit, push, switch…). */
export const act = <T = RepoAnswer>(copy: { deviceId: string; path: string }, action: string, body: Record<string, unknown> = {}, method = 'POST'): Promise<T> =>
  api<T>(method, apiPath`/api/devices/${copy.deviceId}/repo` + (action ? `/${action}` : ''), { path: copy.path, ...body });

export const deviceName = (id: string): string => deviceById(id)?.name ?? 'a device';
export const deviceOf = (): DeviceView | undefined => (rs.open ? deviceById(rs.open.deviceId) : undefined);
export const allGroups = (): RepoGroup[] => rs.board?.companies.flatMap(c => c.repos) ?? [];
export const groupOf = (): RepoGroup | undefined => (rs.open ? allGroups().find(g => g.key === rs.open!.key) : undefined);
export const keyAt = (deviceId: string, path: string): string | undefined =>
  allGroups().find(g => g.copies.some(c => c.deviceId === deviceId && c.path === path))?.key;
export const copyOf = (): RepoCopy | undefined => (rs.open ? groupOf()?.copies.find(c => c.deviceId === rs.open!.deviceId && c.path === rs.open!.path) : undefined);
export const repoName = (): string => groupOf()?.name ?? rs.open?.path.split(/[\\/]/).filter(Boolean).pop() ?? 'the repository';
export const windowsDevice = (): boolean => deviceOf()?.platform === 'win32';

/** The address of a copy, and of what is looked at in it. */
export const place = (copy: { deviceId: string; path: string } | null, more: Record<string, string | undefined> = {}): string => repoAddress(copy, more);

export const note = (text: string, isError = false): HTMLParagraphElement => h('p', { className: `nav-note${isError ? ' error' : ''}`, textContent: text });
export const mark = (kind: string, text: string, title = ''): HTMLSpanElement => h('span', { className: `mark ${kind}`, textContent: text, title });

/** A plain click goes there in this page; with a key held (or the middle button) the browser opens a tab as usual. */
export function leads<A extends HTMLAnchorElement>(a: A, href: string, go: () => unknown): A {
  a.href = href;
  a.addEventListener('click', event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void go();
  });
  return a;
}

/** The fields of a copy's info the list on the left shows too: kept the same in both. */
export function sameInfo(info: RepoAnswer['info']): void {
  if (!info) return;
  if (rs.status) rs.status = { ...rs.status, info };
  const copy = copyOf();
  if (copy) Object.assign(copy, { branch: info.branch, upstream: info.upstream, ahead: info.ahead, behind: info.behind, changed: info.changed, lastCommit: info.lastCommit, error: info.error });
}

/** The device can do these from here (its worker is new enough). */
export const can = {
  commit: (): boolean => !!deviceOf()?.commits,
  discard: (): boolean => !!deviceOf()?.discardChanges,
  switch: (): boolean => !!deviceOf()?.switchBranches,
  compare: (): boolean => !!deviceOf()?.compareBranches,
  create: (): boolean => !!deviceOf()?.createFiles && !!deviceOf()?.connected,
};

/** What was read of a copy's branches is out of date: read again where they are on show (a comparison of them too). */
export function branchesChanged(at: OpenCopy): void {
  if (rs.branchList?.at === at) rs.branchList.stale = true;
  if (rs.compared?.at === at) rs.compared.stale = true;
}
