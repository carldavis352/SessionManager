// An uncommitted change on show, as GitHub Desktop shows it: one column, read-only, added lines
// green and removed ones red. The line numbers say which lines go into the commit (coloured: in;
// plain: left out) and are where they are chosen: click one, drag over several, Shift-click from
// the one before; each block has a box for all of it and a Discard. Editing is for the file itself.
import type { RepoChange, RepoDiff } from '../../../../src/shared/protocol/index.ts';
import { $, h } from '../../lib/dom.ts';
import { changedIndexes, dragRange, forgetDiff, hunkChanged, hunkHeading, hunkPressed, leftOut, leftOutNow, offFrom, pickFor } from '../../logic/repodiff.ts';
import { ask, can, deviceOf, note, redraw, rs } from './state.ts';
import { discardLines, pickedChanged } from './changes.ts';
import { closeFile, leaveFile, showFile, read } from './editor.ts';
import { keepChoice } from './commit.ts';

let diffKey = '';
export const forgetDiffKey = (): void => { diffKey = ''; };

/** Whether lines of a change can be chosen one by one. */
const choosable = (diff: unknown): diff is RepoDiff => !!diff && typeof diff === 'object' && 'hunks' in diff && !!(diff as RepoDiff).hunks.length && !(diff as RepoDiff).whole && can.commit();

/** Records which of a file's changed lines are left out of the commit. */
function setPick(path: string, diff: RepoDiff, off: ReadonlySet<number>): void {
  const pick = pickFor(diff, off);
  if (pick) rs.picks.set(path, pick);
  else rs.picks.delete(path);
}

/**
 * Reads a file's change. quiet: a regular look, which redraws only when it changed. watch: it is on
 * show, so the device says when the file changes.
 */
export async function loadDiff(path: string, quiet = false, watch = false): Promise<void> {
  const at = rs.open;
  if (!at) return;
  const had = rs.diffs.get(path);
  if (!quiet || !had) rs.diffs.set(path, { loading: true });
  if (!quiet) renderDiff();
  let diff: RepoDiff | { error: string };
  try {
    diff = (await ask(at, 'diff', { file: path, watch: watch ? 1 : undefined })).diff ?? { error: 'The device did not say' };
  } catch (e) {
    diff = { error: (e as Error).message };
  }
  if (rs.open !== at) return;
  const pick = rs.picks.get(path);
  if (quiet && had && 'id' in had && 'id' in diff && had.id === diff.id && !(pick && 'keys' in pick)) return void rs.diffs.set(path, had);
  rs.diffs.set(path, diff);
  // Lines were left out of a file that has changed since, or on an earlier visit: the choice is carried over.
  if (pick && !('none' in pick) && 'hunks' in diff && ('keys' in pick || pick.diff !== diff.id)) {
    if (diff.hunks.length && !diff.whole) {
      setPick(path, diff, offFrom(leftOut(pick), diff));
      if (!('keys' in pick)) rs.commitSaid = { text: `${path} changed on the device. The lines you left out are still left out where they are still there; anything new in it goes in.` };
    } else {
      rs.picks.delete(path);
      rs.commitSaid = { text: `${path} changed, and only all of it can go in now, so it is ticked again.`, error: true };
    }
  }
  keepChoice();
  pickedChanged();
}

/** Puts lines of the change on show in the commit, or leaves them out. */
function setLines(indexes: number[], on: boolean): void {
  const shown = rs.shown;
  const diff = shown && rs.diffs.get(shown.path);
  if (!shown || !choosable(diff)) return;
  const off = leftOutNow(diff, rs.picks.get(shown.path));
  for (const i of indexes) if (on) off.delete(i); else off.add(i);
  setPick(shown.path, diff, off);
  keepChoice();
  pickedChanged();
}

