// Reading what git prints: status, commits, changed files and line counts. Every format is one git
// is asked for with NUL separators (-z, %x00), so a path with spaces, quotes or new lines in it
// reads as itself.
import { createHash } from 'node:crypto';
import type { RepoChange, RepoCommit } from '../../shared/protocol/index.ts';

// hash, author, date, subject, refs, parents; one record per commit.
export const COMMIT_FORMAT = '%H%x00%an%x00%aI%x00%s%x00%D%x00%P%x1e';
// ref, "*" for the one checked out, what it follows, its last commit's date and subject, and where a symbolic ref (origin/HEAD) points.
export const BRANCH_FORMAT = '%(refname)%00%(HEAD)%00%(upstream:short)%00%(committerdate:iso-strict)%00%(subject)%00%(symref)%1e';
// One file's change as `git apply` takes it back, whatever the device's git config says about diffs.
export const DIFF = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/'];
// A file named "*.ts" or "[1].md" is that file, not a pattern.
export const LITERAL = { GIT_LITERAL_PATHSPECS: '1' };

/**
 * Reads `git config --get-regexp` for the origin and user.email: "key value" lines, from the
 * system's config to the repository's own, so the last of each is the one git uses.
 */
export function parseConfig(output: string): { remote?: string; email?: string } {
  const found: { remote?: string; email?: string } = {};
  for (const line of output.split('\n')) {
    const space = line.indexOf(' ');
    if (space < 0) continue;
    const [key, value] = [line.slice(0, space).toLowerCase(), line.slice(space + 1).trim()];
    if (key === 'remote.origin.url') found.remote = value;
    else if (key === 'user.email') found.email = value || undefined;
  }
  return found;
}

export interface ParsedStatus {
  branch?: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
  changes: RepoChange[];
}

/** Reads `git status --porcelain=v2 --branch -z`. */
export function parseStatus(output: string): ParsedStatus {
  const status: ParsedStatus = { changes: [] };
  const tokens = output.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const fields = tokens[i]!.split(' ');
    // The path is last and may hold spaces itself.
    const path = (before: number) => fields.slice(before).join(' ');
    switch (fields[0]) {
      case '#':
        if (fields[1] === 'branch.head' && fields[2] !== '(detached)') status.branch = path(2);
        else if (fields[1] === 'branch.upstream') status.upstream = path(2);
        else if (fields[1] === 'branch.ab') {
          status.ahead = Math.abs(Number(fields[2])) || 0;
          status.behind = Math.abs(Number(fields[3])) || 0;
        }
        break;
      case '1': {
        const xy = fields[1] ?? '';
        status.changes.push({ path: path(8), kind: xy.includes('D') ? 'deleted' : xy.includes('A') ? 'added' : 'modified' });
        break;
      }
      // A rename or copy: the earlier path follows as its own entry.
      case '2': status.changes.push({ path: path(9), kind: 'renamed', from: tokens[++i] ?? '' }); break;
      case 'u': status.changes.push({ path: path(10), kind: 'conflict' }); break;
      case '?': status.changes.push({ path: path(1), kind: 'untracked' }); break;
    }
  }
  return status;
}

export function parseCommits(output: string): RepoCommit[] {
  const commits: RepoCommit[] = [];
  for (const record of output.split('\x1e')) {
    const [hash, author, at, subject, refs, parents] = record.replace(/^\s+/, '').split('\0');
    if (!hash || !at) continue;
    const names = (refs ?? '').split(', ').map(r => r.replace(/^HEAD -> /, '')).filter(r => r && r !== 'HEAD');
    commits.push({
      hash, author: author ?? '', at, subject: subject ?? '',
      ...(names.length ? { refs: names } : {}),
      ...((parents ?? '').trim().includes(' ') ? { merge: true } : {}),
    });
  }
  return commits;
}

/** Reads `--name-status -z`: a letter, then the path (two paths for a rename or copy). */
export function parseNameStatus(output: string): RepoChange[] {
  const changes: RepoChange[] = [];
  const tokens = output.split('\0');
  for (let i = 0; i + 1 < tokens.length; i++) {
    const letter = tokens[i]!.trim()[0];
    if (!letter) continue;
    if (letter === 'R' || letter === 'C') {
      const from = tokens[++i] ?? '';
      const path = tokens[++i] ?? '';
      changes.push(letter === 'R' ? { path, kind: 'renamed', from } : { path, kind: 'added' });
    } else {
      changes.push({ path: tokens[++i] ?? '', kind: letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : letter === 'U' ? 'conflict' : 'modified' });
    }
  }
  return changes;
}

export interface LineCounts {
  added?: number;
  removed?: number;
  binary?: boolean;
}

/**
 * Reads `--numstat -z`: lines added and removed, then the path; for a rename the path is empty and
 * the two paths follow. Not text: "-" for both counts.
 */
export function parseNumstat(output: string): Map<string, LineCounts> {
  const counts = new Map<string, LineCounts>();
  const tokens = output.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const found = tokens[i]!.replace(/^\n/, '').match(/^(-|\d+)\t(-|\d+)\t([\s\S]*)$/);
    if (!found) continue;
    let path = found[3]!;
    if (!path) { i += 2; path = tokens[i] ?? ''; } // the earlier path, then the one it has now
    if (path) counts.set(path, found[1] === '-' ? { binary: true } : { added: Number(found[1]), removed: Number(found[2]) });
  }
  return counts;
}

/** Identifies exact content: a file's, or a diff's. */
export const versionOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex').slice(0, 24);

/** The text, or undefined when the bytes are not text that would survive being edited and saved as UTF-8. */
export function textOf(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8000).includes(0)) return undefined;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return undefined; }
}
