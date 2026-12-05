// Go to file (Ctrl+P), as in VS Code: every file in the copy (what git ignores left out), found by
// the letters typed in order anywhere in its path; nothing typed shows the changed files first.
import { $, h } from '../../lib/dom.ts';
import { findFiles } from '../../logic/repoboard.ts';
import { lazy } from '../../ui/dialog.ts';
import { ask, deviceOf, leads, place, rs } from './state.ts';
import type { OpenCopy } from './state.ts';
import { openFile } from './editor.ts';
import { reveal } from './files.ts';

let list: { at: OpenCopy; paths?: string[]; truncated?: boolean; readAt?: number; loading?: boolean; error?: string } | null = null;
let matches: { path: string; at: number[] }[] = [];
let picked = 0;

const parts = lazy(() => {
  const input = h('input', { type: 'search', autocomplete: 'off', spellcheck: false, placeholder: 'Go to file', attrs: { 'aria-label': 'File name' } });
  const say = h('p', { className: 'hint' });
  const items = h('ul', { className: 'find-list', attrs: { role: 'listbox' } });
  const dialog = h('dialog', { id: 'repo-find-dialog', className: 'find-dialog' }, input, say, items);
  document.body.append(dialog);
  input.addEventListener('input', () => { picked = 0; render(); });
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (matches.length) picked = (picked + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
      showPicked();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const match = matches[picked];
      if (!match) return;
      // Ctrl+Enter: in a new browser tab instead.
      if (event.ctrlKey || event.metaKey) window.open(place(rs.open, { file: match.path }), '_blank', 'noopener');
      else goToFile(match.path);
    }
  });
  // A click beside the box closes it, as Esc does.
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  return { dialog, input, say, items };
});

function showPicked(): void {
  [...parts().items.querySelectorAll<HTMLElement>('.find-item')].forEach((item, i) => {
    item.setAttribute('aria-selected', String(i === picked));
    if (i === picked) item.scrollIntoView({ block: 'nearest' });
  });
}

function goToFile(path: string): void {
  parts().dialog.close();
  if ($('rs-files').classList.contains('open')) reveal(path);
  void openFile(path);
}

function render(): void {
  const p = parts();
  const query = p.input.value.replace(/\s+/g, '');
  const paths = list?.paths;
  p.say.classList.toggle('error', !!list?.error);
  if (list?.error) { p.say.textContent = list.error; matches = []; }
  else if (!paths) { p.say.textContent = 'Reading the list of files…'; matches = []; }
  else if (!query) {
    matches = (rs.status?.changes ?? []).filter(c => c.kind !== 'deleted').slice(0, 50).map(c => ({ path: c.path, at: [] }));
    p.say.textContent = `${paths.length.toLocaleString()}${list!.truncated ? '+' : ''} files. Type part of a name: its letters, in order, anywhere in the path.${matches.length ? ' Changed files first:' : ''}`;
  } else {
    matches = findFiles(query, paths);
    p.say.textContent = matches.length ? '' : 'No file matches.';
  }
  picked = Math.min(picked, Math.max(matches.length - 1, 0));
  const marked = (text: string, offset: number, at: number[]) => [...text].map((ch, i) => (at.includes(offset + i) ? h('mark', { textContent: ch }) : ch));
  p.items.replaceChildren(...matches.map((m, i) => {
    const slash = m.path.lastIndexOf('/');
    const item = h('a', { className: 'find-item', attrs: { role: 'option', 'aria-selected': String(i === picked) } },
      h('span', { className: 'find-name' }, ...marked(m.path.slice(slash + 1), slash + 1, m.at)),
      slash < 0 ? null : h('span', { className: 'find-dir' }, ...marked(m.path.slice(0, slash), 0, m.at)));
    item.addEventListener('mousemove', () => { if (picked !== i) { picked = i; showPicked(); } });
    return h('li', {}, leads(item, place(rs.open, { file: m.path }), () => goToFile(m.path)));
  }));
}

export function findFile(): void {
  const at = rs.open;
  if (!at || !deviceOf()?.findFiles) return;
  // Read again when it is a while since: sessions add files.
  if (list?.at !== at || list.error || (list.readAt && Date.now() - list.readAt > 30_000)) {
    list = { at, loading: true, paths: list?.at === at ? list.paths : undefined };
    ask(at, 'files').then(answer => ({ at, paths: answer.paths ?? [], truncated: answer.truncated, readAt: Date.now() }), (e: Error) => ({ at, error: e.message }))
      .then(readNow => { if (list?.at === at) { list = readNow; render(); } });
  }
  const p = parts();
  p.input.value = '';
  picked = 0;
  render();
  if (!p.dialog.open) p.dialog.showModal();
  p.input.focus();
}

export function wireFind(): void {
  $('r-find').addEventListener('click', findFile);
  // Ctrl+P while a repository is open here, the editor included; printing is left alone elsewhere.
  document.addEventListener('keydown', event => {
    if (!rs.visible || !rs.open || event.key.toLowerCase() !== 'p' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    if (document.querySelector('dialog[open]:not(#repo-find-dialog)')) return;
    event.preventDefault();
    event.stopPropagation();
    findFile();
  }, true);
}