export function renderDiff(): void {
  const box = $('r-diff');
  const shown = rs.shown;
  if (box.hidden || !shown?.diff) return;
  const path = shown.path;
  const diff = rs.diffs.get(path);
  const pick = rs.picks.get(path);
  const failed = rs.discardSaid?.error && rs.discardSaid.path === path ? rs.discardSaid.text : '';
  const dropping = can.discard() && !!deviceOf()?.connected && !rs.discarding;
  const key = JSON.stringify([path, diff && 'id' in diff ? diff.id : diff, pick ? leftOut(pick) : 1, pick && 'none' in pick, can.commit(), can.discard(), dropping, failed]);
  if (key === diffKey) return;
  diffKey = key;
  const scrolled = [box.scrollTop, box.scrollLeft] as const;
  box.classList.toggle('fixed', !choosable(diff));
  const state = $('r-file-state');
  state.textContent = failed || (choosable(diff) ? 'Click or drag over the line numbers to choose which lines go into the commit.' : '');
  state.classList.toggle('error', !!failed);
  if (!diff || 'loading' in diff || (pick && 'keys' in pick)) return void box.replaceChildren(note('Reading the change…'));
  if ('error' in diff) {
    const gone = /no uncommitted changes/.test(diff.error);
    return void box.replaceChildren(note(gone ? `${path} has nothing uncommitted any more.` : diff.error, !gone));
  }
  const off = leftOutNow(diff, pick);
  const rows: Node[] = [];
  if (diff.whole) rows.push(note(`Only all of ${path} can go into a commit, because ${diff.whole}: its box in the list says whether it does.`));
  if (!diff.hunks.length) rows.push(note(diff.whole ? 'There are no lines of it to show.' : 'Nothing in it changed line by line.'));
  let index = 0;
  for (const hunk of diff.hunks) {
    const changed = hunkChanged(hunk, index);
    const pressed = hunkPressed(changed, off);
    const handle = h('button', { type: 'button', className: 'hunk-pick', disabled: !choosable(diff) });
    handle.dataset.lines = changed.join(',');
    handle.setAttribute('aria-pressed', pressed);
    handle.title = pressed === 'true' ? 'Leave this block out of the commit' : 'Put all of this block in the commit';
    handle.setAttribute('aria-label', `${handle.title}: lines ${hunk.newStart} to ${hunk.newStart + Math.max(hunk.newLines - 1, 0)}`);
    const drop = choosable(diff) && can.discard()
      ? h('button', { type: 'button', className: 'hunk-discard', textContent: 'Discard', disabled: !dropping, title: 'Discard this block: its new lines go, and the lines it removed come back' })
      : null;
    if (drop) drop.dataset.lines = changed.join(',');
    rows.push(h('div', { className: 'hunk-head' }, handle, h('span', { className: 'hunk-text', textContent: hunkHeading(hunk) }), drop));
    for (const line of hunk.lines) {
      const i = index++;
      const kind = line.kind === '+' ? 'add' : line.kind === '-' ? 'del' : 'same';
      const row = h('div', { className: `dl ${kind}${line.kind !== ' ' && !off.has(i) ? ' in' : ''}`, title: line.noNewline ? 'No line break at the end of the file' : '' },
        h('span', { className: 'dl-gutter' }, h('span', { className: 'dl-no', textContent: String(line.old ?? '') }), h('span', { className: 'dl-no', textContent: String(line.new ?? '') })),
        h('span', { className: 'dl-sign', textContent: line.kind.trim() }),
        h('span', { className: 'dl-text', textContent: line.text.replace(/\r$/, '') }));
      row.dataset.i = String(i);
      if (line.kind !== ' ') row.dataset.changed = '';
      rows.push(row);
    }
  }
  box.replaceChildren(...rows);
  [box.scrollTop, box.scrollLeft] = scrolled;
}

/** An uncommitted change: its lines to choose from. A worker from before choosing lines shows it side by side, read-only. */
export async function openChange(change: RepoChange, step = true): Promise<void> {
  const at = rs.open!;
  const id = `change:${change.path}`;
  if (!can.commit()) {
    return showFile({
      id, path: change.path, title: change.path, fixed: 'Left: the last commit. Right: the file now.',
      load: async () => {
        const [before, now] = await Promise.all([read(at, change.from ?? change.path, 'HEAD'), read(at, change.path)]);
        return { before, now };
      },
    }, false, step);
  }
  if (rs.shown?.id === id) return void $('repos').classList.add('at-file');
  if (!(await leaveFile())) return;
  closeFile();
  rs.shown = { id, path: change.path, title: change.path, diff: true };
  rs.wanted = null;
  redraw.address(step);
  $('repos').classList.add('at-file');
  redraw.file();
  redraw.nav();
  void loadDiff(change.path, false, true);
}

