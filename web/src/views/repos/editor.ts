// A file in the editor (Monaco, loaded from the manager the first time one is opened): as it is on
// the device, to read and save; or two sides of it, read-only (what a commit did to it, what one
// branch changed). A save is refused when the file changed on the device since it was read (a
// session works on it too), and the owner chooses which version stays. A file left open follows
// what happens to it on the device.
import type { RepoCompare, RepoChange, RepoFile } from '../../../../src/shared/protocol/index.ts';
import { $ } from '../../lib/dom.ts';
import { parentOf } from '../../logic/repoboard.ts';
import { narrow } from '../../app/state.ts';
import { act, ask, deviceName, redraw, rs } from './state.ts';
import type { FileSpec, MonacoCodeEditor, MonacoEditor, MonacoModel, OpenCopy, Shown } from './state.ts';
import { choose } from './choose.ts';
import { fullPathOf } from './rows.ts';
import { installStyleShim } from './cspstyles.ts';
import { installAttrShim } from './cspattrs.ts';
import { forgetDiffKey, renderDiff } from './diffview.ts';
import { discardable } from './changes.ts';

// Monaco is loaded at run time, without its types: the few parts used are typed in state.ts.
type Monaco = any;
declare global { interface Window { MonacoEnvironment?: { getWorker(id: string, label: string): Worker } } }

/** Built by build:web into /monaco (scripts/build-monaco.ts); held in variables so the page's own bundle leaves them alone. */
const MONACO_JS = '/monaco/monaco.js';
const MONACO_CSS = '/monaco/monaco.css';
/** Each language service's worker, by the label Monaco asks for; the editor's own for the rest. */
const WORKER_FILES: Record<string, string> = {
  typescript: 'ts.worker.js', javascript: 'ts.worker.js', json: 'json.worker.js',
  css: 'css.worker.js', scss: 'css.worker.js', less: 'css.worker.js',
  html: 'html.worker.js', handlebars: 'html.worker.js', razor: 'html.worker.js',
};

const dark = matchMedia('(prefers-color-scheme: dark)');
let monacoLoading: Promise<Monaco> | undefined;
let monacoLoaded: Monaco | undefined;

function loadMonaco(): Promise<Monaco> {
  monacoLoading ??= (async () => {
    // Its stylesheets go where the page's strict rules let them (see cspstyles.ts).
    installStyleShim();
    installAttrShim();
    if (!document.querySelector(`link[href="${MONACO_CSS}"]`)) {
      document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: MONACO_CSS }));
    }
    // Workers from this site, as modules: the page's policy allows them (worker-src 'self').
    self.MonacoEnvironment = { getWorker: (_id, label) => new Worker(`/monaco/${WORKER_FILES[label] ?? 'editor.worker.js'}`, { type: 'module' }) };
    const url = MONACO_JS;
    const monaco: Monaco = await import(/* not bundled */ url);
    // One file at a time is open here, so what needs the rest of the project would be marked wrong. Syntax is still checked.
    try {
      const ts = monaco.typescript ?? monaco.languages.typescript;
      for (const defaults of [ts.typescriptDefaults, ts.javascriptDefaults]) defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSuggestionDiagnostics: true });
    } catch { /* a build without the TypeScript service */ }
    monaco.editor.setTheme(dark.matches ? 'vs-dark' : 'vs');
    monacoLoaded = monaco;
    return monaco;
  })().catch(e => {
    monacoLoading = undefined;
    throw new Error(`The editor could not be loaded from the manager (${(e as Error).message}).`);
  });
  return monacoLoading;
}
dark.addEventListener('change', () => monacoLoaded?.editor.setTheme(dark.matches ? 'vs-dark' : 'vs'));

/** A file as it is on the device (no rev) or in a commit. watch: the device says when it changes on its disk. */
export const read = (copy: { deviceId: string; path: string }, file: string, rev?: string, watch = false): Promise<RepoFile> =>
  ask(copy, 'read', { file, rev, watch: watch ? 1 : undefined }).then(answer => answer.file ?? { path: file, missing: true });

