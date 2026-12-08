// The owner's work: companies, their projects and tasks, notes on tasks, and which sessions,
// repositories and skills each task has. Reading one task (or a session's tasks) never loads all
// of them: per-message work uses taskIdsOf and task.
import type { Company, Project, Task, TaskFile, TaskNote, TaskStatus } from '../../shared/protocol/index.ts';
import type { Db, Row } from './db.ts';

/** What is kept about a task besides its own row, removed with it. */
const TASK_TABLES = ['task_notes', 'task_sessions', 'task_repos', 'task_overseer', 'task_skills'];

function noteOf(r: Row): TaskNote {
  let files: TaskFile[] | undefined;
  try { files = r.files ? JSON.parse(String(r.files)) : undefined; } catch { files = undefined; }
  return {
    id: Number(r.id), at: String(r.at), by: String(r.by), text: String(r.text),
    ...(r.title ? { title: String(r.title) } : {}), ...(r.context ? { context: true } : {}),
    ...(r.edited_at ? { editedAt: String(r.edited_at) } : {}), ...(r.edited_by ? { editedBy: String(r.edited_by) } : {}), ...(files?.length ? { files } : {}),
  };
}

/** Rows grouped by a key column, values in row order. */
function grouped<K>(rows: Row[], key: (r: Row) => K, value: (r: Row) => string): Map<K, string[]> {
  const out = new Map<K, string[]>();
  for (const r of rows) {
    const k = key(r);
    let list = out.get(k);
    if (!list) out.set(k, list = []);
    list.push(value(r));
  }
  return out;
}

export type TaskChanges = { companyId?: string; projectId?: string | null; title?: string; description?: string; status?: TaskStatus };

export class WorkStore {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  // ---- Companies and projects -------------------------------------------------------------

  companies(): Company[] {
    const repos = grouped(this.db.all('SELECT company_id, repo FROM company_repos ORDER BY rowid'), r => String(r.company_id), r => String(r.repo));
    return this.db.all('SELECT id, name, commit_email FROM companies ORDER BY name COLLATE NOCASE, created_at').map(r => ({
      id: String(r.id), name: String(r.name), repos: repos.get(String(r.id)) ?? [], ...(r.commit_email ? { commitEmail: String(r.commit_email) } : {}),
    }));
  }

  company(id: string): Company | undefined {
    return this.companies().find(c => c.id === id);
  }

  saveCompany(c: Pick<Company, 'id' | 'name' | 'commitEmail'>): void {
    this.db.run(`INSERT INTO companies (id, name, created_at, commit_email) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, commit_email = excluded.commit_email`, c.id, c.name, new Date().toISOString(), c.commitEmail || null);
  }

  /** With its projects and tasks, and its lists of repositories (the repositories themselves are on the devices). */
  deleteCompany(id: string): void {
    this.db.tx(() => {
      for (const table of TASK_TABLES) this.db.run(`DELETE FROM ${table} WHERE task_id IN (SELECT id FROM tasks WHERE company_id = ?)`, id);
      this.db.run('DELETE FROM tasks WHERE company_id = ?', id);
      this.db.run('DELETE FROM project_repos WHERE project_id IN (SELECT id FROM projects WHERE company_id = ?)', id);
      this.db.run('DELETE FROM company_repos WHERE company_id = ?', id);
      this.db.run('DELETE FROM projects WHERE company_id = ?', id);
      this.db.run('DELETE FROM companies WHERE id = ?', id);
    });
  }

  projects(): Project[] {
    const repos = grouped(this.db.all('SELECT project_id, repo FROM project_repos ORDER BY rowid'), r => String(r.project_id), r => String(r.repo));
    return this.db.all('SELECT id, company_id, name, description FROM projects ORDER BY name COLLATE NOCASE, created_at').map(r => ({
      id: String(r.id), companyId: String(r.company_id), name: String(r.name), description: String(r.description), repos: repos.get(String(r.id)) ?? [],
    }));
  }

  project(id: string): Project | undefined {
    return this.projects().find(p => p.id === id);
  }

  /** Moving it to another company takes its tasks along, and its repositories join that company too. */
  saveProject(p: Pick<Project, 'id' | 'companyId' | 'name' | 'description'>): void {
    this.db.tx(() => {
      this.db.run(`INSERT INTO projects (id, company_id, name, description, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET company_id = excluded.company_id, name = excluded.name, description = excluded.description`,
      p.id, p.companyId, p.name, p.description, new Date().toISOString());
      this.db.run('UPDATE tasks SET company_id = ? WHERE project_id = ?', p.companyId, p.id);
      this.db.run('INSERT OR IGNORE INTO company_repos (company_id, repo) SELECT ?, repo FROM project_repos WHERE project_id = ? ORDER BY rowid', p.companyId, p.id);
    });
  }

