// A task: its title, what needs doing, its project and status, the repositories it needs (picked
// from the devices' lists where the manager has them, or chosen with AI), the skills every session
// for it gets, whether its session is kept working until it reports, its sessions (open, its
// summary, continue, ask for the report, move to another device, take off), and its notes. Run, Review, Archive and Delete act at once; the
// rest is saved with Save.
import type { BoardTask, TaskStatus } from '../../../src/shared/protocol/index.ts';
import { h, setText, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { ago, sessionName } from '../logic/sessions.ts';
import type { TaskFields } from '../logic/work.ts';
import { COLUMNS, repoGroups, repoKeyName, taskChanges } from '../logic/work.ts';
import { app, deviceById, sessionById, status } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { knownRepos, repoBoard, work } from '../app/work.ts';
import { check, field, hint, lazy, makeDialog, sureButton } from '../ui/dialog.ts';
import { skillPicker } from '../ui/skillpick.ts';
import { continuable, openContinue } from './continue.ts';
import { TaskNotes } from './tasknotes.ts';
import { reviewTask, runTasks } from '../views/work/run.ts';
import { openMove } from './move.ts';
import { forgetSummaries, onSummaries, summaryBlock, summaryButton } from './tasksummary.ts';

/** The task in the dialog; a new one has no id yet. */
let editing: (Partial<BoardTask> & { companyId: string }) | null = null;
let repos: string[] = [];
let choosing: { busy: boolean; why?: string; error?: string } | null = null;
let onClose: () => void = () => {};

const parts = lazy(() => {
  const title = h('input', { maxLength: 200, required: true, autocomplete: 'off' });
  const description = h('textarea', { rows: 5, maxLength: 20_000, placeholder: 'What needs doing' });
  const project = h('select');
  const state = h('select');
  const repoChips = h('span', { className: 'chips' });
  const addRepo = h('select', { attrs: { 'aria-label': 'Add a repository' } });
  const aiRepos = h('button', { type: 'button', className: 'subtle', textContent: 'Choose with AI' });
  const reposHint = hint();
  const skills = skillPicker();
  const keep = check('Keep it working until it is finished (its session is told to carry on when it stops before its report)');
  const attention = h('p', { className: 'attention', hidden: true });
  const made = hint();
  const sessions = h('ul', { className: 'task-sessions' });
  const notes: TaskNotes = new TaskNotes(message => dialog.error(message), () => dialog.close());
  const dialog = makeDialog({ id: 'task-dialog', title: '', className: 'wide-dialog', submit: 'Save', onSubmit: () => save() },
    attention, field('Title', title), field('What needs doing', description),
    h('div', { className: 'field-pair' }, field('Project', project), field('Status', state)),
    h('div', { className: 'task-repos' }, h('span', { className: 'field-name', textContent: 'Repositories' }), repoChips, h('span', { className: 'with-button' }, addRepo, aiRepos), reposHint),
    h('div', { className: 'skills-row' }, h('span', { className: 'field-name', textContent: 'Skills every session for it gets' }), skills.element),
    keep.label, sessions, notes.element, made);
  const run = h('button', { type: 'button', textContent: 'Run', title: 'Start an AI session for it (or give it to the overseer)' });
  const review = h('button', { type: 'button', textContent: 'Review with AI', title: 'Have its work reviewed: in a session that did it, or a new one with another AI' });
  const archive = h('button', { type: 'button', className: 'subtle' });
  const remove = sureButton('Delete', 'Delete it?', () => deleteTask(), 'subtle');
  dialog.extra.append(run, review, archive, remove);
  addRepo.addEventListener('change', () => { if (addRepo.value && !repos.includes(addRepo.value)) repos.push(addRepo.value); renderRepos(); });
  project.addEventListener('change', renderRepos);
  aiRepos.addEventListener('click', () => void chooseRepos());
  run.addEventListener('click', () => {
    const task = saved();
    if (!task) return;
    dialog.close();
    // With the repositories, skills and seeing it through as they are here, saved or not.
    void runTasks([{ ...task, repos: [...repos], skills: skills.get(), keepGoing: keep.box.checked }]);
  });
  review.addEventListener('click', () => {
    const task = saved();
    if (!task) return;
    const usable = continuable(task);
    if (usable.length) return openContinue(task, usable.at(-1)!.id, true, elsewhere, text => dialog.error(text));
    elsewhere(task);
  });
  archive.addEventListener('click', async () => {
    const task = saved();
    if (!task) return;
    archive.disabled = true;
    try { await api('PATCH', path`/api/tasks/${task.id}`, { archived: !task.archivedAt }); } catch (e) { dialog.error((e as Error).message); }
    archive.disabled = false;
  });
  dialog.dialog.addEventListener('close', () => {
    // Closed to open another task, it is open again by the time this is told.
    if (dialog.dialog.open) return;
    choosing = null;
    editing = null;
    onClose();
  });
  return { dialog, title, description, project, state, repoChips, addRepo, aiRepos, reposHint, skills, keep, attention, made, sessions, notes, run, review, archive, remove };
});

onSummaries(() => { const task = saved(); if (task && parts().dialog.dialog.open) fill(task); });

/** The task in the dialog, as the manager last sent it. */
const saved = (): BoardTask | undefined => (editing?.id === undefined ? undefined : work.now.tasks.find(t => t.id === editing!.id));

function elsewhere(task: BoardTask): void {
  parts().dialog.close();
  void reviewTask({ ...task, repos: [...repos], skills: parts().skills.get() });
}

function renderRepos(): void {
  const p = parts();
  if (!editing) return;
  const groups = repoGroups(knownRepos());
  const nameOf = (key: string) => groups.get(key)?.name ?? repoKeyName(key);
  const company = work.now.companies.find(c => c.id === editing!.companyId);
  const project = work.now.projects.find(x => x.id === p.project.value);
  p.repoChips.replaceChildren(...repos.map(key => h('span', { className: 'chip', title: key }, nameOf(key),
    h('button', { type: 'button', className: 'chip-off', textContent: '×', title: `The task does not need ${nameOf(key)}`, on: { click: () => { repos = repos.filter(k => k !== key); renderRepos(); } } }))));
  // The project's and the company's first, then every other one the devices have.
  const left = (key: string) => !repos.includes(key);
  const own = [...new Set([...(project?.repos ?? []), ...(company?.repos ?? [])])].filter(left);
  const others = [...groups.keys()].filter(key => left(key) && !own.includes(key));
  const byName = (a: string, b: string) => nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base' });
  const option = (key: string) => h('option', { value: key, textContent: nameOf(key), title: key });
  p.addRepo.replaceChildren(h('option', { value: '', textContent: own.length || others.length ? (repos.length ? 'Add…' : 'Add a repository…') : 'No repositories to add' }),
    ...(own.length ? [h('optgroup', { label: company?.name ?? '' }, ...own.sort(byName).map(option))] : []),
    ...(others.length ? [h('optgroup', { label: 'Other repositories' }, ...others.sort(byName).map(option))] : []));
  p.addRepo.value = '';
  p.addRepo.disabled = !own.length && !others.length;
  show(p.aiRepos, !!app.state.assistant?.available);
  p.aiRepos.disabled = !!choosing?.busy;
  setText(p.aiRepos, choosing?.busy ? 'Choosing…' : 'Choose with AI');
  p.reposHint.classList.toggle('error', !!choosing?.error);
  p.reposHint.textContent = choosing?.error || choosing?.why || (repos.length ? 'A session for it works in these.'
    : project?.repos.length === 1 ? `None named: a session for it starts in ${project.name}'s repository.`
      : project?.repos.length ? `None named: a session for it gets ${project.name}'s ${project.repos.length} repositories and works out which the task concerns.`
        : 'None named: a session for it starts in the folder you choose.');
}

async function chooseRepos(): Promise<void> {
  const p = parts();
  if (!editing) return;
  const asked = choosing = { busy: true };
  renderRepos();
  try {
    const answer = await api<{ repos: string[]; why?: string }>('POST', '/api/tasks/suggest-repos', {
      companyId: editing.companyId, projectId: p.project.value || undefined, title: p.title.value, description: p.description.value,
    });
    if (choosing !== asked) return;
    repos = answer.repos;
    choosing = { busy: false, why: answer.repos.length ? answer.why ?? '' : `It found none the task clearly needs${answer.why ? `: ${answer.why}` : '.'}` };
  } catch (e) {
    if (choosing === asked) choosing = { busy: false, error: (e as Error).message };
  }
  renderRepos();
}

/** The parts others can change while it is open: its attention line, sessions, notes and archive. */
function fill(task: BoardTask): void {
  const p = parts();
  const now = Date.now();
  p.made.textContent = `Added by ${task.createdBy} ${ago(task.createdAt, now)}.${task.archivedAt ? ` Archived ${ago(task.archivedAt, now)}.` : ''}`;
  show(p.archive, task.status === 'done');
  setText(p.archive, task.archivedAt ? 'Unarchive' : 'Archive');
  show(p.attention, !!task.attention);
  p.attention.textContent = task.attention ? `Needs you: ${task.attention} Open the session to answer it.` : '';
  show(p.review, task.sessionIds.length > 0);
  show(p.run, task.status !== 'done');
  p.notes.show(task);
  const working = task.sessionIds.map(id => sessionById(id)).filter(s => !!s);
  p.sessions.replaceChildren(...working.map(s => {
    const [cls, label] = status(s);
    const usable = !s.movedTo && !s.external;
    const button = (text: string, title: string, act: () => void, className = '') => h('button', { type: 'button', className, textContent: text, title, on: { click: act } });
    const ask = button('Ask for report', 'Ask this session for its report now; its answer is written on the task and moves it along', async () => {
      ask.disabled = true;
      ask.textContent = 'Asked';
      try { await api('POST', path`/api/tasks/${task.id}/ask-report`, { sessionId: s.id }); } catch (e) { ask.disabled = false; ask.textContent = 'Ask for report'; p.dialog.error((e as Error).message); }
    });
    return h('li', { className: 'task-session' },
      h('span', { className: `badge ${s.provider}`, textContent: s.provider }),
      h('span', { className: 'task-session-name', textContent: `${sessionName(s)} on ${deviceById(s.deviceId)?.name ?? 'a device'}` }),
      h('span', { className: `pill ${cls}`, textContent: label }),
      button('Open', 'Open the session', () => { p.dialog.close(); nav.openSession(s.id); }),
      usable ? button('Continue', 'Ask this session for more work on the task, or to review its work; its report is written on the task',
        () => openContinue(task, s.id, false, elsewhere, text => p.dialog.error(text))) : null,
      usable ? ask : null,
      summaryButton(s.id),
      !s.external?.background ? button('Move', 'Continue this work on another device, in another folder or with another AI',
        () => { p.dialog.close(); openMove(s.id); }) : null,
      button('Take off', 'The session stays as it is; it is only no longer named on this task', () => {
        api('PATCH', path`/api/tasks/${task.id}`, { unlinkSession: s.id }).catch(e => p.dialog.error((e as Error).message));
      }, 'subtle'),
      summaryBlock(s.id));
  }));
  show(p.sessions, working.length > 0);
}

async function save(): Promise<void> {
  const p = parts();
  if (!editing) return;
  const fields: TaskFields = {
    title: p.title.value, description: p.description.value, status: p.state.value as TaskStatus, projectId: p.project.value || null,
    repos, skills: p.skills.get(), keepGoing: p.keep.box.checked,
  };
  if (editing.id === undefined) {
    await api('POST', '/api/tasks', { ...fields, companyId: editing.companyId, projectId: fields.projectId ?? undefined });
    return;
  }
  const changes = taskChanges(editing, fields);
  if (Object.keys(changes).length) await api('PATCH', path`/api/tasks/${editing.id}`, changes);
  // A note written and not added yet is kept too.
  if (p.notes.pending() && !(await p.notes.addNote())) throw new Error('The task is saved; the note could not be added.');
}

async function deleteTask(): Promise<void> {
  const task = saved();
  if (!task) return;
  await api('DELETE', path`/api/tasks/${task.id}`).then(() => parts().dialog.close(), e => parts().dialog.error((e as Error).message));
}

/** Opens a task, or a new one in this company (and project). `closed` is told when it closes. */
export function openTask(task: BoardTask | null, at: { companyId: string; projectId?: string }, closed: () => void = () => {}): void {
  const p = parts();
  onClose = () => {};
  if (p.dialog.dialog.open) p.dialog.close();
  onClose = closed;
  editing = task ? { ...task } : { companyId: at.companyId, projectId: at.projectId, status: 'todo' };
  repos = [...(task?.repos ?? [])];
  choosing = null;
  forgetSummaries();
  p.dialog.heading.textContent = task ? `Task #${task.id}` : 'New task';
  p.title.value = task?.title ?? '';
  p.description.value = task?.description ?? '';
  const company = work.now.companies.find(c => c.id === editing!.companyId);
  p.project.replaceChildren(h('option', { value: '', textContent: `${company?.name ?? ''} (no project)` }),
    ...work.now.projects.filter(x => x.companyId === editing!.companyId).map(x => h('option', { value: x.id, textContent: x.name })));
  p.project.value = editing.projectId ?? '';
  p.state.replaceChildren(...COLUMNS.map(([value, label]) => h('option', { value, textContent: label })));
  p.state.value = (editing.status ?? 'todo') as TaskStatus;
  p.skills.set(task?.skills ?? []);
  p.keep.box.checked = !!task?.keepGoing;
  p.notes.reset(task);
  for (const b of [p.run, p.review, p.archive, p.remove]) show(b, !!task);
  if (p.dialog.submit) p.dialog.submit.textContent = task ? 'Save' : 'Add task';
  p.sessions.replaceChildren();
  show(p.sessions, false);
  show(p.attention, false);
  p.made.textContent = '';
  renderRepos();
  if (task) fill(task);
  p.dialog.open();
  if (!task) p.title.focus();
  // The repositories the devices have, for the list to add from.
  if (!knownRepos()) void repoBoard().then(() => { if (editing) renderRepos(); });
}

/** The task shown (if any) as the manager now has it: its sessions, notes and buttons follow. */
export function taskChanged(): void {
  const p = parts();
  if (!p.dialog.dialog.open || editing?.id === undefined) return;
  const task = saved();
  if (task) fill(task);
  renderRepos();
}

/** The id of the task open, if any. */
export const openTaskId = (): number | undefined => (editing?.id !== undefined && parts().dialog.dialog.open ? editing.id : undefined);