/** Choosing lines with the pointer on their numbers. */
export function wireDiff(): void {
  const box = $('r-diff');
  let lastLine: number | null = null;
  let drag: { anchor: number; on: boolean; base: Set<number>; off: Set<number>; pointer: number; changed: number[] } | null = null;
  const rowAt = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('#r-diff .dl');
  const dragTo = (i: number) => {
    if (!drag) return;
    drag.off = dragRange(drag.base, drag.changed, drag.anchor, i, drag.on);
    for (const row of box.querySelectorAll<HTMLElement>('.dl[data-changed]')) row.classList.toggle('in', !drag.off.has(Number(row.dataset.i)));
  };
  box.addEventListener('pointerdown', event => {
    const target = event.target as HTMLElement;
    const row = event.button === 0 && target.closest('.dl-gutter') ? target.closest<HTMLElement>('.dl[data-changed]') : null;
    const diff = row && rs.shown ? rs.diffs.get(rs.shown.path) : undefined;
    if (!row || !choosable(diff)) return;
    event.preventDefault(); // a drag here chooses lines; it does not select text
    const i = Number(row.dataset.i);
    const base = leftOutNow(diff, rs.picks.get(rs.shown!.path));
    drag = { anchor: event.shiftKey && lastLine !== null ? lastLine : i, on: base.has(i), base, off: base, pointer: event.pointerId, changed: changedIndexes(diff) };
    box.setPointerCapture(event.pointerId);
    dragTo(i);
  });
  box.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    // Near the top or bottom edge, the list moves on by itself.
    const edge = box.getBoundingClientRect();
    if (event.clientY < edge.top + 24) box.scrollTop -= 12;
    else if (event.clientY > edge.bottom - 24) box.scrollTop += 12;
    const row = rowAt(event.clientX, Math.min(Math.max(event.clientY, edge.top + 2), edge.bottom - 2));
    if (row?.dataset.i !== undefined) dragTo(Number(row.dataset.i));
  });
  const endDrag = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const shown = rs.shown;
    const diff = shown ? rs.diffs.get(shown.path) : undefined;
    const done = drag;
    drag = null;
    lastLine = Number(rowAt(event.clientX, event.clientY)?.dataset.i ?? done.anchor);
    if (shown && choosable(diff) && event.type === 'pointerup') {
      setPick(shown.path, diff, done.off);
      keepChoice();
      pickedChanged();
    } else {
      diffKey = '';
      renderDiff(); // cancelled: as it was
    }
  };
  box.addEventListener('pointerup', endDrag);
  box.addEventListener('pointercancel', endDrag);
  box.addEventListener('click', event => {
    const target = event.target as HTMLElement;
    const lines = (b: HTMLElement) => (b.dataset.lines ?? '').split(',').filter(Boolean).map(Number);
    const drop = target.closest<HTMLButtonElement>('.hunk-discard');
    if (drop) return void (drop.disabled || discardLines(lines(drop)));
    const handle = target.closest<HTMLButtonElement>('.hunk-pick');
    if (!handle || handle.disabled) return;
    const which = handle.dataset.lines;
    setLines(lines(handle), handle.getAttribute('aria-pressed') !== 'true');
    lastLine = null;
    [...box.querySelectorAll<HTMLButtonElement>('.hunk-pick')].find(b => b.dataset.lines === which)?.focus({ preventScroll: true });
  });
}

/** After a commit or a switch: what was left out is kept by what it says, to be found again in what is left. */
export function forgetDiffs(): void {
  rs.picks = new Map([...rs.picks].map(([path, pick]) => [path, forgetDiff(pick)]));
  rs.diffs = new Map();
}