  /** Its tasks stay with the company, outside any project; its repositories stay in the company. */
  deleteProject(id: string): void {
    this.db.tx(() => {
      this.db.run('UPDATE tasks SET project_id = NULL WHERE project_id = ?', id);
      this.db.run('DELETE FROM project_repos WHERE project_id = ?', id);
      this.db.run('DELETE FROM projects WHERE id = ?', id);
    });
  }

  addRepos(companyId: string, repos: string[]): void {
    this.db.tx(() => { for (const r of repos) this.db.run('INSERT OR IGNORE INTO company_repos (company_id, repo) VALUES (?, ?)', companyId, r); });
  }

  /** Out of a company means out of its projects as well. */
  removeRepos(companyId: string, repos: string[]): void {
    this.db.tx(() => {
      for (const r of repos) {
        this.db.run('DELETE FROM company_repos WHERE company_id = ? AND repo = ?', companyId, r);
        this.db.run('DELETE FROM project_repos WHERE repo = ? AND project_id IN (SELECT id FROM projects WHERE company_id = ?)', r, companyId);
      }
    });
  }

  /** Added to a project, a repository joins its company too. */
  addProjectRepos(projectId: string, repos: string[]): void {
    const companyId = this.db.get('SELECT company_id FROM projects WHERE id = ?', projectId)?.company_id;
    if (companyId === undefined) return;
    this.db.tx(() => {
      for (const r of repos) {
        this.db.run('INSERT OR IGNORE INTO company_repos (company_id, repo) VALUES (?, ?)', String(companyId), r);
        this.db.run('INSERT OR IGNORE INTO project_repos (project_id, repo) VALUES (?, ?)', projectId, r);
      }
    });
  }

  removeProjectRepos(projectId: string, repos: string[]): void {
    this.db.tx(() => { for (const r of repos) this.db.run('DELETE FROM project_repos WHERE project_id = ? AND repo = ?', projectId, r); });
  }

  // ---- Tasks ------------------------------------------------------------------------------

  /** Tasks with everything about them; `where` narrows the rows (e.g. one id). */
  private load(where = '', ...params: (string | number)[]): Task[] {
    const scope = where ? `WHERE task_id IN (SELECT id FROM tasks ${where})` : '';
    const notes = new Map<number, TaskNote[]>();
    for (const r of this.db.all(`SELECT * FROM task_notes ${scope} ORDER BY id`, ...params)) {
      const id = Number(r.task_id);
      let list = notes.get(id);
      if (!list) notes.set(id, list = []);
      list.push(noteOf(r));
    }
    return this.rows(where, params).map(t => ({ ...t, notes: notes.get(t.id) ?? [] }));
  }

  /**
   * Every task for a page: without its notes (reports make them large), with how many there are,
   * a key that changes when they do, and the start of the latest (whether it asks the owner).
   */
  boardTasks(): (Omit<Task, 'notes'> & { noteCount: number; notesKey: string; lastNote?: string })[] {
    const about = new Map(this.db.all(`SELECT task_id, COUNT(*) AS n, MAX(id) AS last, MAX(COALESCE(edited_at, '')) AS edited
      FROM task_notes GROUP BY task_id`).map(r => [Number(r.task_id), r]));
    const heads = new Map(this.db.all(`SELECT task_id, substr(text, 1, 2000) AS head FROM task_notes
      WHERE id IN (SELECT MAX(id) FROM task_notes GROUP BY task_id)`).map(r => [Number(r.task_id), String(r.head)]));
    return this.rows('', []).map(t => {
      const a = about.get(t.id);
      return {
        ...t, noteCount: a ? Number(a.n) : 0, notesKey: a ? `${a.n}.${a.last}.${a.edited}` : '',
        ...(heads.has(t.id) ? { lastNote: heads.get(t.id) } : {}),
      };
    });
  }

  /** How many notes a task has (an index lookup). */
  noteCount(taskId: number): number {
    return Number(this.db.get('SELECT COUNT(*) AS n FROM task_notes WHERE task_id = ?', taskId)?.n ?? 0);
  }

