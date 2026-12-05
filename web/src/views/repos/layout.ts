// The Repos view's frame, made once: the repositories on the left (filter, grouping, order); for the
// copy open, its heading (where it is filed, branch, fetch/pull/push, New session here), its
// sections (Changes with the commit box, Branches, Compare, History, Files), and the file or
// change on show. The parts fill these in by id.
import { $, h, icon } from '../../lib/dom.ts';

const SIDE_TOGGLE = () => icon('', '0 0 16 16', [{ d: 'M3.5 2.5h9a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM6.5 3v10' }]);

export const SECTIONS = ['changes', 'branches', 'compare', 'history', 'files'] as const;
export type Section = (typeof SECTIONS)[number];
export const TITLES: Record<Section, string> = { changes: 'Changes', branches: 'Branches', compare: 'Compare', history: 'History', files: 'Files' };

function section(name: Section, ...more: Node[]): HTMLElement {
  return h('section', { className: 'rsec', id: `rs-${name}` },
    h('button', { type: 'button', className: 'rsec-head', attrs: { 'aria-expanded': 'true' } },
      h('span', { className: 'fold', textContent: '▾', attrs: { 'aria-hidden': 'true' } }), h('span', { textContent: TITLES[name] }), h('span', { className: 'rsec-count' })),
    h('div', { className: 'rsec-body' }), ...more);
}

function sideList(): HTMLElement {
  const option = (value: string, text: string) => h('option', { value, textContent: text });
  return h('aside', { className: 'sidebar repo-side', attrs: { 'aria-label': 'Repositories' } },
    h('div', { className: 'with-button' },
      h('input', { id: 'r-filter', type: 'search', placeholder: 'Filter repositories', autocomplete: 'off', title: 'Filter by name, company, device or branch', attrs: { 'aria-label': 'Filter repositories by name, device or branch' } }),
      h('button', { type: 'button', id: 'r-refresh', textContent: 'Refresh', title: 'Ask every device again' })),
    h('label', { className: 'check' }, h('input', { type: 'checkbox', id: 'r-changed' }), ' Only with uncommitted or unpushed work'),
    h('div', { className: 'repo-options' },
      h('label', { className: 'inline' }, 'Group by', h('select', { id: 'r-by' }, option('company', 'Company and project'), option('device', 'Device'), option('repo', 'Repository'))),
      h('label', { className: 'inline' }, 'Sort by', h('select', { id: 'r-sort' }, option('name', 'Name'), option('changes', 'Most uncommitted work'), option('recent', 'Latest commit')))),
    h('p', { className: 'error', id: 'r-error', hidden: true, attrs: { role: 'alert' } }),
    h('div', { id: 'r-list' }),
    h('ul', { className: 'repo-notes', id: 'r-notes' }));
}

function head(): HTMLElement {
  return h('div', { className: 'session-head' },
    h('button', { type: 'button', className: 'back', id: 'r-back', attrs: { 'aria-label': 'Back to repositories' }, textContent: '‹' }),
    h('div', { className: 'session-meta' },
      h('h1', { id: 'r-title' }), h('p', { id: 'r-sub' }), h('p', { className: 'sync-said', id: 'r-sync-said', hidden: true, attrs: { role: 'status' } })),
    h('div', { className: 'filed', id: 'r-filed' },
      h('span', { className: 'filed-in', id: 'r-in' }),
      h('select', { id: 'r-add-to', attrs: { 'aria-label': 'Add this repository to a company or project' } })),
    h('div', { className: 'actions' },
      h('button', { type: 'button', className: 'branch-button', id: 'r-branch', attrs: { 'aria-haspopup': 'dialog' } }),
      h('span', { className: 'sync', id: 'r-sync', hidden: true },
        h('button', { type: 'button', id: 'r-fetch', textContent: 'Fetch' }),
        h('button', { type: 'button', id: 'r-pull', textContent: 'Pull' }),
        h('button', { type: 'button', id: 'r-push', textContent: 'Push' })),
      h('button', { type: 'button', id: 'r-session', className: 'primary', textContent: 'New session here', title: 'Start an AI session in this repository on this device' })));
}

