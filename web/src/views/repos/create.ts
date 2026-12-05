// New files and folders in a copy, and files uploaded into it (chosen, or dropped, whole folders
// too): sent to the device in base64, up to 20 MB a file. Nothing inside a .git folder is sent, and
// a file that is there already is written over only when the owner ticks the box.
import { MAX_UPLOAD_BYTES } from '../../../../src/shared/protocol/index.ts';
import { h } from '../../lib/dom.ts';
import { cleanPath, parentOf, plural, sizeText } from '../../logic/repoboard.ts';
import { check, field, hint, lazy, makeDialog } from '../../ui/dialog.ts';
import type { OpenCopy } from './state.ts';
import { act, can, deviceName, repoName, rs } from './state.ts';
import { openFile } from './editor.ts';
import { showMade } from './files.ts';

const MAX_ITEMS = 1000;
let creating: { at: OpenCopy; folder: boolean } | null = null;

const createParts = lazy(() => {
  const path = h('input', { autocomplete: 'off', spellcheck: false, required: true });
  const about = hint();
  const dialog = makeDialog({
    id: 'repo-create-dialog', title: 'New file', submit: 'Create',
    onSubmit: async () => {
      if (!creating) return;
      const { at, folder } = creating;
      const file = cleanPath(path.value);
      if (!file) throw new Error(folder ? 'Name the folder.' : 'Name the file.');
      const answer = await act(at, 'create', { file, ...(folder ? { folder: true } : {}) });
      if (answer.file?.exists) throw new Error(`There is already a file named ${file}.`);
      if (rs.open !== at) return;
      showMade(file, folder);
      if (!folder) void openFile(file);
    },
  }, field('Path in the repository', path), about);
  return { dialog, path, about };
});

export function openCreate(folder: boolean): void {
  if (!rs.open) return;
  creating = { at: rs.open, folder };
  const p = createParts();
  p.dialog.heading.textContent = folder ? 'New folder' : 'New file';
  p.path.value = rs.here ? `${rs.here}/` : '';
  p.path.placeholder = folder ? 'docs/guides' : 'docs/notes.md';
  p.about.textContent = `In ${repoName()} on ${deviceName(rs.open.deviceId)}. Use / between folders: any that are not there yet are made too.` +
    (folder ? ' Git keeps a folder only once there is a file in it.' : ' It opens empty, ready to write in, and shows under Changes until it is committed.');
  p.dialog.open();
  p.path.focus();
  p.path.setSelectionRange(p.path.value.length, p.path.value.length);
}

// ---- Uploads -----------------------------------------------------------------------------------

interface Item { path: string; file: File; state: 'waiting' | 'done' | 'exists' | 'error'; said: string }
let uploading: { at: OpenCopy; items: Item[]; busy: boolean; skipped: number } | null = null;

