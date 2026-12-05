// Parts of the app that come in later versions: their place in the top bar is kept, and they say
// what they will do. Repos, the Companies board, Skills and Ask.
import { $, h } from '../lib/dom.ts';
import { hint, lazy, makeDialog } from '../ui/dialog.ts';

const ABOUT = {
  skills: ['Skills', 'Your instructions for kinds of work, kept here and given to sessions in their prompt: written by you or drafted with AI, with a version per CLI.'],
  ask: ['Ask about your sessions', 'Questions about your sessions, answered by the manager\'s AI from each session\'s summary and latest messages.'],
  repos: ['Repos', 'Every git repository on every computer: its changes, history and files, an editor, commits line by line, branches and compare.'],
  work: ['Companies', 'Companies, projects and a task board whose tasks can be handed to AI sessions, with their reports landing back on the task.'],
} as const;

export type Later = keyof typeof ABOUT;

const dialog = lazy(() => {
  const about = hint();
  const d = makeDialog({ id: 'soon-dialog', title: '' }, about, hint('Coming soon: it is part of a later version of Session Manager.', 'hint soon'));
  return { d, about };
});

export function openSoon(what: Later): void {
  const { d, about } = dialog();
  d.heading.textContent = ABOUT[what][0];
  about.textContent = ABOUT[what][1];
  d.open();
}

/** A view of its own that comes later (Repos, Companies): what it will be, in its place. */
export function showSoonView(what: 'repos' | 'work'): void {
  const view = $(what);
  if (view.childElementCount) return;
  view.append(h('div', { className: 'soon-view' },
    h('h1', { textContent: ABOUT[what][0] }),
    h('p', { textContent: ABOUT[what][1] }),
    h('p', { className: 'hint', textContent: 'Coming soon: it is part of a later version of Session Manager.' })));
}