const unreadable = (file: RepoFile) => file.binary ? 'This file is not text, so there is nothing to show here.'
  : file.tooBig ? `This file is larger than ${Math.round((file.limit ?? 2 * 1024 * 1024) / 1024 / 1024)} MB, which is more than is shown here.` : '';

/** A file as it is on the device, to read and edit. step: the owner chose it, so Back returns from it. */
export function openFile(path: string, step = true): Promise<void> {
  const at = rs.open!;
  rs.here = parentOf(path);
  return showFile({ id: `file:${path}`, path, title: path, load: async () => ({ now: await read(at, path, undefined, true) }) }, false, step);
}

/** What a commit did to a file: before it on the left, after it on the right. */
export function openCommitFile(hash: string, change: RepoChange, step = true): Promise<void> {
  const at = rs.open!;
  const short = hash.slice(0, 7);
  return showFile({
    id: `commit:${hash}:${change.path}`, path: change.path, title: `${change.path} in ${short}`, fixed: `Left: before ${short}. Right: after it.`,
    load: async () => {
      const [before, now] = await Promise.all([read(at, change.from ?? change.path, `${hash}^`), read(at, change.path, hash)]);
      return { before, now };
    },
  }, false, step);
}

/** What the head branch did to a file since it split from the base. */
export function openCompareFile(result: RepoCompare, change: RepoChange, step = true): Promise<void> {
  const at = rs.open!;
  const from = result.mergeBase ?? result.baseTip;
  return showFile({
    id: `compare:${result.base}...${result.head}:${change.path}`, path: change.path, title: `${change.path} (${result.base} → ${result.head})`,
    fixed: result.mergeBase ? `Left: where ${result.head} split from ${result.base}. Right: on ${result.head}.` : `Left: on ${result.base}. Right: on ${result.head}.`,
    load: async () => {
      const [before, now] = await Promise.all([read(at, change.from ?? change.path, from), read(at, change.path, result.headTip)]);
      return { before, now };
    },
  }, false, step);
}

export async function showFile(spec: FileSpec, again = false, step = true): Promise<void> {
  if (!again && rs.shown?.id === spec.id && !rs.shown.failed) return void $('repos').classList.add('at-file');
  if (!again && !(await leaveFile())) return;
  const at = rs.open!;
  closeFile();
  const mine = ++rs.ticket;
  rs.shown = { id: spec.id, path: spec.path, title: spec.title, spec, loading: true };
  rs.wanted = null;
  redraw.address(step);
  $('repos').classList.add('at-file');
  renderFile();
  redraw.nav();
  try {
    const [monaco, sides] = await Promise.all([loadMonaco(), spec.load()]);
    if (mine !== rs.ticket) return;
    const problem = unreadable(sides.now) || (sides.before && unreadable(sides.before))
      || (sides.now.missing && (!sides.before || sides.before.missing) ? 'This file is not there any more.' : '');
    if (problem) rs.shown = { ...rs.shown!, loading: false, note: problem };
    else mount(monaco, spec, sides, at);
  } catch (e) {
    if (mine !== rs.ticket) return;
    rs.shown = { ...rs.shown!, loading: false, failed: true, note: (e as Error).message, error: true };
  }
  renderFile();
}

const typingOf = (editor: MonacoEditor): MonacoCodeEditor => editor.getModifiedEditor?.() ?? (editor as MonacoCodeEditor);

