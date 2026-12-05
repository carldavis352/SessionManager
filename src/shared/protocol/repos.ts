// Git repositories on devices: what the Repos view asks a worker, and what comes back.
import type { ProviderName } from './sessions.ts';

/** A git repository on a device, inside one of its approved folders. */
export interface RepoInfo {
  path: string;
  name: string;
  /** The folders between the approved folder and the repository ("acme"), when it is not directly inside. */
  group?: string;
  /** Where it is pushed to (origin), without any sign-in details. */
  remote?: string;
  /** Absent when no branch is checked out. */
  branch?: string;
  upstream?: string;
  /** Commits here that the upstream branch does not have, and the other way round. */
  ahead?: number;
  behind?: number;
  /** Files with uncommitted changes, new files included. */
  changed: number;
  lastCommit?: RepoCommit;
  /** The email commits here are made with (git's `user.email`); absent when none is set. */
  email?: string;
  /** git could not read it; the other fields are then empty. */
  error?: string;
  /**
   * Its own git config names programs git would run (filters, an ssh command, hooks…): nothing is
   * done in it, and nothing else is said of it, until the owner trusts it (`trust` with this id).
   */
  untrusted?: { id: string; keys: string[] };
}

export interface RepoCommit {
  hash: string;
  subject: string;
  author: string;
  at: string;
  /** Branches and tags that point at it. */
  refs?: string[];
  /** Not on the branch it is pushed to yet. */
  local?: boolean;
  merge?: boolean;
}

/** A branch of a repository, or one on a remote that has no local branch of the same name. */
export interface RepoBranch {
  /** As git names it: "main", or "origin/feature" for one on a remote. */
  name: string;
  /** On a remote ("origin"): switching to it makes a local branch of the same name (`local`) that follows it. */
  remote?: string;
  local?: string;
  /** The one checked out. */
  current?: boolean;
  /** The branch on a remote it follows. */
  upstream?: string;
  /** Its last commit: when it was made, and its first line. */
  at?: string;
  subject?: string;
}

export type RepoChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict';

export interface RepoChange {
  /** Below the repository, with forward slashes. */
  path: string;
  kind: RepoChangeKind;
  /** For a renamed file: its earlier path. */
  from?: string;
}

export interface RepoEntry {
  name: string;
  folder?: boolean;
  /** git ignores it (build output, dependencies). */
  ignored?: boolean;
}

/** A file's text, or why there is none to show. */
export interface RepoFile {
  path: string;
  text?: string;
  /** Identifies this exact content, so a save can tell whether the file changed meanwhile. */
  version?: string;
  /** Not there (in that commit, or on disk). */
  missing?: boolean;
  /** Not text, or not text that can be edited safely (not UTF-8). */
  binary?: boolean;
  tooBig?: boolean;
  /** With tooBig: the largest file the device opens, in bytes. */
  limit?: number;
  /** A save was refused because the file changed since `version`; nothing was written. */
  conflict?: boolean;
  /** A new file was not made, because there is one of that name already; nothing was written. */
  exists?: boolean;
}

export interface RepoDiffLine {
  /** Unchanged, added or removed. */
  kind: ' ' | '+' | '-';
  text: string;
  /** Its number in the last commit, and in the file now. */
  old?: number;
  new?: number;
  /** The file ends here without a line break. */
  noNewline?: boolean;
}

export interface RepoHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** What git says the hunk is in (a function's first line, say). */
  section?: string;
  lines: RepoDiffLine[];
}

/** One file's uncommitted change against the last commit, to choose lines from. */
export interface RepoDiff {
  path: string;
  /** Identifies this exact change: chosen lines are refused once the file has changed from it. */
  id: string;
  /** Empty when it is not text, or too large to show line by line. */
  hunks: RepoHunk[];
  /** Why it can only go into a commit whole (deleted, renamed, not text…). */
  whole?: string;
}

/** A file to commit: all of its change, or only some lines of it. */
export interface RepoPick {
  path: string;
  /** For a renamed file: where it was, which goes into the commit too. */
  from?: string;
  /** Only these lines of its diff, counted across the hunks from 0, unchanged lines included. */
  lines?: number[];
  /** The diff (`RepoDiff.id`) the lines were chosen from. */
  diff?: string;
}

