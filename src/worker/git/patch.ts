// One file's uncommitted change as git shows it, in hunks whose lines can be chosen one by one,
// and the patch made of the lines that were chosen: what GitHub Desktop does when only some of a
// file's lines go into a commit. Lines are counted across the hunks in order, starting at 0,
// context lines included, which is how the page names the ones it chose.
import type { RepoHunk } from '../../shared/protocol/index.ts';

export interface ParsedDiff {
  /** The lines before the first hunk (diff --git, new file mode, --- and +++), as git wrote them. */
  head: string[];
  hunks: RepoHunk[];
  /** Why only the whole file can be committed, when that is so. */
  whole?: string;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** Reads the `git diff` of one file. */
export function parseDiff(text: string): ParsedDiff {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const head: string[] = [];
  const hunks: RepoHunk[] = [];
  let hunk: RepoHunk | undefined;
  let oldNo = 0;
  let newNo = 0;
  for (const line of lines) {
    const start = HUNK.exec(line);
    if (start) {
      hunk = {
        oldStart: Number(start[1]), oldLines: start[2] === undefined ? 1 : Number(start[2]),
        newStart: Number(start[3]), newLines: start[4] === undefined ? 1 : Number(start[4]),
        ...(start[5] ? { section: start[5] } : {}), lines: [],
      };
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
      hunks.push(hunk);
    } else if (!hunk) {
      head.push(line);
    } else if (line.startsWith('\\')) {
      // "\ No newline at end of file": about the line before it.
      const last = hunk.lines.at(-1);
      if (last) last.noNewline = true;
    } else if (line.startsWith('+')) {
      hunk.lines.push({ kind: '+', text: line.slice(1), new: newNo++ });
    } else if (line.startsWith('-')) {
      hunk.lines.push({ kind: '-', text: line.slice(1), old: oldNo++ });
    } else {
      // An unchanged line; with diff.suppressBlankEmpty an empty one comes without its space.
      hunk.lines.push({ kind: ' ', text: line.slice(1), old: oldNo++, new: newNo++ });
    }
  }
  const has = (pattern: RegExp) => head.some(line => pattern.test(line));
  const whole = has(/^Binary files |^GIT binary patch/) ? 'it is not text'
    : has(/^deleted file mode/) ? 'it is deleted'
      : has(/^(rename|copy) from /) ? 'it is renamed'
        : has(/ 160000$/) ? 'it is a submodule'
          : has(/ 120000$/) ? 'it is a link'
            : has(/^old mode /) ? 'its permissions changed too'
              : !hunks.length ? 'it has no lines that changed'
                : undefined;
  return { head, hunks, ...(whole ? { whole } : {}) };
}

/**
 * The patch that makes only the chosen lines' changes, against the same starting point as the
 * diff: a new line not chosen is left out, a removed line not chosen stays. Undefined when none of
 * the chosen lines change anything.
 */
export function choosePatch(diff: ParsedDiff, chosen: ReadonlySet<number>): string | undefined {
  // Not the blob ids: the file the patch makes is not the one they name.
  const out = diff.head.filter(line => !line.startsWith('index '));
  let index = 0;
  let shift = 0;
  let any = false;
  for (const hunk of diff.hunks) {
    const body: string[] = [];
    let oldCount = 0;
    let newCount = 0;
    let picked = false;
    for (const line of hunk.lines) {
      let kind: string = line.kind;
      if (kind !== ' ' && !chosen.has(index)) {
        kind = kind === '-' ? ' ' : '';
      } else if (kind !== ' ') {
        picked = true;
      }
      index++;
      if (!kind) continue;
      body.push(kind + line.text);
      if (line.noNewline) body.push('\\ No newline at end of file');
      if (kind !== '+') oldCount++;
      if (kind !== '-') newCount++;
    }
    if (!picked) continue;
    // Where the hunk lands now that earlier ones may add or remove fewer lines than git's did.
    const newStart = hunk.oldStart + shift + (oldCount === 0 ? 1 : newCount === 0 ? -1 : 0);
    out.push(`@@ -${hunk.oldStart},${oldCount} +${Math.max(newStart, 0)},${newCount} @@`, ...body);
    shift += newCount - oldCount;
    any = true;
  }
  return any ? `${out.join('\n')}\n` : undefined;
}

/**
 * The patch that, applied in reverse (`git apply -R`) to the file as it is now, takes back only the
 * chosen lines' changes: a new line chosen goes, a removed line chosen comes back, and the rest of
 * the change stays. Undefined when none of the chosen lines change anything.
 */
export function discardPatch(diff: ParsedDiff, chosen: ReadonlySet<number>): string | undefined {
  // A new file stays, with fewer lines: the patch changes it, rather than making it from nothing.
  const to = diff.head.find(line => line.startsWith('+++ '));
  const out = diff.head.filter(line => !line.startsWith('index ') && !line.startsWith('new file mode '))
    .map(line => (line === '--- /dev/null' && to ? to.replace(/^\+\+\+ ("?)b\//, '--- $1a/') : line));
  let index = 0;
  let shift = 0;
  let any = false;
  for (const hunk of diff.hunks) {
    const body: string[] = [];
    let oldCount = 0;
    let newCount = 0;
    let picked = false;
    for (const line of hunk.lines) {
      let kind: string = line.kind;
      // Not chosen: a new line stays where it is now, a removed one stays away.
      if (kind !== ' ' && !chosen.has(index)) {
        kind = kind === '+' ? ' ' : '';
      } else if (kind !== ' ') {
        picked = true;
      }
      index++;
      if (!kind) continue;
      body.push(kind + line.text);
      if (line.noNewline) body.push('\\ No newline at end of file');
      if (kind !== '+') oldCount++;
      if (kind !== '-') newCount++;
    }
    if (!picked) continue;
    // The file now is the patch's new side, so its lines are where git's diff has them.
    const oldStart = hunk.newStart - shift + (newCount === 0 ? 1 : oldCount === 0 ? -1 : 0);
    out.push(`@@ -${Math.max(oldStart, 0)},${oldCount} +${hunk.newStart},${newCount} @@`, ...body);
    shift += newCount - oldCount;
    any = true;
  }
  return any ? `${out.join('\n')}\n` : undefined;
}
