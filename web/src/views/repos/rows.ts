// Rows shared by the sections: a changed file (with its kind of change), and the button that copies
// a file's full path on its device.
import type { RepoChange } from '../../../../src/shared/protocol/index.ts';
import { copyText } from '../../lib/copy.ts';
import { h } from '../../lib/dom.ts';
import { fullPath } from '../../logic/repoboard.ts';
import { leads, rs, windowsDevice } from './state.ts';

// + new, ● changed, − deleted, → renamed, ! in conflict
const SYMBOLS: Record<string, string> = { modified: '●', added: '+', untracked: '+', deleted: '−', renamed: '→', conflict: '!' };
const MEANINGS: Record<string, string> = {
  modified: 'Changed', added: 'New', untracked: 'New, and not added to git yet', deleted: 'Deleted', renamed: 'Renamed', conflict: 'In conflict',
};

/** Where a file (or folder) of the open repository is on its device. */
export const fullPathOf = (path: string): string => (rs.open ? fullPath(rs.open.path, path, windowsDevice()) : path);

/** Copies a file's full path on its device, and says so for a moment. */
export async function copyPath(path: string, button: HTMLButtonElement): Promise<void> {
  const full = fullPathOf(path);
  const done = await copyText(full);
  button.classList.add(done ? 'copied' : 'not-copied');
  const was = button.title;
  button.title = done ? `Copied ${full}` : 'This browser would not copy it';
  setTimeout(() => { button.classList.remove('copied', 'not-copied'); button.title = was; }, 1500);
}

export function copyPathButton(path: string): HTMLButtonElement {
  const button = h('button', { type: 'button', className: 'copy-path', textContent: '⧉', title: `Copy its full path: ${fullPathOf(path)}`, attrs: { 'aria-label': `Copy the full path of ${path}` } });
  button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); void copyPath(path, button); });
  return button;
}

/** A changed file: its kind, its folder (dimmed) and name; extra at the end (a comparison's counts). */
export function changeRow(change: RepoChange, id: string, href: string, go: () => unknown, extra: Node | null = null): HTMLLIElement {
  const slash = change.path.lastIndexOf('/');
  const row = h('a', { className: 'row', title: change.from ? `Renamed from ${change.from}` : MEANINGS[change.kind] ?? '' },
    h('span', { className: `kind ${change.kind}`, textContent: SYMBOLS[change.kind] ?? '?' }),
    h('span', { className: 'path' },
      slash < 0 ? null : h('span', { className: 'dir', textContent: change.path.slice(0, slash + 1) }),
      change.path.slice(slash + 1)),
    extra);
  row.setAttribute('aria-current', String(rs.shown?.id === id));
  return h('li', { className: 'with-copy' }, leads(row, href, go), copyPathButton(change.path));
}
