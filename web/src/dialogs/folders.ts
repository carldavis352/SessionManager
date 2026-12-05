// The folder picker: lists and searches the folders on a device, inside its approved folders, so a
// path does not have to be typed. Opens over whichever dialog asked for it.
import type { FolderListing } from '../../../src/shared/protocol/index.ts';
import { h } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { deviceById } from '../app/state.ts';
import { hint, lazy, makeDialog } from '../ui/dialog.ts';

const picker = { deviceId: '', path: undefined as string | undefined, parent: undefined as string | undefined, result: undefined as string | undefined,
  done: null as ((path: string | undefined) => void) | null, request: 0 };
let searchTimer: ReturnType<typeof setTimeout> | undefined;

const parts = lazy(() => {
  const search = h('input', { type: 'search', placeholder: 'Search folders by name', autocomplete: 'off', attrs: { 'aria-label': 'Search folders by name' }, data: { enter: 'own' } });
  const up = h('button', { type: 'button', textContent: '↑ Up', attrs: { 'aria-label': 'Up one folder' } });
  const where = h('span');
  const list = h('ul', { className: 'folders' });
  const about = hint();
  const dialog = makeDialog({
    id: 'folder-dialog', title: 'Choose a folder', submit: 'Use this folder',
    onSubmit: () => { picker.result = picker.path; },
  }, search, h('div', { className: 'folder-path' }, up, where), list, about);
  up.addEventListener('click', () => void loadFolders(picker.parent));
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const query = search.value.trim();
    searchTimer = setTimeout(() => void (query ? loadFolders(undefined, query) : loadFolders(picker.path)), 250);
  });
  dialog.dialog.addEventListener('close', () => {
    clearTimeout(searchTimer);
    picker.request++;
    picker.done?.(picker.result);
    picker.done = null;
  });
  return { dialog, search, up, where, list, about };
});

/** Shows the approved folders (no path), the inside of one, or the matches of a search. */
async function loadFolders(at?: string, query?: string): Promise<boolean> {
  const p = parts();
  const request = ++picker.request;
  p.about.textContent = query ? 'Searching…' : 'Loading…';
  let listing: FolderListing;
  try {
    const params = new URLSearchParams();
    if (at) params.set('path', at);
    if (query) params.set('q', query);
    listing = await api<FolderListing>('GET', `${path`/api/devices/${picker.deviceId}/folders`}?${params}`);
  } catch (e) {
    if (request === picker.request) p.about.textContent = (e as Error).message;
    return false;
  }
  if (request !== picker.request) return true;
  if (!query) {
    picker.path = listing.path;
    picker.parent = listing.parent;
  }
  p.where.textContent = query ? 'Matches in the approved folders' : listing.path ?? 'Approved folders';
  p.up.hidden = !!query || !listing.path;
  if (p.dialog.submit) p.dialog.submit.disabled = !!query || !listing.path;
  p.list.replaceChildren(...listing.folders.map(folder => h('li', {},
    h('button', { type: 'button', className: 'open', textContent: folder.name, title: folder.path, on: { click: () => { p.search.value = ''; void loadFolders(folder.path); } } }),
    h('button', { type: 'button', textContent: 'Select', on: { click: () => { picker.result = folder.path; p.dialog.close(); } } }))));
  p.list.scrollTop = 0;
  p.about.textContent = !listing.folders.length ? (query ? 'No folder with that name.' : 'No folders in here.')
    : listing.truncated ? (query ? 'There are more matches; add to the search to narrow it.' : 'Only the first folders are shown; search to find the rest.')
    : query ? '' : 'Open a folder to look inside, or Select it.';
  return true;
}

/** Resolves with the folder chosen, or undefined when cancelled. */
export function pickFolder(deviceId: string, start?: string): Promise<string | undefined> {
  const device = deviceById(deviceId);
  if (!device) return Promise.resolve(undefined);
  const p = parts();
  Object.assign(picker, { deviceId, path: undefined, parent: undefined, result: undefined });
  p.dialog.heading.textContent = `Choose a folder on ${device.name}`;
  p.search.value = '';
  p.list.replaceChildren();
  p.dialog.open();
  // Where the box already points, or inside the approved folder when there is only one.
  const first = start || (device.roots.length === 1 ? device.roots[0] : undefined);
  void loadFolders(first).then(ok => { if (!ok && first) void loadFolders(); });
  return new Promise(resolve => { picker.done = resolve; });
}

/** A Browse button for a folder box: disabled where the device's app cannot list folders. */
export function browseButton(input: HTMLInputElement, deviceId: () => string): HTMLButtonElement {
  const button = h('button', { type: 'button', textContent: 'Browse' });
  button.addEventListener('click', async () => {
    const chosen = await pickFolder(deviceId(), input.value.trim());
    if (chosen) {
      input.value = chosen;
      input.dispatchEvent(new Event('change'));
    }
  });
  return button;
}

export function allowBrowse(button: HTMLButtonElement, deviceId: string): void {
  const device = deviceById(deviceId);
  button.disabled = !device?.browse;
  button.title = device && !device.browse ? `The app on ${device.name} needs an update before its folders can be listed.` : '';
}