  /** How many tasks a company has. */
  taskCount(companyId: string): number {
    return Number(this.db.get('SELECT COUNT(*) AS n FROM tasks WHERE company_id = ?', companyId)?.n ?? 0);
  }

  /** Tasks without their notes; `where` narrows the rows. */
  private rows(where: string, params: (string | number)[]): Omit<Task, 'notes'>[] {
    const rows = this.db.all(`SELECT * FROM tasks ${where} ORDER BY id`, ...params);
    if (!rows.length) return [];
    const scope = where ? `WHERE task_id IN (SELECT id FROM tasks ${where})` : '';
    const sessions = grouped(this.db.all(`SELECT task_id, session_id FROM task_sessions ${scope} ORDER BY linked_at, rowid`, ...params), r => Number(r.task_id), r => String(r.session_id));
    const repos = grouped(this.db.all(`SELECT task_id, repo FROM task_repos ${scope} ORDER BY rowid`, ...params), r => Number(r.task_id), r => String(r.repo));
    const skills = grouped(this.db.all(`SELECT task_id, skill_id FROM task_skills ${scope} ORDER BY rowid`, ...params), r => Number(r.task_id), r => String(r.skill_id));
    const overseer = new Map(this.db.all(`SELECT task_id, session_id FROM task_overseer ${scope}`, ...params).map(r => [Number(r.task_id), String(r.session_id)]));
    return rows.map(r => {
      const id = Number(r.id);
      return {
        id, companyId: String(r.company_id), ...(r.project_id ? { projectId: String(r.project_id) } : {}),
        title: String(r.title), description: String(r.description), status: String(r.status) as TaskStatus,
        createdAt: String(r.created_at), updatedAt: String(r.updated_at), createdBy: String(r.created_by),
        sessionIds: sessions.get(id) ?? [], repos: repos.get(id) ?? [],
        ...(overseer.has(id) ? { overseer: overseer.get(id) } : {}),
        skills: skills.get(id) ?? [], keepGoing: !!r.keep_going, ...(r.archived_at ? { archivedAt: String(r.archived_at) } : {}),
      };
    });
  }

  tasks(): Task[] {
    return this.load();
  }

  task(id: number): Task | undefined {
    return this.load('WHERE id = ?', id)[0];
  }

  /** The tasks a session works on (an index lookup: called for every batch of messages). */
  /** The companies of the tasks each session works on, by session (sessions on no task are not listed). */
  sessionCompanies(): Map<string, Set<string>> {
    const by = new Map<string, Set<string>>();
    for (const r of this.db.all('SELECT ts.session_id AS s, t.company_id AS c FROM task_sessions ts JOIN tasks t ON t.id = ts.task_id')) {
      const id = String(r.s);
      let set = by.get(id);
      if (!set) by.set(id, set = new Set());
      set.add(String(r.c));
    }
    return by;
  }

  taskIdsOf(sessionId: string): number[] {
    return this.db.all('SELECT task_id FROM task_sessions WHERE session_id = ? ORDER BY task_id', sessionId).map(r => Number(r.task_id));
  }

  /** Whether any session works on a task. */
  hasTaskSessions(): boolean {
    return !!this.db.get('SELECT 1 FROM task_sessions LIMIT 1');
  }

  /** Unfinished tasks, for the periodic look at their sessions. */
  openTasks(): Task[] {
    return this.load("WHERE status IN ('todo', 'doing')");
  }

