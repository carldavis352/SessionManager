// Companies, projects and tasks, as the owner keeps them: plain records, and the notes on tasks.
// What sessions do for tasks (reports, keeping them going) is in taskwatch.ts.
import { createHash, randomUUID } from 'node:crypto';
import type { BoardWork, Company, Project, Task, TaskNote, TaskStatus, Work } from '../../shared/protocol/index.ts';
import { COMMIT_EMAIL, isTerminal, skillClis, taskStatuses } from '../../shared/protocol/index.ts';
import { DEFAULT_TASK_INSTRUCTIONS, asksOwner, reportForm } from '../text/taskreports.ts';
import type { HubContext } from './context.ts';
import { HubError, fields, flag, line, words } from './errors.ts';
import type { Skills } from './skills.ts';
import type { Caller } from './types.ts';
import { callerOf, isOwnerScope } from './types.ts';

/** Folders a session works in besides its own: a task names at most this many repositories and one more. */
export const MAX_DIRS = 20;
/** Repositories added to or taken out of a company or project in one go. */
const MAX_REPOS_AT_ONCE = 1000;
/** Notes a task keeps (a session's reports are notes too), and tasks a company has. */
export const MAX_NOTES = 500;
export const MAX_TASKS = 5000;
/** Notes an AI app or a session's tools may add in a minute. */
const NOTES_PER_MINUTE = 30;

export class Tasks {
  private ctx: HubContext;
  private skills: Skills;
  /** Tasks whose session needs the owner in its terminal, and what for (set by taskwatch). */
  attention = new Map<number, string>();
  /** When each AI app or session's tools last added notes, for the limit on how many. */
  private noted = new Map<string, number[]>();

  /** Told the id of each company deleted (roles drop it). */
  readonly onCompanyDelete: ((id: string) => void)[] = [];

  constructor(ctx: HubContext, skills: Skills) {
    this.ctx = ctx;
    this.skills = skills;
  }

  private get store() {
    return this.ctx.store.work;
  }

  work(): Work {
    return {
      companies: this.store.companies(), projects: this.store.projects(),
      tasks: this.store.tasks().map(t => (this.attention.has(t.id) ? { ...t, attention: this.attention.get(t.id) } : t)),
      skills: this.skillInfos(),
      overseerSkills: this.skills.overseerSkills(),
    };
  }

  /** For pages: tasks without their notes (reports make them large), with what the board shows of them. */
  board(): BoardWork {
    return {
      companies: this.store.companies(), projects: this.store.projects(), skills: this.skillInfos(), overseerSkills: this.skills.overseerSkills(),
      tasks: this.store.boardTasks().map(({ lastNote, notesKey, ...task }) => ({
        ...task, notesKey: createHash('sha1').update(notesKey).digest('base64url').slice(0, 12),
        ...(this.attention.has(task.id) ? { attention: this.attention.get(task.id) } : {}),
        ...(asksOwner(lastNote === undefined ? undefined : { text: lastNote }) ? { blocked: true } : {}),
      })),
    };
  }

  private skillInfos(): BoardWork['skills'] {
    return this.skills.list().map(({ id, name, description, updatedAt, body, versions, createdBy, files }) => ({
      id, name, description, updatedAt, size: Math.max(body.length, ...Object.values(versions ?? {}).map(v => v.length)),
      anyCli: !!body.trim(), ...(versions ? { clis: skillClis.filter(c => versions[c]) } : {}), ...(createdBy ? { createdBy } : {}),
      ...(files ? { files: files.paths.length } : {}),
    }));
  }

  company(id: unknown): Company {
    const c = typeof id === 'string' ? this.store.company(id) : undefined;
    if (!c) throw new HubError('Unknown company', 404);
    return c;
  }

  project(id: unknown): Project {
    const p = typeof id === 'string' ? this.store.project(id) : undefined;
    if (!p) throw new HubError('Unknown project', 404);
    return p;
  }

  task(id: unknown): Task {
    const n = Number(id);
    const t = Number.isSafeInteger(n) && n > 0 ? this.store.task(n) : undefined;
    if (!t) throw new HubError('Unknown task', 404);
    return t;
  }

  private changed(): void {
    this.ctx.changes.workChanged();
  }

  private companyName(value: unknown, except?: string): string {
    const name = line(value, 'A name', 80);
    if (name.toLowerCase() === 'other') throw new HubError('"Other" is where repositories without a company are listed; choose another name.');
    if (this.store.companies().some(c => c.id !== except && c.name.toLowerCase() === name.toLowerCase())) throw new HubError(`There is already a company called ${name}`, 409);
    return name;
  }

  private projectName(value: unknown, companyId: string, except?: string): string {
    const name = line(value, 'A name', 80);
    if (this.store.projects().some(p => p.id !== except && p.companyId === companyId && p.name.toLowerCase() === name.toLowerCase())) {
      throw new HubError(`That company already has a project called ${name}`, 409);
    }
    return name;
  }

