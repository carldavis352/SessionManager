// The Explorer: the folders and files on a device, inside its approved folders and its uploads
// folder, to copy a file's full path or put it in a session's prompt (as a file added there is).
// Not Repos: any file, not only those in git repositories, and nothing is changed from here.
// /explorer?device=<id>&path=<folder> is where it is.
import type { BrowseEntry, BrowseListing } from '../../../src/shared/protocol/index.ts';
import { api, path as apiPath } from '../lib/api.ts';
import { copyButton } from '../lib/copy.ts';
import { $, h } from '../lib/dom.ts';
import { load as loadStored, save } from '../lib/storage.ts';
import { ago, sessionName } from '../logic/sessions.ts';
import { app, current, deviceById, narrow, onChange } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { lazy } from '../ui/dialog.ts';

let visible = false;
let deviceId: string | null = null;
/** The folder shown; null: the places to look in. */
let path: string | null = null;
/** What the device last said is there. */
let listing: BrowseListing | null = null;
let error = '';
let loading = false;
/** The newest request: an answer to an older one is dropped. */
let ticket = 0;
/** What the last Put in prompt did. */
let said: { text: string; sessionId?: string; error?: boolean } | null = null;
/** Per device: its places (approved folders, uploads folder), as it listed them. */
const places = new Map<string, BrowseEntry[]>();
let hidden = loadStored('explorer-hidden') === '1';
let searchTimer: ReturnType<typeof setTimeout> | undefined;

const sizeText = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const windows = () => deviceById(deviceId ?? undefined)?.platform === 'win32';

/** This view's address for a device and a folder on it. */
function link(device: string | null, folder: string | null = null): string {
  const params = new URLSearchParams({ ...(device ? { device } : {}), ...(folder ? { path: folder } : {}) });
  return params.size ? `/explorer?${params}` : '/explorer';
}

/** A plain click goes there in this page; a click with a key held (or the middle button) opens a tab as usual. */
function leads<A extends HTMLAnchorElement>(a: A, go: () => void): A {
  a.addEventListener('click', event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go();
  });
  return a;
}

const parts = lazy(() => {
  const device = h('select', { attrs: { 'aria-label': 'Device' } });
  const search = h('input', { type: 'search', placeholder: 'Find files by name', autocomplete: 'off', attrs: { 'aria-label': 'Find files and folders by name' } });
  const hiddenBox = h('input', { type: 'checkbox', checked: hidden });
  const crumbs = h('nav', { className: 'x-crumbs', attrs: { 'aria-label': 'Where' } });
  const hintLine = h('p', { className: 'hint' });
  const saidLine = h('p', { className: 'hint x-said', hidden: true, attrs: { role: 'status' } });
  const errorLine = h('p', { className: 'error', hidden: true, attrs: { role: 'alert' } });
  const items = h('ul', { className: 'rows x-list' });
  const root = h('div', { className: 'explorer-view' },
    h('div', { className: 'explorer-head' }, h('h1', { textContent: 'Explorer' }), device, search,
      h('label', { className: 'check' }, hiddenBox, ' Hidden files')),
    crumbs, hintLine, saidLine, errorLine, items);
  $('explorer').replaceChildren(root);
  device.addEventListener('change', () => chooseDevice(device.value));
  hiddenBox.addEventListener('change', () => {
    hidden = hiddenBox.checked;
    save('explorer-hidden', hidden ? '1' : '0');
    void load();
  });
  search.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => void load(), 300); });
  narrow.addEventListener('change', render);
  return { root, device, search, crumbs, hintLine, saidLine, errorLine, items };
});

async function load(): Promise<void> {
  if (!deviceId) return render();
  const mine = ++ticket;
  // A device whose app cannot list files is not asked.
  const device = deviceById(deviceId);
  if (device && (!device.connected || !device.browseFiles)) {
    listing = null;
    loading = false;
    error = !device.connected ? `${device.name} is offline.` : `The app on ${device.name} is too old to list its files. Update it there.`;
    return render();
  }
  loading = true;
  error = '';
  render();
  const query = parts().search.value.trim();
  try {
    const params = new URLSearchParams({ ...(path ? { path } : {}), ...(query ? { q: query } : {}), ...(hidden ? { hidden: '1' } : {}) });
    const answer = await api<BrowseListing>('GET', `${apiPath`/api/devices/${deviceId}/files`}?${params}`);
    if (mine !== ticket) return;
    listing = answer;
    if (!path && !query) places.set(deviceId, answer.entries);
  } catch (e) {
    if (mine !== ticket) return;
    listing = null;
    error = (e as Error).message;
  }
  loading = false;
  render();
}

