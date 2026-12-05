// Choosing which lines of an uncommitted change go into a commit, as GitHub Desktop does. Lines are
// counted across the diff's hunks in order from 0, unchanged lines included: the numbers the device
// takes in RepoPick.lines. What was left out is remembered by what the lines say, so the choice
// survives the file changing on the device. Pure.
import type { RepoChange, RepoDiff, RepoDiffLine, RepoHunk, RepoPick } from '../../../src/shared/protocol/index.ts';

/**
 * How much of a changed file goes into the next commit. No entry: all of it. `none`: none of it.
 * `keys`: some lines are left out, known by what they say, until the file's diff is read again.
 * Otherwise: the changed lines of diff `diff`, and those of them left out (`off`).
 */
export type LinePick =
  | { none: true }
  | { keys: string[] }
  | { diff: string; lines: number[]; off: Set<number>; source: Pick<RepoDiff, 'hunks'> };

export type PickState = 'all' | 'none' | 'some';

/** Every line of the diff, in the order they are numbered. */
export const flatLines = (diff: Pick<RepoDiff, 'hunks'>): RepoDiffLine[] => diff.hunks.flatMap(h => h.lines);

/** The numbers of the lines that change something (added or removed). */
export const changedIndexes = (diff: Pick<RepoDiff, 'hunks'>): number[] =>
  flatLines(diff).flatMap((line, i) => (line.kind === ' ' ? [] : [i]));

const keyOf = (line: RepoDiffLine) => line.kind + line.text;

export function pickState(pick: LinePick | undefined): PickState {
  return !pick ? 'all' : 'none' in pick ? 'none' : 'some';
}

/** The lines left out of a file, by what they say: how they are found again once the file has changed. */
export function leftOut(pick: LinePick): string[] {
  if ('none' in pick) return [];
  if ('keys' in pick) return pick.keys;
  return flatLines(pick.source).flatMap((line, i) => (pick.off.has(i) ? [keyOf(line)] : []));
}

/** Which lines of a diff are left out: those that say what lines left out before said. What is new goes in. */
export function offFrom(keys: readonly string[], diff: Pick<RepoDiff, 'hunks'>): Set<number> {
  const left = new Map<string, number>();
  for (const key of keys) left.set(key, (left.get(key) ?? 0) + 1);
  const off = new Set<number>();
  flatLines(diff).forEach((line, i) => {
    const count = line.kind === ' ' ? 0 : left.get(keyOf(line));
    if (!count) return;
    left.set(keyOf(line), count - 1);
    off.add(i);
  });
  return off;
}

/** The pick for a file with these changed lines left out: undefined when all go in. */
export function pickFor(diff: Pick<RepoDiff, 'hunks' | 'id'>, off: ReadonlySet<number>): LinePick | undefined {
  const lines = changedIndexes(diff);
  const out = new Set(lines.filter(i => off.has(i)));
  if (!out.size) return undefined;
  if (lines.every(i => out.has(i))) return { none: true };
  return { diff: diff.id, lines, off: out, source: diff };
}

/** The changed lines of a diff left out of the commit now. */
export function leftOutNow(diff: Pick<RepoDiff, 'hunks'>, pick: LinePick | undefined): Set<number> {
  if (!pick) return new Set();
  if ('none' in pick) return new Set(changedIndexes(diff));
  if ('keys' in pick) return offFrom(pick.keys, diff);
  return new Set(pick.off);
}

/**
 * The files and lines chosen, as the device is sent them: every changed file but those left out,
 * whole or with only the chosen lines. Files whose lines are still being found again are left out
 * (the commit waits for them).
 */
export function chosenFiles(changes: readonly RepoChange[], picks: ReadonlyMap<string, LinePick>): RepoPick[] {
  return changes.flatMap((change): RepoPick[] => {
    const pick = picks.get(change.path);
    if (!pick) return [{ path: change.path, ...(change.from ? { from: change.from } : {}) }];
    if ('none' in pick || 'keys' in pick) return [];
    return [{ path: change.path, lines: pick.lines.filter(i => !pick.off.has(i)), diff: pick.diff }];
  });
}

/** Files whose left-out lines are known only by what they say, until their diff is read. */
export const finding = (picks: ReadonlyMap<string, LinePick>): string[] =>
  [...picks].filter(([, pick]) => 'keys' in pick).map(([path]) => path);

/**
 * A drag (or Shift-click) over line numbers from `anchor` to `to`: every changed line between them
 * goes in (`on`) or out, starting from what was left out before (`base`).
 */
export function dragRange(base: ReadonlySet<number>, changed: readonly number[], anchor: number, to: number, on: boolean): Set<number> {
  const [from, until] = [Math.min(anchor, to), Math.max(anchor, to)];
  const off = new Set(base);
  for (const n of changed) {
    if (n < from || n > until) continue;
    if (on) off.delete(n);
    else off.add(n);
  }
  return off;
}

/** The numbers of a hunk's changed lines, given the number of its first line. */
export const hunkChanged = (hunk: RepoHunk, first: number): number[] =>
  hunk.lines.flatMap((line, i) => (line.kind === ' ' ? [] : [first + i]));

/** "@@ -1,3 +1,4 @@ section", as git writes a hunk's heading. */
export const hunkHeading = (hunk: RepoHunk): string =>
  `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@${hunk.section ? ` ${hunk.section}` : ''}`;

/** How many added and removed lines are among these. */
export function countKinds(diff: Pick<RepoDiff, 'hunks'>, indexes: readonly number[]): { added: number; removed: number } {
  const lines = flatLines(diff);
  return {
    added: indexes.filter(i => lines[i]?.kind === '+').length,
    removed: indexes.filter(i => lines[i]?.kind === '-').length,
  };
}

/** Whether a hunk's changed lines all go in, some do, or none do. */
export function hunkPressed(changed: readonly number[], off: ReadonlySet<number>): 'true' | 'mixed' | 'false' {
  const inHunk = changed.filter(i => !off.has(i)).length;
  return inHunk === changed.length ? 'true' : inHunk ? 'mixed' : 'false';
}

/** What is kept of a pick for a file whose diff is about to be read again: its lines by what they say. */
export const forgetDiff = (pick: LinePick): LinePick => ('none' in pick || 'keys' in pick ? pick : { keys: leftOut(pick) });
