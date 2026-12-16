// The Companies view: the owner's companies with their projects on the left, and the one chosen as
// a board of its tasks, with its repositories and the sessions at work for it beside. Addresses:
// /companies, /companies/<company>[/<project>][?task=<n>] (a task open on its board). On a phone
// the list and the board are one at a time. Only what changed is redrawn: the list when what it
// shows changed, the board card by card.
import type { BoardTask, SessionInfo } from '../../../../src/shared/protocol/index.ts';
import { $, h, setText, show } from '../../lib/dom.ts';
import { api, path } from '../../lib/api.ts';
import { loadJson, saveJson } from '../../lib/storage.ts';
import { plural, sessionName } from '../../logic/sessions.ts';
import type { Scope } from '../../logic/work.ts';
import { repoAddress } from '../../logic/repoboard.ts';
import { commitsAs, looseRepos, openCount, readWorkPlace, repoGroups, repoKeyName, tasksIn, toDo, workAddress } from '../../logic/work.ts';
import { app, deviceById, onChange, sessionById, status } from '../../app/state.ts';
import { nav } from '../../app/nav.ts';
import { knownRepos, onWork, repoBoard, work } from '../../app/work.ts';
import { lazy } from '../../ui/dialog.ts';
import { openTask, openTaskId, taskChanged } from '../../dialogs/task.ts';
import { openInstructions } from '../../dialogs/continue.ts';
import { themePicker } from './themes.ts';
import { Board, leads } from './board.ts';
import { deleteCompany, deleteProject, editCompany, editProject, newCompany, newProject } from './manage.ts';
import { runTasks } from './run.ts';
import { suggestFiling } from './sort.ts';

let visible = false;
let scope: Scope | null = loadJson<Scope | null>('work-scope', null, v => v === null || (typeof v === 'object' && typeof (v as Scope).companyId === 'string'));
let wantedTask: number | undefined;
let listKey = '';
let besideKey = '';
let headKey = '';
let error = '';

const company = (id: string | undefined) => work.now.companies.find(c => c.id === id);
const project = (id: string | undefined) => (id ? work.now.projects.find(p => p.id === id) : undefined);

async function change(method: string, url: string, body?: unknown): Promise<unknown> {
  try {
    const answer = await api(method, url, body);
    showError('');
    return answer;
  } catch (e) {
    showError((e as Error).message);
    return undefined;
  }
}

function showError(text: string): void {
  error = text;
  const p = parts();
  p.error.textContent = text;
  show(p.error, !!text);
}