export type RepoAsk =
  /** The branch, and every file with uncommitted changes. */
  | { what: 'status' }
  | { what: 'log'; limit?: number; skip?: number }
  /** A commit's full message and the files it changed. */
  | { what: 'commit'; hash: string }
  /** What is in a folder of the repository (its top folder when dir is absent). */
  | { what: 'list'; dir?: string }
  /**
   * rev: a commit, its parent ("abc1234^") or "HEAD"; absent for the file on disk. watch: the file
   * is open in a page, so say when it changes on disk (`fileChanged`) for the next half minute.
   */
  | { what: 'read'; file: string; rev?: string; watch?: boolean }
  /** version: what `read` returned; refused if the file is no longer that. Absent: write regardless. */
  | { what: 'write'; file: string; text: string; version?: string }
  /**
   * A new folder, or a new file: empty, or `data` (base64, up to MAX_UPLOAD_BYTES). Missing parent
   * folders are made. An existing file is left as it is (`exists`) unless `replace`.
   */
  | { what: 'create'; file: string; folder?: boolean; data?: string; replace?: boolean }
  /** One file's uncommitted change, to choose lines from. watch: as for `read`. */
  | { what: 'diff'; file: string; watch?: boolean }
  /** Every file in the repository, committed or new (not ignored), to find one by name. */
  | { what: 'files' }
  /** Commits what was chosen and only that; anything else staged is neither committed nor lost. */
  | { what: 'newCommit'; message: string; files: RepoPick[] }
  /** A commit message for what was chosen, written by an AI CLI on the device. */
  | { what: 'draft'; cli: ProviderName; files: RepoPick[] }
  /** Puts files (or some lines) back as in the last commit; a new file is deleted. */
  | { what: 'discard'; files: RepoPick[] }
  /** With the remote, using the device's own git sign-in. Pull only without a merge; push never forced. */
  | { what: 'fetch' | 'pull' | 'push' }
  /** Its branches, newest commit first, and remote branches it has no local branch of the same name for. */
  | { what: 'branches' }
  /** What `head` has that `base` does not, as a pull request shows it. */
  | { what: 'compare'; base: string; head: string }
  /**
   * Checks out another branch. track: a remote branch to make `branch` from. create: a new branch
   * here. leave: set uncommitted changes aside on the branch they were made on (git's stash).
   */
  | { what: 'switch'; branch: string; track?: string; create?: boolean; leave?: boolean }
  /** Brings back the changes left on the branch checked out, when nothing else is uncommitted. */
  | { what: 'restore' }
  /** Throws away the changes left on the branch checked out, while they are still the ones `id` names. */
  | { what: 'dropLeft'; id: string }
  /**
   * Sets `email` in the repository's own git config. `email: null` takes it back where it is still
   * `was`: to `back`, or to none so git uses the account's again.
   */
  | { what: 'commitEmail'; email: string | null; was?: string; back?: string }
  /** The owner trusts the settings in the repository's own config that `untrusted.id` names. */
  | { what: 'trust'; id: string };

export type RepoAskKind = RepoAsk['what'];

/**
 * What an email address for commits has to look like: name@domain.tld, at most 254 characters,
 * nothing git or a shell would take apart, no control characters, and never an option (-x).
 */
export const COMMIT_EMAIL = /^(?!-)(?=[^]{3,254}$)[^\s\x00-\x1f\x7f@<>"'`\\]+@[^\s\x00-\x1f\x7f@<>"'`\\]+\.[^\s\x00-\x1f\x7f@<>"'`\\.]{2,}$/;

/**
 * An email a repository's own git config may hold, as people write them (alex@localhost,
 * o'brien@example.com): what the manager puts back when it takes a company's email out again. At
 * most 254 characters, no spaces, control characters or angle brackets, and never an option (-x).
 */
export const GIT_EMAIL = /^(?!-)[^\s\x00-\x1f\x7f<>]{1,254}$/;

/** Uncommitted changes left on a branch when another was switched to, kept in git's stash. */
export interface RepoLeft {
  /** Which lot they are (the stash's commit). */
  id: string;
  branch: string;
  /** When they were left. */
  at: string;
  files: number;
}

/** A file one branch changed since it split from another, with the lines it added and removed. */
export interface RepoCompareFile extends RepoChange {
  added?: number;
  removed?: number;
  /** Not text: git counts no lines. */
  binary?: boolean;
}

/** What one branch (`head`) has that another (`base`) does not. */
export interface RepoCompare {
  base: string;
  head: string;
  /** The commits the two point at, and where head split from base (none without shared history). */
  baseTip: string;
  headTip: string;
  mergeBase?: string;
  /** Commits on head that base does not have, and on base that head does not have. */
  ahead: number;
  behind: number;
  /** Those commits, newest first: the first MAX_COMPARE_COMMITS of each. */
  commits: RepoCommit[];
  behindCommits: RepoCommit[];
  files: RepoCompareFile[];
  /** More files changed than are listed. */
  truncated?: boolean;
}

/** The most commits listed for each side of a comparison. */
export const MAX_COMPARE_COMMITS = 250;
/** The largest file that can be uploaded into a repository from the page. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** The largest file that is opened in the editor, and saved from it. */
export const MAX_TEXT_BYTES = 10 * 1024 * 1024;

export interface RepoAnswer {
  info?: RepoInfo;
  changes?: RepoChange[];
  commits?: RepoCommit[];
  /** A commit's full message, or one written for what is about to be committed (`draft`). */
  message?: string;
  diff?: RepoDiff;
  /** The commit `newCommit` made. */
  committed?: RepoCommit;
  /** The files `discard` put back. */
  discarded?: string[];
  /** What a fetch, pull, push or switch did, in a sentence. */
  said?: string;
  branches?: RepoBranch[];
  /** With `branches`: the one the remote's HEAD names. */
  defaultBranch?: string;
  compare?: RepoCompare;
  /** With `status`: changes left on the branch checked out, to bring back. */
  left?: RepoLeft;
  /** Every file's path below the repository (`files`), with forward slashes. */
  paths?: string[];
  entries?: RepoEntry[];
  file?: RepoFile;
  /** There was more than is listed. */
  truncated?: boolean;
  /** With `commitEmail`: the email commits are made with there now. */
  email?: string;
  /** With `commitEmail`: it was written into the repository's own config, over `emailBefore`. */
  emailSet?: boolean;
  emailBefore?: string;
}

/** One repository as it is on one device. */
export interface RepoCopy extends RepoInfo {
  deviceId: string;
  /** Set by the manager: the owner gave it an email of its own, over its company's, which is left as it is. */
  ownEmail?: boolean;
}

/** The same repository (same origin) across the devices that have it. */
export interface RepoGroup {
  /** Its origin, normalized; for a repository without one, its device and path. */
  key: string;
  name: string;
  copies: RepoCopy[];
}

/** Every repository on every connected device, by company. */
export interface RepoBoard {
  /** The owner's companies with their repositories, then (without an id) "Other": those in no company. */
  companies: { id?: string; name: string; repos: RepoGroup[] }[];
  /** Devices that were asked, and what went wrong for those that could not answer. */
  devices: { deviceId: string; error?: string }[];
}
