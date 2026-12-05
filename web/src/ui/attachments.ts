// Pictures and files for the AI: each is uploaded to the session's device as soon as it is added
// (pasted, dropped, or chosen with the paperclip), then put in the CLI's input line as a file
// dragged into a terminal is, so the next Enter sends it. Where that cannot be (it is asking
// something, or not running) its path goes with the next prompt from the box.
import { $, h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { app, current, deviceOf } from '../app/state.ts';
import { nav } from '../app/nav.ts';

export interface Attachment {
  name: string;
  kind: 'picture' | 'file';
  state: 'uploading' | 'ready' | 'failed';
  path?: string;
  error?: string;
  /** In the CLI's input line: the next Enter there sends it. */
  placed?: boolean;
  /** Why it could not go in the input line. */
  held?: string;
}

/** What a device takes as a picture; any other picture is redrawn as a JPEG first. */
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_FILE_BYTES = 20 * 1024 * 1024;

let items: Attachment[] = [];

export const attachments = (): readonly Attachment[] => items;

export function renderAttachments(): void {
  const list = $('attachments');
  show(list, items.length > 0);
  const placed = items.filter(a => a.placed);
  const waiting = items.filter(a => a.state === 'ready' && !a.placed);
  const said = placed.length
    ? `In its input line${waiting.length ? ' (some of them)' : ''}: type your question in the terminal and press Enter, or write it below and press Send.`
    : waiting.length ? `Not sent yet${waiting[0]!.held ? ` (${waiting[0]!.held.replace(/^It /, 'it ')})` : ''}: it goes with your next prompt from the box below.` : '';
  list.replaceChildren(...items.map(a => {
    const label = a.state === 'uploading' ? `${a.name} (uploading…)` : a.state === 'failed' ? `${a.name}: ${a.error}` : a.name;
    // One in the input line is taken out there (Backspace in the terminal), not here.
    const remove = a.placed ? null : h('button', {
      type: 'button', textContent: '×', title: `Leave this ${a.kind} out`, attrs: { 'aria-label': `Remove ${a.name}` },
      on: { click: () => { items = items.filter(x => x !== a); renderAttachments(); } },
    });
    return h('li', { className: `${a.state}${a.placed ? ' placed' : ''}`, title: a.path ?? '' }, h('span', { textContent: label }), remove);
  }), ...(said ? [h('li', { className: 'attach-said', textContent: said })] : []));
}

const readData = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => { const url = String(reader.result); resolve(url.slice(url.indexOf(',') + 1)); };
  reader.onerror = () => reject(new Error('could not be read'));
  reader.readAsDataURL(blob);
});

/** A picture as base64, made smaller first when large; one of another kind (a phone's HEIC) redrawn as a JPEG. */
async function pictureData(file: File): Promise<string> {
  let blob: Blob = file;
  const other = !PICTURE_TYPES.includes(file.type);
  if (file.type !== 'image/gif' && typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
      if (other || scale < 1 || file.size > 3 * 1024 * 1024) {
        const canvas = h('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
        canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88)) ?? file;
      }
      bitmap.close();
    } catch {
      // Not something this browser can redraw: sent as it is when a device takes that kind.
    }
  }
  if (other && blob === file) throw new Error('this browser cannot read that kind of picture; save it as a PNG or JPEG');
  return readData(blob);
}

/** Adds them for the open session: uploads each, then puts them in its input line. Returns how many were taken. */
export function addAttachments(files: File[]): number {
  const session = app.selected;
  const s = current();
  if (!session || !s) return 0;
  const takesFiles = !!deviceOf(s)?.attachFiles;
  const taken: { file: File; item: Attachment }[] = [];
  for (const file of files) {
    const kind = file.type.startsWith('image/') && file.type !== 'image/svg+xml' ? 'picture' : 'file';
    if (kind === 'file' && !takesFiles) { nav.notice(`${file.name || 'That'} is not a picture, and the app on this device takes pictures only until it is updated.`); continue; }
    if (file.size > MAX_FILE_BYTES) { nav.notice(`${file.name} is larger than 20 MB.`); continue; }
    if (!file.size) { nav.notice(`${file.name || 'That file'} is empty.`); continue; }
    taken.push({ file, item: { name: file.name || kind, kind, state: 'uploading' } });
  }
  items.push(...taken.map(t => t.item));
  if (taken.length) renderAttachments();
  void (async () => {
    for (const { file, item } of taken) {
      try {
        let data: string | undefined;
        if (item.kind === 'picture') {
          try { data = await pictureData(file); } catch (e) { if (!takesFiles) throw e; item.kind = 'file'; }
        }
        data ??= await readData(file);
        const { path: saved } = await api<{ path: string }>('POST', path`/api/sessions/${session}/files`, { name: item.name, data, kind: item.kind });
        Object.assign(item, { state: 'ready', path: saved });
      } catch (e) {
        Object.assign(item, { state: 'failed', error: (e as Error).message });
      }
      if (session === app.selected) renderAttachments();
    }
    const ready = taken.map(t => t.item).filter(a => a.state === 'ready');
    if (!ready.length) return;
    try {
      const { placed, why } = await api<{ placed: boolean; why?: string }>('POST', path`/api/sessions/${session}/input-line`, { paths: ready.map(a => a.path) });
      for (const a of ready) Object.assign(a, placed ? { placed: true } : { held: why });
    } catch (e) {
      for (const a of ready) a.held = (e as Error).message;
    }
    if (session === app.selected) renderAttachments();
  })();
  return taken.length;
}

/** Enter typed in the terminal sent what was in the input line, the files put there included. */
export function typedInTerminal(data: string): void {
  if (!data.includes('\r') || !items.some(a => a.placed)) return;
  items = items.filter(a => !a.placed);
  renderAttachments();
}

/** Sent with a prompt, or another session opened: none left. */
export function clearAttachments(): void {
  items = [];
  renderAttachments();
}