  addTask(t: Pick<Task, 'companyId' | 'projectId' | 'title' | 'description' | 'status' | 'createdBy'>): number {
    const now = new Date().toISOString();
    return this.db.run('INSERT INTO tasks (company_id, project_id, title, description, status, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      t.companyId, t.projectId ?? null, t.title, t.description, t.status, now, now, t.createdBy).lastId;
  }

  /** projectId null takes it out of its project; any status but done takes it out of the archive. */
  updateTask(id: number, fields: TaskChanges): void {
    const columns: [string, string | null | undefined][] = [
      ['company_id', fields.companyId], ['project_id', fields.projectId], ['title', fields.title], ['description', fields.description],
      ['status', fields.status], ['archived_at', fields.status && fields.status !== 'done' ? null : undefined],
    ];
    const set = columns.filter(([, v]) => v !== undefined) as [string, string | null][];
    this.db.raw.prepare(`UPDATE tasks SET ${set.map(([c]) => `${c} = ?, `).join('')}updated_at = ? WHERE id = ?`)
      .run(...set.map(([, v]) => v), new Date().toISOString(), id);
  }

  deleteTask(id: number): void {
    this.db.tx(() => {
      for (const table of TASK_TABLES) this.db.run(`DELETE FROM ${table} WHERE task_id = ?`, id);
      this.db.run('DELETE FROM tasks WHERE id = ?', id);
    });
  }

  setArchived(ids: number[], at: string | undefined): void {
    this.db.tx(() => { for (const id of ids) this.db.run('UPDATE tasks SET archived_at = ? WHERE id = ?', at ?? null, id); });
  }

  private setList(table: 'task_repos' | 'task_skills', column: 'repo' | 'skill_id', id: number, values: string[]): void {
    this.db.tx(() => {
      this.db.run(`DELETE FROM ${table} WHERE task_id = ?`, id);
      for (const v of values) this.db.run(`INSERT OR IGNORE INTO ${table} (task_id, ${column}) VALUES (?, ?)`, id, v);
    });
  }

  setTaskRepos(id: number, repos: string[]): void {
    this.setList('task_repos', 'repo', id, repos);
  }

  setTaskSkills(id: number, skills: string[]): void {
    this.setList('task_skills', 'skill_id', id, skills);
  }

  setKeepGoing(id: number, on: boolean): void {
    this.db.run('UPDATE tasks SET keep_going = ? WHERE id = ?', on ? 1 : 0, id);
  }

  setOverseer(id: number, sessionId: string | undefined): void {
    if (!sessionId) this.db.run('DELETE FROM task_overseer WHERE task_id = ?', id);
    else this.db.run('INSERT INTO task_overseer (task_id, session_id, since) VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET session_id = excluded.session_id',
      id, sessionId, new Date().toISOString());
  }

  linkSession(id: number, sessionId: string, review = false): void {
    this.db.run('INSERT OR IGNORE INTO task_sessions (task_id, session_id, linked_at, review) VALUES (?, ?, ?, ?)', id, sessionId, new Date().toISOString(), review ? 1 : 0);
    this.updateTask(id, {});
  }

  unlinkSession(id: number, sessionId: string): void {
    this.db.run('DELETE FROM task_sessions WHERE task_id = ? AND session_id = ?', id, sessionId);
    this.updateTask(id, {});
  }

  /** Sessions started to review a task's work. */
  reviewSessions(): Set<string> {
    return new Set(this.db.all('SELECT session_id FROM task_sessions WHERE review = 1').map(r => String(r.session_id)));
  }

  // ---- Notes ------------------------------------------------------------------------------

  addNote(taskId: number, note: Pick<TaskNote, 'at' | 'by' | 'text' | 'title' | 'context'>): number {
    return this.db.tx(() => {
      const id = this.db.run('INSERT INTO task_notes (task_id, at, by, text, title, context) VALUES (?, ?, ?, ?, ?, ?)',
        taskId, note.at, note.by, note.text, note.title || null, note.context ? 1 : 0).lastId;
      this.updateTask(taskId, {});
      return id;
    });
  }

  note(noteId: number): { taskId: number; note: TaskNote } | undefined {
    const r = this.db.get('SELECT * FROM task_notes WHERE id = ?', noteId);
    return r ? { taskId: Number(r.task_id), note: noteOf(r) } : undefined;
  }

  /** A title of '' takes it away. `by`: who changed it. */
  updateNote(noteId: number, fields: { title?: string; text?: string; context?: boolean }, by?: string): void {
    const found = this.note(noteId);
    if (!found) return;
    const columns: [string, string | number | null | undefined][] = [
      ['title', fields.title === undefined ? undefined : fields.title || null], ['text', fields.text],
      ['context', fields.context === undefined ? undefined : fields.context ? 1 : 0],
    ];
    const set = columns.filter(([, v]) => v !== undefined) as [string, string | number | null][];
    this.db.raw.prepare(`UPDATE task_notes SET ${set.map(([c]) => `${c} = ?, `).join('')}edited_at = ?, edited_by = ? WHERE id = ?`)
      .run(...set.map(([, v]) => v), new Date().toISOString(), by && by !== found.note.by ? by : null, noteId);
    this.updateTask(found.taskId, {});
  }

  deleteNote(noteId: number): void {
    const found = this.note(noteId);
    if (!found) return;
    this.db.run('DELETE FROM task_notes WHERE id = ?', noteId);
    this.updateTask(found.taskId, {});
  }
}