const uploadParts = lazy(() => {
  const dir = h('input', { autocomplete: 'off', spellcheck: false, placeholder: 'At the top of the repository' });
  const pick = h('input', { type: 'file', multiple: true, hidden: true });
  const pickFolder = h('input', { type: 'file', multiple: true, hidden: true, attrs: { webkitdirectory: true } });
  const files = h('button', { type: 'button', textContent: 'Choose files…' });
  const folder = h('button', { type: 'button', textContent: 'Choose a folder…' });
  const drop = h('div', { className: 'drop-area' }, files, folder, h('span', { textContent: 'or drop files and folders here' }), pick, pickFolder);
  const list = h('ul', { className: 'rows upload-list' });
  const say = hint();
  const replace = check('Write over files that are there already');
  const dialog = makeDialog({ id: 'repo-upload-dialog', title: 'Upload', submit: 'Upload', onSubmit: () => upload() },
    field('Into the folder', dir), drop, list, say, replace.label);
  files.addEventListener('click', () => pick.click());
  folder.addEventListener('click', () => pickFolder.click());
  for (const input of [pick, pickFolder]) {
    input.addEventListener('change', () => {
      // A folder chosen keeps its own name and what is inside it, as it does when dropped.
      addUploads([...(input.files ?? [])].map(file => ({ path: file.webkitRelativePath || file.name, file })));
      input.value = '';
    });
  }
  replace.box.addEventListener('change', () => {
    if (!uploading) return;
    for (const item of uploading.items) if (item.state === 'exists' && replace.box.checked) Object.assign(item, { state: 'waiting', said: '' });
    renderUploads();
  });
  drop.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files') && !uploading?.busy) { event.preventDefault(); drop.classList.add('over'); } });
  drop.addEventListener('dragleave', event => { if (!drop.contains(event.relatedTarget as Node | null)) drop.classList.remove('over'); });
  drop.addEventListener('drop', event => {
    event.preventDefault();
    drop.classList.remove('over');
    if (uploading && !uploading.busy && event.dataTransfer) void droppedFiles(entriesOf(event.dataTransfer)).then(addUploads);
  });
  dialog.dialog.addEventListener('cancel', event => { if (uploading?.busy) event.preventDefault(); });
  return { dialog, dir, list, say, replace, files, folder };
});

export function openUpload(dir: string, chosen: { path: string; file: File }[] = []): void {
  if (!rs.open || !can.create()) return;
  uploading = { at: rs.open, items: [], busy: false, skipped: 0 };
  const p = uploadParts();
  p.dialog.heading.textContent = `Upload to ${repoName()}`;
  p.dir.value = dir;
  p.replace.box.checked = false;
  addUploads(chosen);
  p.dialog.open();
}

function addUploads(chosen: { path: string; file: File }[]): void {
  if (!uploading) return;
  for (const { path, file } of chosen) {
    if (path.split('/').some(part => part.toLowerCase() === '.git')) { uploading.skipped++; continue; }
    const same = uploading.items.find(item => item.path === path);
    if (same) { Object.assign(same, { file, state: 'waiting', said: '' }); continue; }
    if (uploading.items.length >= MAX_ITEMS) { uploading.skipped++; continue; }
    const big = file.size > MAX_UPLOAD_BYTES;
    uploading.items.push({ path, file, state: big ? 'error' : 'waiting', said: big ? 'larger than 20 MB' : '' });
  }
  renderUploads();
}

function renderUploads(): void {
  if (!uploading) return;
  const p = uploadParts();
  const { items, busy } = uploading;
  p.list.replaceChildren(...items.map(item => {
    const remove = h('button', { type: 'button', className: 'chip-off', textContent: '×', title: 'Leave it out', disabled: busy });
    remove.addEventListener('click', () => { if (uploading) uploading.items = uploading.items.filter(x => x !== item); renderUploads(); });
    return h('li', { className: `upload-item ${item.state}` },
      h('span', { className: 'pick-name', textContent: item.path, title: item.path }),
      h('span', { className: 'pick-more', textContent: [sizeText(item.file.size), item.said].filter(Boolean).join(' · ') }),
      item.state === 'waiting' || item.state === 'exists' ? remove : null);
  }));
  const left = items.filter(item => item.state === 'waiting' || item.state === 'exists');
  const done = items.filter(item => item.state === 'done').length;
  const already = items.filter(item => item.state === 'exists').length;
  const failed = items.filter(item => item.state === 'error').length;
  p.say.textContent = !items.length ? 'Nothing chosen yet. Up to 20 MB a file.'
    : [busy ? `Uploading ${done + 1} of ${done + left.length}…` : `${plural(items.length, 'file')}, ${sizeText(items.reduce((n, item) => n + item.file.size, 0))}.`,
      done && !busy ? `${done} uploaded.` : '',
      already ? `${already} already there: tick the box below to write over ${already === 1 ? 'it' : 'them'}, or leave ${already === 1 ? 'it' : 'them'} out.` : '',
      failed ? `${failed} could not be uploaded.` : '',
      uploading.skipped ? `${uploading.skipped} left out (inside a .git folder, or more than ${MAX_ITEMS}).` : ''].filter(Boolean).join(' ');
  const submit = p.dialog.submit!;
  submit.disabled = busy || !left.length;
  submit.textContent = busy ? 'Uploading…' : left.length && done ? `Upload the other ${left.length}` : 'Upload';
  for (const control of [p.dir, p.replace.box, p.files, p.folder]) control.disabled = busy;
}