const parts = lazy(() => {
  const list = h('nav', { className: 'work-list', attrs: { 'aria-label': 'Companies and projects' } });
  const addCompany = h('button', { type: 'button', textContent: 'New company', on: { click: () => newCompany(made => made && select(made)) } });
  const instructions = h('button', { type: 'button', className: 'subtle', textContent: 'Task instructions…', title: 'What every session for a task is told: how to work on it, and the report form',
    on: { click: () => void openInstructions(showError) } });
  const back = h('button', { type: 'button', className: 'back', textContent: '‹', attrs: { 'aria-label': 'Back to the companies' }, on: { click: () => select(null) } });
  const title = h('h1');
  const sub = h('p', { className: 'hint' });
  const filter = h('select', { attrs: { 'aria-label': 'Which project' } });
  const button = (text: string, act: () => void, className = '', tip = '') => h('button', { type: 'button', className, textContent: text, title: tip, on: { click: act } });
  const addTask = button('New task', () => scope && openTask(null, scope, () => nav.addressChanged()), 'primary');
  const addProject = button('New project', () => scope && newProject(scope.companyId, made => made && select(made)));
  const runProject = button('Run project', () => { const p = project(scope?.projectId); if (p) void runTasks(toDo(tasksIn(work.now.tasks, scope!)), p.id); });
  const edit = button('Edit', () => {
    const p = project(scope?.projectId);
    const c = company(scope?.companyId);
    if (p) editProject(p, made => made && select(made));
    else if (c) editCompany(c, () => {});
  });
  const remove = button('Delete', () => {
    const p = project(scope?.projectId);
    const c = company(scope?.companyId);
    if (p) deleteProject(p, made => select(made ?? null));
    else if (c) deleteCompany(c, () => select(null));
  }, 'subtle');
  // The manager's AI suggests where repositories go: those in no company, or a company's into projects.
  const sortNote = h('p', { className: 'hint sort-note', hidden: true });
  const sort = button('Sort them with AI…', () => void suggestFiling(), 'subtle', 'Have the manager’s AI suggest where the repositories in no company belong. Nothing is filed until you accept it.');
  const suggestProjects = button('Suggest projects…', () => { const c = company(scope?.companyId); if (c) void suggestFiling(c); }, 'subtle',
    'Have the manager’s AI suggest projects for this company’s repositories that are in none. Nothing is filed until you accept it.');
  const errorLine = h('p', { className: 'error', hidden: true, attrs: { role: 'alert' } });
  const board = new Board({
    openTask: task => openScopedTask(task),
    run: task => void runTasks([task]),
    change,
    taskHref: task => workAddress(scope, task.id),
    projectName: id => project(id)?.name,
    sessionStatuses: task => task.sessionIds.flatMap(id => { const s = sessionById(id); return s ? [status(s)[0]] : []; }),
  });
  const repos = h('ul', { className: 'work-repos' });
  const addRepo = h('select', { attrs: { 'aria-label': 'Add a repository' } });
  const sessions = h('ul', { className: 'work-sessions' });
  const empty = h('div', { className: 'work-empty' }, h('p', { textContent: 'Choose a company on the left, or make one, to see its projects and its tasks as a board.' }));
  const main = h('section', { className: 'work-main' },
    h('div', { className: 'work-head' }, back, h('div', { className: 'work-title' }, title, sub), filter, addTask, addProject, suggestProjects, runProject, edit, remove),
    errorLine, board.element,
    h('div', { className: 'work-beside' },
      h('section', {}, h('h3', { textContent: 'Repositories' }), repos, addRepo),
      h('section', {}, h('h3', { textContent: 'Sessions at work' }), sessions)));
  const view = h('div', { className: 'work-view' },
    h('aside', { className: 'work-side' }, h('div', { className: 'work-side-head' }, h('h2', { textContent: 'Companies' }), addCompany), list, sortNote, sort, instructions),
    empty, main);
  const themes = themePicker(view, board);
  main.querySelector('.work-head')!.append(themes.control);
  $('work').replaceChildren(view);
  filter.addEventListener('change', () => scope && select({ companyId: scope.companyId, ...(filter.value ? { projectId: filter.value } : {}) }));
  addRepo.addEventListener('change', () => {
    if (!scope || !addRepo.value) return;
    const url = scope.projectId ? path`/api/projects/${scope.projectId}/repos` : path`/api/companies/${scope.companyId}/repos`;
    void change('POST', url, { add: [addRepo.value] });
  });
  return { themes, view, list, sortNote, sort, suggestProjects, title, sub, filter, addTask, addProject, runProject, edit, remove, error: errorLine, board, repos, addRepo, sessions, empty, main };
});

function openScopedTask(task: BoardTask): void {
  openTask(task, scope ?? { companyId: task.companyId }, () => nav.addressChanged());
  nav.addressChanged(true);
}

/** Looks at a company or project (or none: the list, on a phone). The browser's Back returns from it. */
function select(next: Scope | null): void {
  scope = next;
  saveJson('work-scope', scope);
  render();
  nav.addressChanged(true);
}

function renderList(): void {
  const p = parts();
  const all = work.now;
  const key = JSON.stringify([all.companies.map(c => [c.id, c.name]), all.projects.map(x => [x.id, x.companyId, x.name]),
    all.tasks.map(t => [t.companyId, t.projectId, t.status]), scope]);
  const loose = app.state.assistant?.available ? looseRepos(knownRepos()) : 0;
  p.sortNote.textContent = loose ? `${plural(loose, 'repository', 'repositories')} ${loose === 1 ? 'is' : 'are'} in no company.` : '';
  show(p.sortNote, loose > 0);
  show(p.sort, loose > 0);
  if (key === listKey) return;
  listKey = key;
  const row = (at: Scope, name: string, className: string) => {
    const open = openCount(tasksIn(all.tasks, at));
    const a = leads(h('a', { className: `work-scope ${className}`, href: workAddress(at) },
      h('span', { className: 'work-scope-name', textContent: name }), h('span', { className: 'count', textContent: open ? `${open} open` : '' })), () => select(at));
    a.setAttribute('aria-current', String(scope?.companyId === at.companyId && scope?.projectId === at.projectId));
    return a;
  };
  p.list.replaceChildren(...(all.companies.length ? all.companies.map(c => h('div', { className: 'work-company' },
    row({ companyId: c.id }, c.name, 'company-row'),
    ...all.projects.filter(x => x.companyId === c.id).map(x => row({ companyId: c.id, projectId: x.id }, x.name, 'project-row'))))
    : [h('p', { className: 'hint', textContent: work.loaded ? 'No companies yet. Make one to give it projects and tasks.' : 'Loading…' })]));
}