  private commitEmail(value: unknown): string | undefined {
    const email = words(value, 'The commit email', 254, false);
    if (email && !COMMIT_EMAIL.test(email)) throw new HubError(`"${email}" is not an email address: it needs a name, an @ and a domain such as example.com.`);
    return email || undefined;
  }

  /** An AI app or a session's tools may add a company, without a commit email (which changes git settings on the devices). */
  addCompany(body: unknown, caller: Caller | string = 'dashboard'): Company {
    const f = fields(body);
    if (f.commitEmail && !isOwnerScope(caller)) throw new HubError('Only the owner sets a company\'s commit email.', 403);
    const email = this.commitEmail(f.commitEmail);
    const company: Company = { id: randomUUID(), name: this.companyName(f.name), repos: [], ...(email ? { commitEmail: email } : {}) };
    this.store.saveCompany(company);
    this.changed();
    return company;
  }

  updateCompany(id: unknown, body: unknown): Company {
    const before = this.company(id);
    const f = fields(body);
    const name = f.name === undefined ? before.name : this.companyName(f.name, before.id);
    const commitEmail = f.commitEmail === undefined ? before.commitEmail : this.commitEmail(f.commitEmail);
    this.store.saveCompany({ id: before.id, name, commitEmail });
    this.changed();
    return this.company(before.id);
  }

  deleteCompany(id: unknown): void {
    const company = this.company(id);
    this.store.deleteCompany(company.id);
    for (const hook of this.onCompanyDelete) hook(company.id);
    this.changed();
  }

  addProject(body: unknown): Project {
    const f = fields(body);
    const company = this.company(f.companyId);
    const project: Project = {
      id: randomUUID(), companyId: company.id, name: this.projectName(f.name, company.id),
      description: words(f.description, 'The description', 20_000, false), repos: [],
    };
    this.store.saveProject(project);
    this.changed();
    return project;
  }

  updateProject(id: unknown, body: unknown): Project {
    const before = this.project(id);
    const f = fields(body);
    const companyId = f.companyId === undefined ? before.companyId : this.company(f.companyId).id;
    this.store.saveProject({
      id: before.id, companyId,
      name: f.name === undefined && companyId === before.companyId ? before.name : this.projectName(f.name ?? before.name, companyId, before.id),
      description: f.description === undefined ? before.description : words(f.description, 'The description', 20_000, false),
    });
    this.changed();
    return this.project(before.id);
  }

  deleteProject(id: unknown): void {
    this.store.deleteProject(this.project(id).id);
    this.changed();
  }

  /** Repository keys as given: distinct, and not more than can be meant at once. */
  repoKeys(value: unknown): string[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new HubError('Repositories are given as a list');
    if (value.length > MAX_REPOS_AT_ONCE) throw new HubError(`At most ${MAX_REPOS_AT_ONCE} repositories at once`);
    const keys = value.map(k => (typeof k === 'string' ? k.trim() : ''));
    if (keys.some(k => !k || k.length > 500)) throw new HubError('Which repository?');
    return [...new Set(keys)];
  }

  /**
   * Filing into or out of a company with a commit email changes git settings on the devices (its
   * email is written into each repository, and taken out again): the owner's to do. Tokens may
   * still file into companies without one.
   */
  emailGuard(company: Company, caller: Caller | string): void {
    if (company.commitEmail && !isOwnerScope(caller)) {
      throw new HubError(`${company.name} has a commit email, which is written into its repositories' git settings: only the owner adds repositories to it or takes them out, in the dashboard.`, 403);
    }
  }

  fileCompanyRepos(id: unknown, body: unknown, caller: Caller | string = 'dashboard'): Company {
    const company = this.company(id);
    this.emailGuard(company, caller);
    const f = fields(body);
    const [add, remove] = [this.repoKeys(f.add), this.repoKeys(f.remove)];
    if (add.length) this.store.addRepos(company.id, add);
    if (remove.length) this.store.removeRepos(company.id, remove);
    this.changed();
    return this.company(company.id);
  }

  fileProjectRepos(id: unknown, body: unknown, caller: Caller | string = 'dashboard'): Project {
    const project = this.project(id);
    this.emailGuard(this.company(project.companyId), caller);
    const f = fields(body);
    const [add, remove] = [this.repoKeys(f.add), this.repoKeys(f.remove)];
    if (add.length) this.store.addProjectRepos(project.id, add);
    if (remove.length) this.store.removeProjectRepos(project.id, remove);
    this.changed();
    return this.project(project.id);
  }

  private status(value: unknown): TaskStatus {
    if (!taskStatuses.includes(value as TaskStatus)) throw new HubError(`Status is one of ${taskStatuses.join(', ')}`);
    return value as TaskStatus;
  }