function commitBox(): HTMLElement {
  return h('form', { className: 'commit-box', id: 'r-commit', hidden: true },
    h('input', { id: 'r-summary', maxLength: 500, autocomplete: 'off', placeholder: 'Summary (required)', attrs: { 'aria-label': 'Summary of the commit' } }),
    h('textarea', { id: 'r-description', rows: 2, placeholder: 'Description', attrs: { 'aria-label': 'Description of the commit' } }),
    h('div', { className: 'commit-ai' },
      h('button', { type: 'button', id: 'r-draft', textContent: 'Write with AI', title: 'Have an AI CLI on this device write the message from the files and lines chosen' }),
      h('select', { id: 'r-ai', attrs: { 'aria-label': 'Which AI writes it' } })),
    h('button', { type: 'submit', className: 'primary', id: 'r-commit-go', textContent: 'Commit' }),
    h('p', { className: 'hint', id: 'r-commit-note', attrs: { role: 'status' } }));
}

function fileSide(): HTMLElement {
  const toggle = h('button', { type: 'button', className: 'side-toggle', id: 'r-nav-toggle', attrs: { 'aria-expanded': 'true' } }, SIDE_TOGGLE());
  return h('div', { className: 'repo-file' },
    h('div', { className: 'file-head' },
      h('button', { type: 'button', className: 'back', id: 'r-file-back', textContent: '‹', attrs: { 'aria-label': 'Back to the list' } }),
      toggle,
      h('span', { className: 'file-name', id: 'r-file-name' }),
      h('button', { type: 'button', className: 'copy-path subtle', id: 'r-copy-path', hidden: true, textContent: 'Copy path' }),
      h('span', { className: 'hint', id: 'r-file-state', attrs: { role: 'status' } }),
      h('button', { type: 'button', id: 'r-discard', hidden: true, textContent: 'Discard…' }),
      h('button', { type: 'button', id: 'r-save', className: 'primary', disabled: true, textContent: 'Save', title: 'Save to the device (Ctrl+S)' })),
    h('p', { className: 'file-note', id: 'r-file-note', textContent: 'Choose a file on the left.' }),
    // The editor's host: what the CSP shims act on (logic/editorscope.ts).
    h('div', { className: 'editor', id: 'r-editor', hidden: true, data: { editorHost: '' } }),
    h('div', { className: 'diff', id: 'r-diff', hidden: true }));
}

/** Builds the view inside #repos. */
export function buildLayout(): void {
  const nav = h('div', { className: 'repo-nav' },
    h('div', { className: 'nav-top' },
      h('button', { type: 'button', className: 'find-file', id: 'r-find', title: 'Find a file in this repository by name' },
        h('span', { textContent: 'Go to file…' }), h('kbd', { textContent: 'Ctrl+P' })),
      h('button', { type: 'button', className: 'layout-toggle subtle', id: 'r-layout' }, icon('', '0 0 16 16', [{ d: 'M2.5 3.5h11M2.5 8h11M2.5 12.5h11' }]))),
    // In the tabs layout, the sections one at a time, chosen here.
    h('div', { className: 'rtabs', id: 'r-tabs', hidden: true, attrs: { role: 'tablist', 'aria-label': 'What to show' } },
      ...SECTIONS.map(name => h('button', { type: 'button', role: 'tab', data: { section: name } }, h('span', { textContent: TITLES[name] }), h('span', { className: 'rsec-count' })))),
    section('changes', commitBox()), section('branches'), section('compare'), section('history'), section('files'));
  $('repos').classList.add('repos-view');
  $('repos').replaceChildren(sideList(),
    h('main', { className: 'detail' },
      h('div', { className: 'empty', id: 'r-empty' }, h('p', { textContent: 'Choose a repository to see its uncommitted changes, its history and its files.' })),
      h('section', { className: 'repo', id: 'repo', hidden: true }, head(), h('div', { className: 'repo-trust', id: 'r-trust', hidden: true }), h('div', { className: 'repo-body', id: 'r-body' }, nav, fileSide()))));
}