function renderHead(): void {
  const p = parts();
  const c = company(scope?.companyId);
  const pr = project(scope?.projectId);
  const tasks = scope ? tasksIn(work.now.tasks, scope) : [];
  const projects = work.now.projects.filter(x => x.companyId === c?.id);
  const groups = repoGroups(knownRepos());
  const copies = (c?.repos ?? []).flatMap(k => groups.get(k)?.copies ?? []);
  const emailLine = commitsAs(c?.commitEmail, copies, id => !!deviceById(id)?.commitEmail, id => deviceById(id)?.name ?? 'a device');
  const key = JSON.stringify([c, pr, projects.map(x => [x.id, x.name]), tasks.map(t => t.status), emailLine]);
  if (key === headKey) return;
  headKey = key;
  setText(p.title, pr?.name ?? c?.name ?? '');
  setText(p.sub, !c ? '' : pr
    ? [`Project of ${c.name}`, plural(pr.repos.length, 'repository', 'repositories'), pr.description].filter(Boolean).join(' · ')
    : [plural(projects.length, 'project'), `${openCount(tasks)} open ${openCount(tasks) === 1 ? 'task' : 'tasks'}`, plural(c.repos.length, 'repository', 'repositories'),
      emailLine].filter(Boolean).join(' · '));
  p.filter.replaceChildren(h('option', { value: '', textContent: 'All projects' }), ...projects.map(x => h('option', { value: x.id, textContent: x.name })));
  p.filter.value = pr?.id ?? '';
  show(p.filter, projects.length > 0);
  show(p.addProject, !pr);
  show(p.suggestProjects, !pr && !!c && !!app.state.assistant?.available);
  show(p.runProject, !!pr);
  const waiting = pr ? toDo(tasks).length : 0;
  p.runProject.disabled = !waiting;
  p.runProject.title = waiting ? `Start one AI session that works through the ${plural(waiting, 'task')} in To do, in order` : 'Nothing is in To do for this project';
}

