// The Files section: the copy's folders and files as a tree (what git ignores greyed), each file a
// link to itself in the editor; above it, New file, New folder and Upload where the device can;
// files dropped on a folder go into it.
import { h } from '../../lib/dom.ts';
import { foldersOf, parentOf } from '../../logic/repoboard.ts';
import { ask, can, deviceOf, leads, note, place, redraw, rs } from './state.ts';
import { copyPathButton } from './rows.ts';
import { openFile } from './editor.ts';
import { droppedOn, openCreate, openUpload } from './create.ts';

export async function loadDir(dir: string): Promise<void> {
  const at = rs.open;
  if (!at) return;
  try {
    const answer = await ask(at, 'list', { dir });
    if (rs.open === at) rs.tree.set(dir, { entries: answer.entries ?? [], truncated: answer.truncated });
  } catch (e) {
    if (rs.open === at) rs.tree.set(dir, { error: (e as Error).message });
  }
  redraw.nav();
}

function toggleDir(dir: string): void {
  if (!rs.expanded.delete(dir)) {
    rs.expanded.add(dir);
    rs.here = dir;
    void loadDir(dir); // again each time it is opened: sessions add and remove files
  } else if (rs.here === dir || rs.here.startsWith(`${dir}/`)) {
    rs.here = parentOf(dir);
  }
  redraw.nav();
}

/** Opens the folders a file is in, so that it can be seen in the list. */
export function reveal(file: string): void {
  for (const dir of foldersOf(file)) {
    if (rs.expanded.has(dir)) continue;
    rs.expanded.add(dir);
    void loadDir(dir);
  }
}

/** The folders a new path is in, read again so the list shows it, and opened so it can be seen. */
export function showMade(path: string, isFolder: boolean): void {
  void loadDir('');
  const folders = isFolder ? [...foldersOf(path), path].filter(Boolean) : foldersOf(path);
  for (const dir of folders) {
    rs.expanded.add(dir);
    void loadDir(dir);
  }
  if (isFolder) rs.here = path;
  void redraw.status();
}

/** Files dropped on a node go into `dir` (on a file: its folder). */
export function dropTarget(node: HTMLElement, dir: string): void {
  node.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes('Files') || !can.create()) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    node.classList.add('drop');
  });
  node.addEventListener('dragleave', event => { if (!node.contains(event.relatedTarget as Node | null)) node.classList.remove('drop'); });
  node.addEventListener('drop', event => {
    if (!event.dataTransfer?.types.includes('Files') || !can.create()) return;
    event.preventDefault();
    event.stopPropagation();
    node.classList.remove('drop');
    droppedOn(dir, event.dataTransfer);
  });
}

function filesTools(): HTMLElement | null {
  const device = deviceOf();
  if (!device) return null;
  if (!device.createFiles) return note(`To make files and folders here, or upload them, update the app on ${device.name}.`);
  const button = (text: string, title: string, act: () => void) => {
    const b = h('button', { type: 'button', textContent: text, title: device.connected ? title : `${device.name} is offline`, disabled: !device.connected });
    b.addEventListener('click', act);
    return b;
  };
  return h('div', { className: 'files-tools' },
    button('New file', 'Make a new file, in the folder last opened here or any other', () => openCreate(false)),
    button('New folder', 'Make a new folder, with any folders it is in that are not there yet', () => openCreate(true)),
    button('Upload', 'Upload files or whole folders from this computer. You can also drop them on a folder below.', () => openUpload(rs.here)));
}

function dirRows(dir: string, depth: number): HTMLLIElement[] {
  const listing = rs.tree.get(dir);
  const indent = <T extends HTMLElement>(node: T): T => { node.style.paddingLeft = `${6 + depth * 14}px`; return node; };
  if (!listing) return [h('li', {}, indent(note('Reading…')))];
  if ('error' in listing) return [h('li', {}, indent(note(listing.error, true)))];
  const rows: HTMLLIElement[] = [];
  for (const entry of listing.entries) {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    const isOpen = !!entry.folder && rs.expanded.has(path);
    const inner = [h('span', { className: 'twist', textContent: entry.folder ? (isOpen ? '▾' : '▸') : '' }), h('span', { className: 'path', textContent: entry.name })];
    const className = `row${entry.ignored ? ' ignored' : ''}`;
    const title = entry.ignored ? 'Ignored by git' : '';
    let row: HTMLElement;
    if (entry.folder) {
      row = indent(h('button', { type: 'button', className, title, attrs: { 'aria-expanded': String(isOpen) } }, ...inner));
      row.addEventListener('click', () => toggleDir(path));
    } else {
      row = indent(leads(h('a', { className, title }, ...inner), place(rs.open, { file: path }), () => openFile(path)));
      row.setAttribute('aria-current', String(rs.shown?.id === `file:${path}`));
    }
    dropTarget(row, entry.folder ? path : dir);
    rows.push(h('li', { className: 'with-copy' }, row, copyPathButton(path)));
    if (isOpen) rows.push(...dirRows(path, depth + 1));
  }
  if (!listing.entries.length) rows.push(h('li', {}, indent(note('Empty'))));
  if (listing.truncated) rows.push(h('li', {}, indent(note('More than is listed here.'))));
  return rows;
}

export function filesView(): Node[] {
  if (!rs.tree.has('')) return [note('Reading the files…')];
  return [filesTools(), h('ul', { className: 'rows tree' }, ...dirRows('', 0))].filter((n): n is HTMLElement => !!n);
}
