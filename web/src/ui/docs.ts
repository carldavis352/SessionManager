// The Docs tab: the documents a session wrote for the owner (reports, notes, plans) in a folder of
// its own on its device, newest first as its worker lists them (looked at every few seconds while
// it runs). The one open shows its text, as Markdown where it is that, with Copy and Download; a
// file that is not text can only be downloaded. It is read again when it changes.
import type { DocFile, DocInfo, SessionInfo } from '../../../src/shared/protocol/index.ts';
import { api, path as apiPath } from '../lib/api.ts';
import { copyText } from '../lib/copy.ts';
import { $, h, setText, show } from '../lib/dom.ts';
import { docName, docProblem, docType, docView, newestFirst, sizeText } from '../logic/docs.ts';
import { ago } from '../logic/sessions.ts';
import { current, deviceOf } from '../app/state.ts';
import { markdown } from './markdown.ts';

const pane = $('pane-docs');
const list = h('ul', { className: 'docs-list', attrs: { 'aria-label': 'Documents' } });
const note = h('p', { className: 'hint docs-note' });
const name = h('h2', { className: 'doc-name' });
const meta = h('span', { className: 'hint' });
const copy = h('button', { type: 'button', className: 'subtle', textContent: 'Copy', title: 'Copy its text' });
const download = h('button', { type: 'button', className: 'subtle', textContent: 'Download', title: 'Save it as a file' });
const problem = h('p', { className: 'hint doc-problem', hidden: true });
const body = h('div', { className: 'doc-body' });
const shown = h('section', { className: 'doc-shown', hidden: true },
  h('div', { className: 'doc-head' }, name, meta, copy, download), problem, body);
pane.append(h('div', { className: 'docs-view' }, h('div', { className: 'docs-side' }, note, list), shown));

/** The document open: which session's, which file, as read (and the version of it that was read). */
let open: { sessionId: string; path: string; at?: string; doc?: DocFile; error?: string; loading?: boolean } | null = null;
let listKey = '';
let visible = false;

/** Whether a session has a Docs tab at all: an AI session the app runs, on a device that keeps documents. */
export const hasDocs = (s: SessionInfo | undefined): boolean => !!s && !s.external && !!deviceOf(s)?.docs && !['tmux', 'powershell'].includes(s.provider);

async function read(sessionId: string, path: string, at: string | undefined): Promise<void> {
  open = { sessionId, path, at, loading: true, ...(open?.sessionId === sessionId && open.path === path ? { doc: open.doc } : {}) };
  renderDoc();
  try {
    const doc = await api<DocFile>('GET', `${apiPath`/api/sessions/${sessionId}/doc`}?path=${encodeURIComponent(path)}`);
    if (open?.sessionId === sessionId && open.path === path) open = { sessionId, path, at, doc };
  } catch (e) {
    if (open?.sessionId === sessionId && open.path === path) open = { sessionId, path, at, error: (e as Error).message };
  }
  renderDoc();
}

function renderDoc(): void {
  show(shown, !!open);
  if (!open) return;
  setText(name, docName(open.path));
  name.title = open.path;
  const doc = open.doc;
  setText(meta, doc ? sizeText(doc.size) : '');
  const view = doc ? docView(doc) : 'none';
  copy.disabled = view === 'none';
  download.disabled = !doc || (doc.text === undefined && doc.data === undefined);
  const why = open.error ?? (doc ? docProblem(doc) : open.loading ? 'Reading…' : '');
  show(problem, !!why);
  setText(problem, why);
  if (view === 'markdown') body.replaceChildren(h('div', { className: 'md' }, markdown(doc!.text!)));
  else if (view === 'text') body.replaceChildren(h('pre', { className: 'doc-text', textContent: doc!.text! }));
  else if (!open.loading) body.replaceChildren();
}

function renderList(s: SessionInfo): void {
  const docs = newestFirst(s.docs ?? []);
  const now = Date.now();
  const key = JSON.stringify([s.id, docs, open?.path, Math.floor(now / 30_000)]);
  if (key === listKey) return;
  listKey = key;
  setText(note, docs.length ? 'What it wrote for you, newest first.'
    : 'Nothing yet. When it writes a report, notes, a plan or a draft for you, it is listed here.');
  list.replaceChildren(...docs.map(d => h('li', {},
    h('button', {
      type: 'button', className: `doc-row${open?.path === d.path ? ' open' : ''}`, title: d.path,
      attrs: { 'aria-current': String(open?.path === d.path) }, on: { click: () => void read(s.id, d.path, d.at) },
    }, h('span', { className: 'doc-row-name', textContent: d.path }), h('span', { className: 'hint', textContent: `${sizeText(d.size)} · ${ago(d.at, now)}` })))));
}

/** Brings the tab up to date with the session open: its list, and the one open read again if it changed. */
export function renderDocs(): void {
  const s = current();
  if (!s || !visible) return;
  if (open && open.sessionId !== s.id) open = null;
  renderList(s);
  const docs = s.docs ?? [];
  if (open) {
    const now: DocInfo | undefined = docs.find(d => d.path === open!.path);
    if (now && now.at !== open.at && !open.loading) void read(s.id, now.path, now.at);
    else if (!now && open.doc && !open.doc.missing) open = { ...open, doc: { ...open.doc, missing: true, text: undefined } };
  } else if (docs.length) {
    // The newest opens by itself.
    const first = newestFirst(docs)[0]!;
    void read(s.id, first.path, first.at);
  }
  renderDoc();
}

export const docsPane = {
  shown(): void { visible = true; listKey = ''; renderDocs(); },
  hidden(): void { visible = false; },
  reset(): void { open = null; listKey = ''; body.replaceChildren(); renderDoc(); },
};

copy.addEventListener('click', async () => {
  const text = open?.doc?.text;
  if (text === undefined) return;
  copy.textContent = (await copyText(text)) ? 'Copied' : 'Could not copy';
  setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
});

download.addEventListener('click', () => {
  const doc = open?.doc;
  if (!doc) return;
  const bytes = doc.text !== undefined ? new TextEncoder().encode(doc.text)
    : Uint8Array.from(atob(doc.data ?? ''), c => c.charCodeAt(0));
  // Saved, never opened here: a file a session wrote is not run on this page.
  const url = URL.createObjectURL(new Blob([bytes], { type: docType(doc.path) }));
  const link = document.createElement('a');
  link.href = url;
  link.download = docName(doc.path);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});