/** The repositories of the company or project, and the sessions at work for it. */
function renderBeside(): void {
  const p = parts();
  if (!scope) return;
  const owner = project(scope.projectId) ?? company(scope.companyId);
  const groups = repoGroups(knownRepos());
  const tasks = tasksIn(work.now.tasks, scope);
  const linked = new Set(tasks.flatMap(t => t.sessionIds));
  const copies = (owner?.repos ?? []).flatMap(key => groups.get(key)?.copies ?? []);
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const inside = (folder: string, s: SessionInfo) => copies.some(c => c.deviceId === s.deviceId && (norm(folder) === norm(c.path) || norm(folder).startsWith(`${norm(c.path)}/`)));
  const at = app.state.sessions.filter(s => linked.has(s.id) || [s.cwd, ...(s.dirs ?? [])].some(f => f && inside(f, s)));
  const key = JSON.stringify([scope, owner?.repos, [...groups.keys()].length, at.map(s => [s.id, sessionName(s), status(s)[1]])]);
  if (key === besideKey) return;
  besideKey = key;
  p.repos.replaceChildren(...(owner?.repos.length ? owner.repos.map(key => {
    const g = groups.get(key);
    // Each copy on a device opens in Repos.
    const copyLinks = (g?.copies ?? []).map(c => {
      const href = repoAddress(c);
      return leads(h('a', { className: 'work-copy', href, title: `${c.path}
Open in Repos`, textContent: deviceById(c.deviceId)?.name ?? 'a device' }),
        () => nav.openRepos(new URL(href, location.origin).searchParams));
    });
    return h('li', { className: 'work-repo', title: key }, h('span', { textContent: g?.name ?? repoKeyName(key) }),
      h('span', { className: 'work-copies' }, ...(copyLinks.length ? copyLinks : [h('span', { className: 'hint', textContent: g ? '' : 'on no connected device' })])),
      h('button', { type: 'button', className: 'chip-off', textContent: '×', title: `Take ${g?.name ?? repoKeyName(key)} out`, on: { click: () => {
        const url = scope!.projectId ? path`/api/projects/${scope!.projectId}/repos` : path`/api/companies/${scope!.companyId}/repos`;
        void change('POST', url, { remove: [key] });
      } } }));
  }) : [h('li', { className: 'hint', textContent: 'No repositories are in here yet.' })]));
  const have = new Set(owner?.repos ?? []);
  const left = [...groups.values()].filter(g => !have.has(g.key)).sort((a, b) => a.name.localeCompare(b.name));
  p.addRepo.replaceChildren(h('option', { value: '', textContent: !knownRepos() ? 'Repositories are not listed on this manager' : !groups.size ? 'No repositories on the connected devices' : left.length ? 'Add a repository…' : 'Every repository is in here' }),
    ...left.map(g => h('option', { value: g.key, textContent: g.name, title: g.key })));
  p.addRepo.disabled = !left.length;
  p.sessions.replaceChildren(...(at.length ? at.map(s => {
    const [cls, label] = status(s);
    return h('li', {}, leads(h('a', { className: 'work-session', href: `/sessions/${encodeURIComponent(s.id)}`, title: s.cwd },
      h('span', { className: `badge ${s.provider}`, textContent: s.provider }), h('span', { className: 'work-session-name', textContent: sessionName(s) }),
      h('span', { className: 'hint', textContent: deviceById(s.deviceId)?.name ?? '' }), h('span', { className: `pill ${cls}`, textContent: label })), () => nav.openSession(s.id)));
  }) : [h('li', { className: 'hint', textContent: 'No sessions are working here.' })]));
}

function render(): void {
  if (!visible) return;
  const p = parts();
  // What was being looked at is gone (deleted here or from another browser).
  if (scope && work.loaded && (!company(scope.companyId) || (scope.projectId && !project(scope.projectId)))) {
    scope = company(scope.companyId) ? { companyId: scope.companyId } : null;
  }
  p.themes.select(scope);
  p.view.classList.toggle('at-scope', !!scope);
  show(p.empty, !scope);
  show(p.main, !!scope);
  renderList();
  if (!scope) return;
  renderHead();
  p.board.render(tasksIn(work.now.tasks, scope), !scope.projectId);
  renderBeside();
  if (error) show(p.error, true);
  openWanted();
}

/** Opens the task an address named, once the tasks are here. */
function openWanted(): void {
  if (wantedTask === undefined || !work.loaded) return;
  const task = work.now.tasks.find(t => t.id === wantedTask);
  wantedTask = undefined;
  if (task && openTaskId() !== task.id) openTask(task, scope ?? { companyId: task.companyId }, () => nav.addressChanged());
}

onWork(() => {
  render();
  taskChanged();
  // Names may have come or changed: the tab's title follows.
  if (visible) nav.addressChanged();
});
onChange(changed => {
  if (!visible || (!changed.all && !changed.sessions.size && !changed.removed.size && !changed.parts.has('devices') && !changed.parts.has('clock'))) return;
  render();
  taskChanged();
});

export const workView = {
  show(params: URLSearchParams): void {
    visible = true;
    void parts().themes.refresh();
    const place = readWorkPlace(params);
    if (place.scope) scope = place.scope;
    wantedTask = place.taskId;
    listKey = besideKey = headKey = '';
    render();
    // The repositories on the devices, for the lists beside the board and in a task.
    if (!knownRepos()) void repoBoard().then(() => { besideKey = ''; render(); });
  },
  hide(): void {
    visible = false;
  },
  address(): string {
    return workAddress(scope, wantedTask ?? openTaskId());
  },
  title(): string {
    const c = company(scope?.companyId);
    const p = project(scope?.projectId);
    return p ? `${p.name} · ${c?.name ?? ''}` : c?.name ?? 'Companies';
  },
};