/** Goes into a folder (null: the places), on this device. */
function open(folder: string | null, step = true): void {
  path = folder;
  parts().search.value = '';
  said = null;
  void load();
  nav.addressChanged(step);
}

/** The device's places, for the way down to a folder opened straight away (a session's). */
async function loadPlaces(id: string): Promise<void> {
  const d = deviceById(id);
  if (places.has(id) || !d?.browseFiles || !d.connected) return;
  try {
    places.set(id, (await api<BrowseListing>('GET', apiPath`/api/devices/${id}/files`)).entries);
    if (id === deviceId) render();
  } catch {
    // The way down is then the whole path in one; the list says what went wrong.
  }
}

function chooseDevice(id: string, step = true): void {
  deviceId = id;
  void loadPlaces(id);
  save('explorer-device', id);
  // Where the open session works, when it is on this device: that is most often what is wanted.
  const s = current();
  open(s && s.deviceId === id && s.cwd ? s.cwd : null, step);
}

const crumb = (label: string, folder: string | null) =>
  leads(h('a', { className: 'x-crumb', href: link(deviceId, folder), textContent: label }), () => open(folder));
const sep = () => h('span', { className: 'x-sep', textContent: '›' });

/** The way down to the folder shown: the places, the place it is in, then each folder below. */
function crumbs(): Node[] {
  const out: Node[] = [crumb(deviceById(deviceId ?? undefined)?.name ?? 'Device', null)];
  if (!path) return out;
  const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase().replace(/\\/g, '/');
  const at = norm(path);
  const place = (places.get(deviceId ?? '') ?? []).filter(p => at === norm(p.path) || at.startsWith(`${norm(p.path)}/`))
    .sort((a, b) => b.path.length - a.path.length)[0];
  const separator = windows() ? '\\' : '/';
  const top = place?.path ?? path;
  let folder = top;
  out.push(sep(), crumb(place?.uploads ? `Uploads (${top})` : top, top));
  for (const name of path.slice(top.length).split(/[\\/]/).filter(Boolean)) {
    folder = `${folder.replace(/[\\/]+$/, '')}${separator}${name}`;
    out.push(sep(), crumb(name, folder));
  }
  return out;
}

/** The session a path can be given to: the one open in Sessions, when it is on this device. */
function target() {
  const s = current();
  return s && s.deviceId === deviceId ? s : undefined;
}

async function give(entry: BrowseEntry, button: HTMLButtonElement): Promise<void> {
  const s = target();
  button.disabled = true;
  try {
    const text = await nav.putInPrompt(entry.path);
    said = text === undefined ? { text: 'Open a session first.', error: true } : { text, sessionId: s?.id };
  } catch (e) {
    said = { text: (e as Error).message, sessionId: s?.id, error: true };
  }
  button.disabled = false;
  render();
}

function upRow(folder: string | null, title: string): HTMLLIElement {
  return h('li', { className: 'x-row' }, leads(h('a', { className: 'row x-entry folder', href: link(deviceId, folder), title },
    h('span', { className: 'x-icon', textContent: '▴' }), h('span', { className: 'path', textContent: '..' })), () => open(folder)));
}

function row(entry: BrowseEntry, now: number): HTMLLIElement {
  const name = h('span', { className: 'path', textContent: entry.uploads ? `Uploads · ${entry.name}` : entry.name });
  const about = h('span', { className: 'x-about', textContent: [entry.folder ? '' : entry.size !== undefined ? sizeText(entry.size) : '', entry.modified ? ago(entry.modified, now) : ''].filter(Boolean).join(' · ') });
  const item = entry.folder
    ? leads(h('a', { className: 'row x-entry folder', href: link(deviceId, entry.path), title: `Open ${entry.path}` }, h('span', { className: 'x-icon', textContent: '▸' }), name, about),
      () => open(entry.path))
    : h('span', { className: 'row x-entry file', title: entry.path }, h('span', { className: 'x-icon' }), name, about);
  const s = target();
  const put = h('button', {
    type: 'button', className: 'subtle x-give', textContent: 'Put in prompt', disabled: !s,
    title: s ? `Put its path in ${sessionName(s)}'s prompt, as an attached file is` : 'Open a session on this device in Sessions first: its path goes in that session\'s prompt',
  });
  put.addEventListener('click', () => void give(entry, put));
  return h('li', { className: 'x-row' }, item,
    h('span', { className: 'x-tools' }, copyButton(() => entry.path, 'Copy path', `Copy ${entry.path}`, 'subtle x-copy'), put));
}

