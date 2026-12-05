// The Companies board's pure parts: which tasks a company or project shows, in which column and
// order; where a dragged card may go; what a card says about its task; what a session's note is;
// the repositories a run works in and the device that has most of them; and the view's address.
import type { BoardTask, Project, RepoBoard, RepoGroup, TaskStatus } from '../../../src/shared/protocol/index.ts';
import type { StatusClass } from './sessions.ts';
import { plural } from './sessions.ts';

export const COLUMNS: readonly (readonly [TaskStatus, string])[] = [['todo', 'To do'], ['doing', 'In progress'], ['review', 'In review'], ['done', 'Done']];

/** What is being looked at: a company, or one of its projects. */
export interface Scope {
  companyId: string;
  projectId?: string;
}

/** The tasks a company (all of them) or one of its projects shows. */
export const tasksIn = <T extends Pick<BoardTask, 'companyId' | 'projectId'>>(tasks: readonly T[], at: Scope): T[] =>
  tasks.filter(t => t.companyId === at.companyId && (!at.projectId || t.projectId === at.projectId));

/** The tasks not done. */
export const openCount = (tasks: readonly Pick<BoardTask, 'status'>[]): number => tasks.filter(t => t.status !== 'done').length;

/** What is still to do, in the order it was added: the order a project is worked in when it is run. */
export const toDo = <T extends Pick<BoardTask, 'id' | 'status'>>(tasks: readonly T[]): T[] => tasks.filter(t => t.status === 'todo').sort((a, b) => a.id - b.id);

export interface Column<T> {
  status: TaskStatus;
  label: string;
  /** On the board, what was touched last on top (for Done: what was finished last). */
  cards: T[];
  /** Done only: the archived ones, shown under the others when asked for. */
  archived: T[];
}

/** The board's columns for these tasks. */
export function boardColumns<T extends Pick<BoardTask, 'id' | 'status' | 'updatedAt' | 'archivedAt'>>(tasks: readonly T[]): Column<T>[] {
  const latest = (list: T[]) => list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id);
  return COLUMNS.map(([status, label]) => ({
    status, label,
    cards: latest(tasks.filter(t => t.status === status && !t.archivedAt)),
    archived: status === 'done' ? latest(tasks.filter(t => t.status === 'done' && !!t.archivedAt)) : [],
  }));
}

/** What dropping a card on a column changes: its status, or nothing (same column, or no such task). */
export function dropChange(task: Pick<BoardTask, 'status'> | undefined, to: string): { status: TaskStatus } | undefined {
  if (!task || !COLUMNS.some(([s]) => s === to) || task.status === to) return undefined;
  return { status: to as TaskStatus };
}

export interface CardMark {
  text: string;
  /** How it looks: waiting (for the owner), ahead (the overseer, sessions), changed (at work). */
  tone?: 'waiting' | 'ahead' | 'changed';
  title?: string;
}

/** What a card says about its task besides its title, from its task and the statuses of its sessions. */
export function cardMarks(task: BoardTask, sessionStatuses: readonly StatusClass[], projectName?: string): CardMark[] {
  const open = task.status === 'todo' || task.status === 'doing';
  const busy = sessionStatuses.includes('working');
  const marks: (CardMark | false | undefined)[] = [
    task.status === 'doing' && task.blocked && { text: 'waiting for you', tone: 'waiting', title: 'The session working on it asked something; its report is the last note' },
    !!task.attention && { text: 'needs you', tone: 'waiting', title: task.attention },
    task.keepGoing && open && { text: 'keeps going', title: 'Its session is told to carry on when it stops before its report' },
    !!task.overseer && open && { text: 'overseer', tone: 'ahead', title: 'Run by an overseer session, which started its work and follows it up' },
    !!projectName && { text: projectName },
    sessionStatuses.length > 0 && { text: busy ? 'session working' : plural(sessionStatuses.length, 'session'), tone: busy ? 'changed' : 'ahead' },
    task.noteCount > 0 && { text: plural(task.noteCount, 'note') },
    task.repos.length > 0 && { text: plural(task.repos.length, 'repository', 'repositories') },
    !!task.archivedAt && { text: 'archived' },
  ];
  return marks.filter((m): m is CardMark => !!m);
}