  private taskRepos(value: unknown): string[] {
    const repos = this.repoKeys(value);
    if (repos.length > MAX_DIRS + 1) throw new HubError(`A task can name ${MAX_DIRS + 1} repositories at most: one session works in that many`);
    return repos;
  }

  addTask(body: unknown, who: Caller | string): Task {
    const caller = callerOf(who);
    const by = caller.by;
    const f = fields(body);
    const project = f.projectId ? this.project(f.projectId) : undefined;
    const company = project ? this.company(project.companyId) : this.company(f.companyId);
    if (this.store.taskCount(company.id) >= MAX_TASKS) throw new HubError(`${company.name} has ${MAX_TASKS} tasks, as many as a company keeps: delete some first.`, 409);
    const repos = this.taskRepos(f.repos);
    const skills = f.skills === undefined || f.skills === null ? [] : this.skills.attachable(this.skills.listOf(f.skills), caller, []);
    const keepGoing = flag(f.keepGoing, 'keepGoing');
    const id = this.ctx.store.db.tx(() => {
      const id = this.store.addTask({
        companyId: company.id, projectId: project?.id, title: line(f.title, 'A title', 200),
        description: words(f.description, 'The description', 20_000, false), status: f.status === undefined ? 'todo' : this.status(f.status), createdBy: by,
      });
      if (repos.length) this.store.setTaskRepos(id, repos);
      if (skills.length) this.store.setTaskSkills(id, skills.map(s => s.id));
      if (keepGoing) this.store.setKeepGoing(id, true);
      return id;
    });
    this.changed();
    return this.task(id);
  }

  /** projectId null takes it out of its project; note adds one; archived puts a done task in the archive or takes it out. */
  updateTask(id: unknown, body: unknown, who: Caller | string): Task {
    const caller = callerOf(who);
    const by = caller.by;
    const task = this.task(id);
    const f = fields(body);
    const repos = f.repos === undefined ? undefined : this.taskRepos(f.repos);
    const skills = f.skills === undefined || f.skills === null ? undefined : this.skills.attachable(this.skills.listOf(f.skills), caller, task.skills);
    const keepGoing = flag(f.keepGoing, 'keepGoing');
    const archived = flag(f.archived, 'archived');
    const changes: Parameters<Tasks['store']['updateTask']>[1] = {};
    if (f.title !== undefined) changes.title = line(f.title, 'A title', 200);
    if (f.description !== undefined) changes.description = words(f.description, 'The description', 20_000, false);
    if (f.status !== undefined) changes.status = this.status(f.status);
    if (archived && (changes.status ?? task.status) !== 'done') throw new HubError('Only a done task can be archived');
    if (f.projectId) {
      const project = this.project(f.projectId);
      changes.projectId = project.id;
      changes.companyId = project.companyId;
    } else if (f.companyId !== undefined && f.companyId !== task.companyId) {
      changes.companyId = this.company(f.companyId).id;
      changes.projectId = null;
    } else if (f.projectId === null || f.projectId === '') {
      changes.projectId = null;
    }
    const note = f.note === undefined ? '' : words(f.note, 'The note', 10_000, false);
    if (note) this.roomForNote(task.id, caller);
    if (f.linkSession !== undefined) this.linkable(String(f.linkSession), caller);
    this.ctx.store.db.tx(() => {
      // Archiving, a note or a linked session alone leave when it last changed (the Done column's order) as it was.
      if (Object.keys(changes).length || repos || skills || keepGoing !== undefined) this.store.updateTask(task.id, changes);
      if (repos) this.store.setTaskRepos(task.id, repos);
      if (skills) this.store.setTaskSkills(task.id, skills.map(s => s.id));
      if (keepGoing !== undefined) this.store.setKeepGoing(task.id, keepGoing);
      if (note) this.store.addNote(task.id, { at: new Date().toISOString(), by, text: note });
      if (f.linkSession !== undefined) this.store.linkSession(task.id, String(f.linkSession));
      if (f.unlinkSession !== undefined) this.store.unlinkSession(task.id, String(f.unlinkSession));
      if (archived !== undefined && archived !== !!this.store.task(task.id)?.archivedAt) this.store.setArchived([task.id], archived ? new Date().toISOString() : undefined);
    });
    this.changed();
    return this.task(task.id);
  }

