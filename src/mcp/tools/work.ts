// Finding the owner's companies, projects, tasks, repositories and skills by the names an agent
// gives, with an error that lists what there is when a name matches nothing.
import type { Company, Project, RepoBoard, Task, TaskStatus, Work } from '../../shared/protocol/index.ts';
import type { Api } from './common.ts';

export function findCompany(work: Work, name: unknown): Company {
  const wanted = String(name ?? '').trim().toLowerCase();
  const company = work.companies.find(c => c.id === name || c.name.toLowerCase() === wanted);
  if (!company) throw new Error(`No company called "${name}". Companies: ${work.companies.map(c => c.name).join(', ') || 'none yet; the owner sets them up'}`);
  return company;
}

export function findProject(work: Work, company: Company, name: unknown): Project {
  const wanted = String(name ?? '').trim().toLowerCase();
  const inCompany = work.projects.filter(p => p.companyId === company.id);
  const project = inCompany.find(p => p.id === name || p.name.toLowerCase() === wanted);
  if (!project) throw new Error(`${company.name} has no project called "${name}". Its projects: ${inCompany.map(p => p.name).join(', ') || 'none'}`);
  return project;
}

export function findTask(work: Work, id: unknown): Task {
  const task = work.tasks.find(t => t.id === Number(id));
  if (!task) throw new Error(`There is no task #${id}.`);
  return task;
}

/** Repository keys and the names they are listed by. */
export const repoNames = (board: RepoBoard): Map<string, string> => new Map(board.companies.flatMap(c => c.repos).map(g => [g.key, g.name]));

/** A repository's key, from its key or its name as list_repos shows it. */
export function findRepo(board: RepoBoard, name: unknown): string {
  const wanted = String(name ?? '').trim().toLowerCase();
  const all = [...new Map(board.companies.flatMap(c => c.repos).map(g => [g.key, g])).values()];
  const byKey = all.find(g => g.key === wanted);
  if (byKey) return byKey.key;
  const named = all.filter(g => g.name.toLowerCase() === wanted);
  if (named.length === 1) return named[0]!.key;
  if (named.length > 1) throw new Error(`More than one repository is called "${name}": ${named.map(g => g.key).join(', ')}. Name it by its key.`);
  throw new Error(`No repository called "${name}" on the connected devices. list_repos shows them.`);
}

/** Repository keys for names as list_repos shows them (or keys). */
export async function reposNamed(api: Api, names: unknown[]): Promise<string[]> {
  const board: RepoBoard = await api('GET', '/api/repos');
  return names.map(name => findRepo(board, name));
}

/** A skill's id, from its name as list_skills shows it (or its id). */
export function findSkill(work: Work, name: unknown): string {
  const wanted = String(name ?? '').trim().toLowerCase();
  const skill = work.skills.find(s => s.id === name || s.name.toLowerCase() === wanted);
  if (!skill) throw new Error(`No skill called "${name}". Skills: ${work.skills.map(s => s.name).join(', ') || 'none yet; the owner adds them under Skills'}`);
  return skill.id;
}

export const skillNames = { type: 'array', items: { type: 'string' }, description: 'Skills by name, as list_skills shows them.' };
export const skillsOf = (ids: string[], work: Work): string => ids.map(id => work.skills.find(s => s.id === id)?.name ?? id).join(', ');

export const statusWords: Record<TaskStatus, string> = { todo: 'to do', doing: 'in progress', review: 'in review', done: 'done' };
export const taskNumber = { type: 'integer', description: 'A task number from list_tasks.' };
export const taskStatus = {
  type: 'string', enum: ['todo', 'doing', 'review', 'done'],
  description: 'todo: not started. doing: in progress. review: finished and waiting for the owner to look. done: accepted.',
};
export const keepGoing = {
  type: 'boolean',
  description: 'See it through: when its session stops before writing a report that finishes the task (or asks the owner something), the manager tells it to carry on. Only when the owner asked for it.',
};
export const taskRepos = {
  type: 'array', items: { type: 'string' },
  description: 'The repositories the task needs, by name as list_repos shows them or by key. Without them a session for it gets its project\'s.',
};