/** What a session's note is, from its heading: "report · review", "review · needs changes", "note"; '' for anyone else's. */
export function noteKind(text: string): string {
  const head = text.match(/^\W*(task report|review report|task note)\b/i)?.[1]?.toLowerCase();
  if (!head) return '';
  if (head === 'task note') return 'note';
  const said = text.match(head === 'task report' ? /^\W*status\W*([a-z ]+)/im : /^\W*verdict\W*([a-z ]+)/im)?.[1]?.trim().toLowerCase();
  return `${head === 'task report' ? 'report' : 'review'}${said ? ` · ${said}` : ''}`;
}

/** A repository key's name, where the board does not list it. */
export const repoKeyName = (key: string): string => key.split(/[/:\\]/).filter(Boolean).pop() ?? key;

/** Every repository on the board, once, by key. */
export const repoGroups = (board: RepoBoard | null | undefined): Map<string, RepoGroup> =>
  new Map((board?.companies ?? []).flatMap(c => c.repos).map(g => [g.key, g]));

/** A repository a run works in, with its copies on the devices. */
export interface RunRepo {
  name: string;
  copies: { deviceId: string; path: string }[];
}

/** The repositories tasks are worked in: the ones they name, and their project's for one that names none. */
export function reposFor(tasks: readonly Pick<BoardTask, 'repos'>[], project: Pick<Project, 'repos'> | undefined, groups: Map<string, RepoGroup>): RunRepo[] {
  const keys = [...new Set(tasks.flatMap(t => (t.repos.length ? t.repos : project?.repos ?? [])))];
  return keys.flatMap(key => groups.get(key) ?? []).filter(g => g.copies.length)
    .map(g => ({ name: g.name, copies: g.copies.map(c => ({ deviceId: c.deviceId, path: c.path })) }));
}

/** The device among these that has the most of the repositories (none when it has none of them). */
export function bestDevice(deviceIds: readonly string[], repos: readonly RunRepo[]): string | undefined {
  const holds = (id: string) => repos.filter(r => r.copies.some(c => c.deviceId === id)).length;
  let best: string | undefined;
  for (const id of deviceIds) if (holds(id) > (best ? holds(best) : 0)) best = id;
  return best;
}

/** Where a run starts on a device, and the other repositories it opens there; with the ones it does not have. */
export function foldersOn(deviceId: string, repos: readonly RunRepo[]): { cwd?: string; dirs: string[]; missing: string[] } {
  const here = repos.flatMap(r => r.copies.filter(c => c.deviceId === deviceId).slice(0, 1).map(c => c.path));
  return { cwd: here[0], dirs: here.slice(1), missing: repos.filter(r => !r.copies.some(c => c.deviceId === deviceId)).map(r => r.name) };
}

/**
 * The first prompt of a session for one task, or for a project's tasks to do, in order. Each task
 * leads with its number, never with its title: a title an AI wrote is not a command typed.
 */
export function runPrompt(tasks: readonly Pick<BoardTask, 'id' | 'title' | 'description'>[], project?: Pick<Project, 'name' | 'description'>): string {
  const words = (t: Pick<BoardTask, 'title' | 'description'>) => [t.title.replace(/\s+/g, ' ').trim(), t.description].filter(Boolean).join('\n\n');
  if (!project) return tasks[0] ? `Task #${tasks[0].id}: ${words(tasks[0])}` : '';

  return [
    [`Project: ${project.name}`, project.description].filter(Boolean).join('\n'),
    tasks.length > 1 ? 'Work through these tasks in order, one at a time. Say which one you are on, and when each is finished.' : '',
    ...tasks.map(t => `Task #${t.id}: ${words(t)}`),
  ].filter(Boolean).join('\n\n');
}

/** What a task's dialog changes: the fields as they are there. */
export interface TaskFields {
  title: string;
  description: string;
  status: TaskStatus;
  projectId: string | null;
  repos: string[];
  skills: string[];
  keepGoing: boolean;
}