function mount(monaco: Monaco, spec: FileSpec, sides: { now: RepoFile; before?: RepoFile }, at: OpenCopy): void {
  const box = $('r-editor');
  box.hidden = false; // the editor measures its box as it is made
  $('r-file-note').hidden = true;
  const gone = !!sides.now.missing;
  const readOnly = !!spec.fixed || gone;
  // Two files can be open at once (the two sides), so each gets an address of its own.
  const address = (side: string) => monaco.Uri.from({ scheme: 'inmemory', path: `/${side}/${spec.path}` });
  const model: MonacoModel = monaco.editor.createModel(sides.now.text ?? '', undefined, address('now'));
  const options = { automaticLayout: true, readOnly, fontSize: narrow.matches ? 12 : 13, minimap: { enabled: false }, scrollBeyondLastLine: false, renderWhitespace: 'selection', fixedOverflowWidgets: true };
  let editor: MonacoEditor;
  let before: MonacoModel | undefined;
  if (sides.before) {
    before = monaco.editor.createModel(sides.before.text ?? '', undefined, address('before')) as MonacoModel;
    const diff = monaco.editor.createDiffEditor(box, {
      ...options, originalEditable: false, renderSideBySide: !narrow.matches, useInlineViewWhenSpaceIsLimited: true,
      hideUnchangedRegions: { enabled: true, contextLineCount: 4, minimumLineCount: 6 },
    });
    diff.setModel({ original: before, modified: model });
    editor = diff;
  } else {
    editor = monaco.editor.create(box, { ...options, model });
  }
  const file: Shown = rs.shown = {
    ...rs.shown!, loading: false, editor, model, before, readOnly, deviceId: at.deviceId, repo: at.path,
    version: sides.now.version, savedAt: model.getAlternativeVersionId(), dirty: false,
    about: spec.fixed ?? (gone ? 'Deleted here. Left: the last commit.' : ''),
  };
  model.onDidChangeContent(() => {
    // Undoing back to what was saved counts as unchanged again.
    const dirty = model.getAlternativeVersionId() !== file.savedAt;
    if (dirty === file.dirty && !file.said) return;
    file.dirty = dirty;
    file.said = '';
    if (rs.shown === file) renderFile();
  });
  const typing = typingOf(editor);
  typing.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
  if (!narrow.matches) typing.focus();
}

export function closeFile(): void {
  rs.ticket++;
  forgetDiffKey();
  const shown = rs.shown;
  if (shown?.editor) {
    shown.editor.dispose();
    shown.model?.dispose();
    shown.before?.dispose();
  }
  rs.shown = null;
  renderFile();
}

export function renderFile(): void {
  const file = rs.shown;
  $('r-file-name').textContent = file?.title ?? '';
  $('r-file-name').title = file?.path && rs.open ? fullPathOf(file.path) : '';
  const copy = $<HTMLButtonElement>('r-copy-path');
  copy.hidden = !file?.path || !rs.open;
  if (file?.path && rs.open) copy.title = `Copy its full path: ${fullPathOf(file.path)}`;
  const diff = !!file?.diff;
  $('r-diff').hidden = !diff;
  const text = diff ? '' : !file ? 'Choose a file on the left.' : file.loading ? 'Opening…' : file.note ?? '';
  $('r-file-note').hidden = !text;
  $('r-file-note').textContent = text;
  $('r-file-note').classList.toggle('error', !!file?.error);
  $('r-editor').hidden = !file?.editor;
  if (diff) renderDiff();
  redraw.commit();
  const state = $('r-file-state');
  // behind: changed on the device while it has unsaved edits here.
  const behind = !!(file?.editor && file.dirty && file.behind && !file.saving && !file.said);
  if (!diff) {
    state.textContent = !file?.editor ? '' : file.saving ? 'Saving…' : file.said
      || (behind ? 'Unsaved changes here, and it has changed on the device too' : file.dirty ? 'Unsaved changes' : file.about ?? '');
    state.classList.toggle('error', (!!file?.saidError && !!file.said) || behind);
  }
  const saveButton = $<HTMLButtonElement>('r-save');
  saveButton.hidden = !file?.editor || !!file.readOnly;
  saveButton.disabled = !file?.dirty || !!file.saving;
  const change = diff && rs.status?.changes?.find(c => c.path === file!.path);
  const discard = $<HTMLButtonElement>('r-discard');
  discard.hidden = !change || !discardable(change);
  discard.disabled = rs.discarding;
}