function hintText(query: string): string {
  if (loading) return query ? 'Searching…' : 'Reading…';
  if (!deviceId) return 'Choose a device.';
  if (!path && !query) return 'Its approved folders, and the folder where pictures and files added to prompts are saved. Only what is inside these can be looked at.';
  const s = target();
  return (query ? `Found by name${path ? ' in this folder' : ''}${listing?.truncated ? ' (the first ones; say more to find fewer)' : ''}. ` : '') +
    (s ? `Put in prompt puts a path in ${sessionName(s)}'s prompt.` : 'Copy path copies a full path. To give one to a session, open a session on this device in Sessions first.');
}

let devicesKey = '';
function render(): void {
  if (!visible) return;
  const p = parts();
  const now = Date.now();
  const all = [...app.state.devices].sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));
  const key = JSON.stringify(all.map(d => [d.id, d.name, d.connected, !!d.browseFiles]));
  if (key !== devicesKey) {
    devicesKey = key;
    p.device.replaceChildren(...all.map(d => h('option', {
      value: d.id, textContent: `${d.name}${!d.connected ? ' (offline)' : !d.browseFiles ? ' (needs an update)' : ''}`,
    })));
  }
  if (deviceId) p.device.value = deviceId;
  p.crumbs.replaceChildren(...(deviceId ? crumbs() : []));
  p.errorLine.hidden = !error;
  p.errorLine.textContent = error;
  const query = p.search.value.trim();
  p.hintLine.textContent = hintText(query);
  p.saidLine.hidden = !said;
  if (said) {
    const to = said.error || !said.sessionId ? null : sessionLink(said.sessionId);
    p.saidLine.classList.toggle('error', !!said.error);
    p.saidLine.replaceChildren(said.text, ...(to ? [' ', to] : []));
  }
  const up = listing?.parent && !query ? [upRow(listing.parent, 'The folder above')]
    : path && !query && listing && !listing.parent ? [upRow(null, 'Back to the places to look in')] : [];
  const entries = listing?.entries ?? [];
  p.items.replaceChildren(...up, ...entries.map(e => row(e, now)),
    ...(listing && !entries.length && !loading ? [h('li', { className: 'hint', textContent: query ? 'Nothing found.' : 'Empty.' })] : []),
    ...(listing?.truncated && !query ? [h('li', { className: 'hint', textContent: 'More than is listed here.' })] : []));
  p.root.classList.toggle('narrow', narrow.matches);
}

function sessionLink(id: string): HTMLAnchorElement {
  return leads(h('a', { href: `/sessions/${encodeURIComponent(id)}`, textContent: 'Go to it' }), () => nav.openSession(id));
}

/** What the view shows of the rest of the page: the devices, and the session open (for Put in prompt). */
let shownKey = '';
const pageKey = () => JSON.stringify([app.state.devices.map(d => [d.id, d.name, d.connected, !!d.browseFiles]), app.selected, current()?.deviceId, current() && sessionName(current()!)]);

/** The device to start on: the open session's, else the last one, else the first that can be looked in. */
function firstDevice(): string | undefined {
  const last = loadStored('explorer-device');
  return current()?.deviceId ?? (deviceById(last ?? undefined) ? last ?? undefined : app.state.devices.find(d => d.connected && d.browseFiles)?.id);
}

onChange(() => {
  if (!visible) return;
  // Shown before the manager said which devices there are (the page was opened at /explorer).
  if (!deviceId) {
    const id = firstDevice();
    if (id) return chooseDevice(id, false);
  }
  const key = pageKey();
  if (key === shownKey) return;
  shownKey = key;
  render();
});

export const explorerView = {
  /** Shown: at ?device=<id>&path=<folder>, or where it was, or on the open session's device (else the last one, else the first that can). */
  show(params: URLSearchParams): void {
    parts();
    visible = true;
    devicesKey = '';
    shownKey = pageKey();
    const device = params.get('device');
    if (device) {
      deviceId = device;
      save('explorer-device', device);
      void loadPlaces(device);
      return open(params.get('path') || null, false);
    }
    if (!deviceId) {
      const id = firstDevice();
      if (id) return chooseDevice(id, false);
    }
    if (deviceId && !listing && !loading) return void load();
    render();
  },
  hide(): void { visible = false; },
  address: (): string => link(deviceId, path),
  title: (): string => (deviceId ? `Explorer · ${deviceById(deviceId)?.name ?? ''}` : 'Explorer'),
};