/**
 * Only the fields the owner changed since the dialog opened, so what changed meanwhile elsewhere (a
 * report moving the task, more work asked of its session) is not put back by Save.
 */
export function taskChanges(opened: Partial<Pick<BoardTask, 'title' | 'description' | 'status' | 'projectId' | 'repos' | 'skills' | 'keepGoing'>>, now: TaskFields): Partial<TaskFields> {
  const was: TaskFields = {
    title: opened.title ?? '', description: opened.description ?? '', status: opened.status ?? 'todo', projectId: opened.projectId ?? null,
    repos: opened.repos ?? [], skills: opened.skills ?? [], keepGoing: !!opened.keepGoing,
  };
  const out: Partial<TaskFields> = {};
  for (const key of Object.keys(now) as (keyof TaskFields)[]) {
    if (JSON.stringify(now[key]) !== JSON.stringify(was[key])) (out as Record<string, unknown>)[key] = now[key];
  }
  return out;
}

/** The view's address: /companies[/<company>[/<project>]][?task=<n>]. */
export function workAddress(scope: Scope | null, taskId?: number): string {
  const parts = ['companies', ...(scope ? [scope.companyId, ...(scope.projectId ? [scope.projectId] : [])] : [])];
  return `/${parts.map(encodeURIComponent).join('/')}${taskId !== undefined ? `?task=${taskId}` : ''}`;
}

/** Where an address of the view leads (its parameters, as the router gives them). */
export function readWorkPlace(params: URLSearchParams): { scope: Scope | null; taskId?: number } {
  const companyId = params.get('company') || undefined;
  const projectId = params.get('project') || undefined;
  const task = Number(params.get('task'));
  return {
    scope: companyId ? { companyId, ...(projectId ? { projectId } : {}) } : null,
    ...(Number.isSafeInteger(task) && task > 0 ? { taskId: task } : {}),
  };
}

/**
 * The company's commit email, and how many copies of its repositories do not commit with it yet
 * (naming the devices whose app cannot set it). '' without one.
 */
export function commitsAs(email: string | undefined, copies: readonly { deviceId: string; email?: string; ownEmail?: boolean }[],
  canSet: (deviceId: string) => boolean, deviceName: (deviceId: string) => string): string {
  if (!email) return '';
  // A copy the owner gave an email of its own keeps it: said so, and not counted as behind.
  const own = copies.filter(c => c.ownEmail && c.email !== email).length;
  const behind = copies.filter(c => c.email !== email && !c.ownEmail);
  const owns = own ? `${own} ${own === 1 ? 'copy uses its' : 'copies use their'} own email` : '';
  if (!behind.length) return `commits as ${email}${owns ? ` (${owns})` : ''}`;
  const old = [...new Set(behind.filter(c => !canSet(c.deviceId)).map(c => deviceName(c.deviceId)))];
  return `commits as ${email} (not yet in ${behind.length} of ${copies.length} ${copies.length === 1 ? 'copy' : 'copies'}` +
    `${old.length ? `; the app on ${old.join(', ')} needs an update to set it` : ''}${owns ? `; ${owns}` : ''})`;
}

/** What the manager's AI suggests, by where it would go ("Acme Co (new) › Website"), in the order it said them. */
export function suggestionGroups<T extends { company: string; companyId?: string; project?: string; projectId?: string }>(list: readonly T[]): [string, T[]][] {
  const where = new Map<string, T[]>();
  for (const s of list) {
    const head = [`${s.company}${s.companyId ? '' : ' (new)'}`, s.project ? `${s.project}${s.projectId ? '' : ' (new)'}` : ''].filter(Boolean).join(' › ');
    where.set(head, [...(where.get(head) ?? []), s]);
  }
  return [...where];
}

/** How many repositories on the devices are in no company (listed under Other). */
export const looseRepos = (board: { companies: { id?: string; repos: unknown[] }[] } | null | undefined): number =>
  (board?.companies ?? []).filter(c => !c.id).reduce((n, c) => n + c.repos.length, 0);