const base64Of = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
  reader.onerror = () => reject(new Error('This browser could not read it'));
  reader.readAsDataURL(file);
});

/** Uploads what waits; the dialog stays open to say how each went. */
async function upload(): Promise<boolean> {
  const job = uploading;
  if (!job) return true;
  const p = uploadParts();
  const dir = cleanPath(p.dir.value);
  const replace = p.replace.box.checked;
  job.busy = true;
  renderUploads();
  for (const item of job.items) {
    if (item.state !== 'waiting' && !(item.state === 'exists' && replace)) continue;
    const path = dir ? `${dir}/${item.path}` : item.path;
    try {
      const data = await base64Of(item.file);
      const answer = await act(job.at, 'create', { file: path, data, ...(replace ? { replace: true } : {}) });
      Object.assign(item, answer.file?.exists ? { state: 'exists', said: 'already there' } : { state: 'done', said: 'uploaded' });
    } catch (e) {
      Object.assign(item, { state: 'error', said: (e as Error).message });
    }
    if (uploading === job) renderUploads();
  }
  job.busy = false;
  if (uploading === job) renderUploads();
  if (rs.open === job.at && job.items.some(item => item.state === 'done')) {
    const folders = new Set(job.items.filter(item => item.state === 'done').map(item => parentOf(dir ? `${dir}/${item.path}` : item.path)));
    for (const folder of folders) showMade(folder, true);
    rs.here = dir;
  }
  // Closed once everything went; open while something is left to decide.
  return !job.items.some(item => item.state !== 'done');
}

// ---- What was dropped ------------------------------------------------------------------------

interface Entry { isFile: boolean; isDirectory: boolean; name: string; file?(ok: (f: File) => void, fail: (e: unknown) => void): void; createReader?(): { readEntries(ok: (e: Entry[]) => void, fail: (e: unknown) => void): void } }
type Dropped = { entries: Entry[]; files: File[] };

/** Read while the drop is handled: what was dropped can only be read then. */
function entriesOf(transfer: DataTransfer): Dropped {
  const entries = [...transfer.items].map(item => (item as unknown as { webkitGetAsEntry?(): Entry | null }).webkitGetAsEntry?.()).filter((e): e is Entry => !!e);
  return { entries, files: [...transfer.files] };
}

/** Files, and every file in a folder dropped (empty folders are left out, as git does). */
async function droppedFiles(dropped: Dropped): Promise<{ path: string; file: File }[]> {
  if (!dropped.entries.length) return dropped.files.map(file => ({ path: file.name, file }));
  const found: { path: string; file: File }[] = [];
  const walk = async (entry: Entry, prefix: string): Promise<void> => {
    if (entry.isFile && entry.file) {
      found.push({ path: `${prefix}${entry.name}`, file: await new Promise<File>((resolve, reject) => entry.file!(resolve, reject)) });
    } else if (entry.isDirectory && entry.createReader && found.length < MAX_ITEMS * 2) {
      if (entry.name.toLowerCase() === '.git') { if (uploading) uploading.skipped++; return; }
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise<Entry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
      }
    }
  };
  for (const entry of dropped.entries) await walk(entry, '');
  return found;
}

/** Files dropped on the list of files: the upload dialog opens with them, for that folder. */
export function droppedOn(dir: string, transfer: DataTransfer): void {
  const dropped = entriesOf(transfer);
  openUpload(dir);
  void droppedFiles(dropped).then(addUploads);
}