  archive(taskIds: unknown): { archived: number } {
    if (!Array.isArray(taskIds) || !taskIds.length || taskIds.length > 1000) throw new HubError('taskIds lists the tasks to archive');
    const tasks = taskIds.map(id => this.task(id));
    const open = tasks.filter(t => t.status !== 'done');
    if (open.length) throw new HubError(`Only done tasks can be archived, and ${open.map(t => `#${t.id}`).join(', ')} ${open.length === 1 ? 'is' : 'are'} not done`);
    const fresh = [...new Set(tasks.filter(t => !t.archivedAt).map(t => t.id))];
    this.store.setArchived(fresh, new Date().toISOString());
    if (fresh.length) this.changed();
    return { archived: fresh.length };
  }

  deleteTask(id: unknown): void {
    this.store.deleteTask(this.task(id).id);
    this.changed();
  }

  notes(taskId: unknown): TaskNote[] {
    return this.task(taskId).notes;
  }

  /**
   * A session a task is said to be worked on in: never a terminal or one started outside the app,
   * and only the owner names one (a tool's session is noted on a task when it starts it for that task).
   */
  private linkable(sessionId: string, caller: Caller): void {
    const s = this.ctx.session(sessionId);
    if (!isOwnerScope(caller)) throw new HubError('Only the owner notes an existing session on a task.', 403);
    if (isTerminal(s.provider) || s.external) throw new HubError('Only an AI session the app runs works on a task.', 409);
  }

  /** Whether one more note fits on the task, and (for an AI app or a session's tools) is not one too many this minute. */
  private roomForNote(taskId: number, caller: Caller): void {
    if (this.store.noteCount(taskId) >= MAX_NOTES) throw new HubError(`Task #${taskId} has ${MAX_NOTES} notes, as many as a task keeps: delete some first.`, 409);
    if (isOwnerScope(caller)) return;
    const now = Date.now();
    const recent = (this.noted.get(caller.by) ?? []).filter(at => now - at < 60_000);
    if (recent.length >= NOTES_PER_MINUTE) throw new HubError(`At most ${NOTES_PER_MINUTE} notes a minute: wait a moment.`, 429);
    recent.push(now);
    this.noted.set(caller.by, recent);
  }

  /** A note; only the owner gives one to the task's sessions (`context`). */
  addNote(taskId: unknown, body: unknown, who: Caller | string): TaskNote {
    const caller = callerOf(who);
    const task = this.task(taskId);
    const f = fields(body);
    const context = flag(f.context, 'context') ?? false;
    if (context && !isOwnerScope(caller)) throw new HubError('Only the owner gives a note to a task\'s sessions.', 403);
    const text = words(f.text, 'The note', 10_000);
    const title = line(f.title, 'A title', 200, false);
    this.roomForNote(task.id, caller);
    const id = this.store.addNote(task.id, { at: new Date().toISOString(), by: caller.by, text, title, context });
    this.changed();
    return this.store.note(id)!.note;
  }

  private noteOf(taskId: unknown, noteId: unknown): TaskNote {
    const task = this.task(taskId);
    const found = this.store.note(Number(noteId));
    if (!found || found.taskId !== task.id) throw new HubError('There is no such note on this task', 404);
    return found.note;
  }

  /** The owner rewrites any note; an AI app or a session's tools only its own, and never one given to the task's sessions. */
  updateNote(taskId: unknown, noteId: unknown, body: unknown, who: Caller | string = 'dashboard'): TaskNote {
    const caller = callerOf(who);
    const note = this.noteOf(taskId, noteId);
    const f = fields(body);
    const changes: { title?: string; text?: string; context?: boolean } = {};
    if (f.text !== undefined) changes.text = words(f.text, 'The note', 10_000);
    if (f.title !== undefined) changes.title = line(f.title, 'A title', 200, false);
    const context = flag(f.context, 'context');
    if (context !== undefined) changes.context = context;
    if (!isOwnerScope(caller) && (note.by !== caller.by || note.context || context)) {
      throw new HubError('Only the owner changes a note someone else wrote, or one given to the task\'s sessions.', 403);
    }
    if (Object.keys(changes).length) this.store.updateNote(note.id, changes, caller.by);
    this.changed();
    return this.store.note(note.id)!.note;
  }

  deleteNote(taskId: unknown, noteId: unknown): void {
    this.store.deleteNote(this.noteOf(taskId, noteId).id);
    this.changed();
  }

  instructions(): { text: string; custom: boolean; defaultText: string; reportForm: string } {
    const own = this.ctx.store.settings.get('taskInstructions');
    return { text: own ?? DEFAULT_TASK_INSTRUCTIONS, custom: own !== undefined, defaultText: DEFAULT_TASK_INSTRUCTIONS, reportForm: reportForm([0]) };
  }

  /** Empty (or the default as it is) goes back to the app's own. */
  setInstructions(body: unknown): ReturnType<Tasks['instructions']> {
    const text = words(fields(body).text, 'The instructions', 20_000, false);
    this.ctx.store.settings.set('taskInstructions', text && text !== DEFAULT_TASK_INSTRUCTIONS ? text : undefined);
    return this.instructions();
  }
}
