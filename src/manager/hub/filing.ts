// Filing repositories with the AI's help: it suggests which company and project each repository
// that is in none belongs to, and which repositories a task needs; the owner accepts or changes the
// suggestion, and only then is anything filed. Where the repositories come from (the devices'
// own lists, built by the Repos part) is `board`: without it these answer 503.
import { randomUUID } from 'node:crypto';
import type { Company, Project, RepoBoard, RepoSuggestion, Work } from '../../shared/protocol/index.ts';
import { suggestFiling, suggestTaskRepos } from '../ai/filing.ts';
import { OTHER_COMPANY } from '../text/repos.ts';
import type { Who } from '../ai/limits.ts';
import type { AI } from './ai.ts';
import type { HubContext } from './context.ts';
import { HubError, fields, words } from './errors.ts';
import type { Caller } from './types.ts';
import type { Tasks } from './tasks.ts';
import { MAX_DIRS } from './tasks.ts';

/** Repositories filed in one go. */
const MAX_FILED = 1000;

export class Filing {
  /** Every repository on every connected device, by company (set by the Repos part). */
  board?: (fresh?: boolean) => Promise<RepoBoard>;
  private ctx: HubContext;
  private ai: AI;
  private tasks: Tasks;

  constructor(ctx: HubContext, ai: AI, tasks: Tasks) {
    this.ctx = ctx;
    this.ai = ai;
    this.tasks = tasks;
  }

  private async repoBoard(): Promise<RepoBoard> {
    if (!this.board) throw new HubError('Repositories are not available on this manager yet: no device has reported any.', 503);
    return this.board();
  }

  /**
   * Without a company: the repositories in no company, into companies (and projects in them). With
   * one: that company's repositories in none of its projects, into projects. It only suggests.
   */
  async suggest(who: Who, body: unknown): Promise<RepoSuggestion[]> {
    const { companyId } = fields(body);
    this.ai.backend();
    const within = companyId === undefined || companyId === null || companyId === '' ? undefined : this.tasks.company(companyId);
    const board = await this.repoBoard();
    const companies = this.ctx.store.work.companies();
    const projects = this.ctx.store.work.projects();
    const inProject = new Set(projects.filter(p => p.companyId === within?.id).flatMap(p => p.repos));
    const loose = within
      ? (board.companies.find(c => c.id === within.id)?.repos ?? []).filter(g => !inProject.has(g.key))
      : board.companies.find(c => !c.id)?.repos ?? [];
    if (!loose.length) return [];
    return this.ai.call(who, backend => suggestFiling(backend, loose, within, companies, projects, board));
  }

  /** Which repositories a task (saved or not yet) needs, from its words. Nothing is saved. */
  async suggestForTask(who: Who, body: unknown): Promise<{ repos: string[]; why?: string }> {
    const f = fields(body);
    this.ai.backend();
    const project = f.projectId ? this.tasks.project(f.projectId) : undefined;
    const company = project ? this.tasks.company(project.companyId) : this.tasks.company(f.companyId);
    const title = words(f.title, 'A title', 200);
    const description = words(f.description, 'The description', 20_000, false);
    const board = await this.repoBoard();
    const all = new Map(board.companies.flatMap(c => c.repos).map(g => [g.key, g]));
    const own = [...new Set([...(project?.repos ?? []), ...company.repos])].flatMap(key => all.get(key) ?? []);
    const candidates = own.length ? own : [...all.values()];
    if (!candidates.length) return { repos: [] };
    return this.ai.call(who, backend => suggestTaskRepos(backend, { title, description, company: company.name, project }, candidates, own.length > 0, MAX_DIRS + 1));
  }

  private repoKey(value: unknown): string {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 500) throw new HubError('Which repository?');
    return value.trim();
  }

  /**
   * Files what the owner accepted of a suggestion: each repository into its company, and its
   * project when it has one. A company or project named there that does not exist yet is made.
   * All of it is checked before anything is made or filed.
   */
  file(body: unknown, caller: Caller | string = 'dashboard'): Work {
    const list = fields(body).suggestions;
    if (!Array.isArray(list) || !list.length) throw new HubError('Nothing to file');
    if (list.length > MAX_FILED) throw new HubError(`At most ${MAX_FILED} repositories at once`);
    const store = this.ctx.store.work;
    const plan = list.map((item: Record<string, unknown> | null) => {
      const repo = this.repoKey(item?.repo);
      const company = store.companies().find(c => c.id === item?.companyId)
        ?? store.companies().find(c => c.name.toLowerCase() === String(item?.company ?? '').trim().toLowerCase());
      const companyName = company?.name ?? words(item?.company, 'A company name', 80);
      if (companyName.toLowerCase() === OTHER_COMPANY.toLowerCase()) throw new HubError(`"${OTHER_COMPANY}" is where repositories without a company are listed; choose another name.`);
      const projectName = words(item?.project, 'A project name', 80, false) || undefined;
      // Into a company with a commit email: the owner's (it changes git settings on the devices).
      if (company) this.tasks.emailGuard(company, caller);
      return { repo, companyName, projectName };
    });
    this.ctx.store.db.tx(() => {
      for (const step of plan) {
        const company: Pick<Company, 'id' | 'name'> = store.companies().find(c => c.name.toLowerCase() === step.companyName.toLowerCase())
          ?? (() => { const made = { id: randomUUID(), name: step.companyName }; store.saveCompany(made); return made; })();
        if (!step.projectName) {
          store.addRepos(company.id, [step.repo]);
          continue;
        }
        const project: Pick<Project, 'id'> = store.projects().find(p => p.companyId === company.id && p.name.toLowerCase() === step.projectName!.toLowerCase())
          ?? (() => { const made = { id: randomUUID(), companyId: company.id, name: step.projectName!, description: '' }; store.saveProject(made); return made; })();
        store.addProjectRepos(project.id, [step.repo]);
      }
    });
    this.ctx.changes.workChanged();
    return this.tasks.work();
  }
}