/** True when the file in the editor can be let go: nothing unsaved, or the owner said to discard it. */
export async function leaveFile(): Promise<boolean> {
  if (!rs.shown?.dirty) return true;
  const answer = await choose('Discard your edits?', `Your changes to ${rs.shown.path} on ${deviceName(rs.shown.deviceId ?? '')} have not been saved.`,
    [{ value: 'discard', label: 'Discard them', className: 'danger' }]);
  return answer === 'discard';
}

async function save(overwrite = false): Promise<void> {
  const file = rs.shown;
  if (!file?.editor || !file.model || file.readOnly || file.saving || (!file.dirty && !overwrite)) return;
  file.saving = true;
  file.said = '';
  renderFile();
  const text = file.model.getValue();
  const at = file.model.getAlternativeVersionId();
  let conflict: RepoFile | undefined;
  try {
    const answer = await act({ deviceId: file.deviceId!, path: file.repo! }, 'file', { file: file.path, text, version: overwrite ? undefined : file.version }, 'PUT');
    if (answer.file?.conflict) conflict = answer.file;
    else {
      file.version = answer.file?.version;
      file.behind = false;
      file.savedAt = at;
      file.dirty = file.model.getAlternativeVersionId() !== at; // typed on while it was being saved
      file.said = 'Saved';
      file.saidError = false;
    }
  } catch (e) {
    file.said = `Not saved: ${(e as Error).message}`;
    file.saidError = true;
  }
  file.saving = false;
  if (rs.shown !== file) return;
  renderFile();
  if (!conflict) return void redraw.status();
  // A session on the device edits these files too. Nothing was written; the owner decides which version stays.
  const answer = await choose('It changed on the device',
    `${file.path} ${conflict.missing ? 'was deleted' : 'was changed'} on ${deviceName(file.deviceId!)} after you opened it: by a session working there, or saved from another page. Your edits are still in the editor and have not been saved.`,
    [{ value: 'reload', label: 'Show theirs (drop mine)' }, { value: 'overwrite', label: 'Save mine over it', className: 'danger' }]);
  if (rs.shown !== file) return;
  if (answer === 'overwrite') return save(true);
  if (answer === 'reload' && file.spec) return showFile(file.spec, true);
}

/**
 * While a file is open here, follow what happens to it on the device. Untouched here, it is shown
 * as it is now; with unsaved edits it is left alone, and only said to have changed.
 */
export async function followFile(): Promise<void> {
  const file = rs.shown;
  if (!file?.editor || !file.model || file.readOnly || file.saving) return;
  if (file.following) return void (file.again = true);
  file.following = true;
  try {
    const now = await read({ deviceId: file.deviceId!, path: file.repo! }, file.path, undefined, true);
    if (rs.shown === file && !file.saving && file.dirty) {
      const behind = now.version !== file.version;
      if (!!file.behind !== behind) { file.behind = behind; renderFile(); }
    } else if (rs.shown === file && !file.saving && now.text !== undefined && now.version !== file.version) {
      const typing = typingOf(file.editor);
      const view = typing.saveViewState();
      file.model.setValue(now.text);
      typing.restoreViewState(view);
      Object.assign(file, { version: now.version, savedAt: file.model.getAlternativeVersionId(), dirty: false, behind: false, said: 'Updated: it changed on the device', saidError: false });
      renderFile();
    }
  } catch {
    // The device may be away for a moment; the next round tries again.
  }
  file.following = false;
  if (file.again) {
    file.again = false;
    if (rs.shown === file) void followFile();
  }
}

export function wireEditor(): void {
  $('r-save').addEventListener('click', () => void save());
  window.addEventListener('beforeunload', event => {
    if (!rs.shown?.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });
}
