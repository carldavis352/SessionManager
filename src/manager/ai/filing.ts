// Asking the AI where repositories belong, and which repositories a task needs. It is the owner's
// list: the AI only suggests, the answer is parsed as JSON and checked against what was asked
// about (only repositories that were shown, companies and projects by exact name), and nothing is
// filed until the owner accepts.
import type { Company, Project, RepoBoard, RepoGroup, RepoSuggestion } from '../../shared/protocol/index.ts';
import { OTHER_COMPANY } from '../text/repos.ts';
import type { AssistantBackend } from './assistant.ts';
import { Prompt, jsonIn } from './prompt.ts';

export const FILING_SYSTEM = `You help a developer keep their git repositories in order. They organise their work as companies, \
each with projects. A project is a set of repositories that are worked on together, such as one product's web app, API, \
database and webhooks. You are given the companies and projects there are, and repositories to place. Suggest where each belongs.

Rules:
- Use an existing company or project when one fits, and write its name exactly as given.
- The owner in a repository's key (github.com/<owner>/<name>) is a strong hint: one organisation's repositories usually belong to one company.
- Suggest a new company only for repositories that clearly belong together and fit none of the existing ones.
- Suggest a project only where repositories clearly are parts of one product (counting ones already in that project). \
Otherwise leave the project empty.
- Leave out a repository you cannot place with reasonable confidence.
- Names are short, as the developer would write them.

Answer with JSON only, nothing before or after it:
{"suggestions":[{"repo":"<the key exactly as given>","company":"<name>","project":"<name, or empty>","why":"<a few words>"}]}`;

export const TASK_REPOS_SYSTEM = `You help a developer start an AI coding session for a task. Given the task and the git \
repositories it could concern, say which repositories the session needs to read or change to do it: only those, \
however many that is, and none when it is not clear. When a change in one repository needs a matching change in \
another (an API and the web app that calls it, a database and the code that uses it), name both.

Answer with JSON only, nothing before or after it:
{"repos":["<key exactly as given>"],"why":"<a sentence>"}`;

const MAX_LISTED = 40;
/** Repositories shown to the AI at once; more are left for another round. */
export const MAX_REPOS_SHOWN = 300;
const listNames = (names: string[]) => names.length <= MAX_LISTED ? names.join(', ') : `${names.slice(0, MAX_LISTED).join(', ')} and ${names.length - MAX_LISTED} more`;
const oneLine = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);

const latestOf = (g: RepoGroup) => g.copies.map(c => c.lastCommit).filter(c => !!c).sort((a, b) => b!.at.localeCompare(a!.at))[0];

/** The companies and projects, and the repositories to place, as blocks of data. */
export function filingPrompt(loose: RepoGroup[], within: Company | undefined, companies: Company[], projects: Project[], board: RepoBoard): { system: string; prompt: string } {
  const names = new Map(board.companies.flatMap(c => c.repos).map(g => [g.key, g.name]));
  const nameOf = (key: string) => names.get(key) ?? key.split(/[/:\\]/).pop() ?? key;
  const company = (c: Company) => [
    `- ${c.name}${c.repos.length ? `: ${listNames(c.repos.map(nameOf))}` : ' (no repositories yet)'}`,
    ...projects.filter(p => p.companyId === c.id).map(p =>
      `  - project ${p.name}${p.description ? ` (${oneLine(p.description, 200)})` : ''}: ${listNames(p.repos.map(nameOf)) || 'no repositories yet'}`),
  ].join('\n');
  const repo = (g: RepoGroup) => {
    const paths = [...new Set(g.copies.map(c => c.path))].slice(0, 3).join('; ');
    const latest = latestOf(g);
    return `- ${g.key} | ${g.name} | kept at ${paths}${latest ? ` | last commit: ${oneLine(latest.subject, 100)}` : ''}`;
  };
  return new Prompt()
    .say(within
      ? `Put each of these repositories of the company ${oneLine(within.name, 80)} into one of its projects, or a new project. Leave out the ones that are not part of a project. The company is always the one named in the block.`
      : 'Put each of these repositories, which are in no company yet, into a company, and into one of its projects where one fits.')
    .data('companies', within ? company(within) : companies.map(company).join('\n') || '(none yet)')
    .data('repositories', ['key | name | where it is kept | last commit', ...loose.slice(0, MAX_REPOS_SHOWN).map(repo)].join('\n'))
    .build(FILING_SYSTEM);
}

/** The task and the repositories it may concern, as blocks of data. */
export function taskReposPrompt(task: { title: string; description: string; company: string; project?: Project }, candidates: RepoGroup[], ownOnly: boolean): { system: string; prompt: string } {
  const repo = (g: RepoGroup) => {
    const latest = latestOf(g);
    return `- ${g.key} | ${g.name}${latest ? ` | last commit: ${oneLine(latest.subject, 100)}` : ''}`;
  };
  return new Prompt()
    .say('Say which repositories this task needs.')
    .data('task', [
      `Title: ${task.title}`,
      task.description ? `What needs doing:\n${task.description}` : '',
      `Company: ${task.company}`,
      task.project ? `Project: ${task.project.name}${task.project.description ? ` (${oneLine(task.project.description, 300)})` : ''}` : '',
    ].filter(Boolean).join('\n'), 24_000)
    .say(ownOnly ? 'The block below lists the company\'s repositories.' : 'The block below lists the repositories on the devices (the company has none listed yet).')
    .data('repositories', ['key | name | last commit', ...candidates.slice(0, MAX_REPOS_SHOWN).map(repo)].join('\n'))
    .build(TASK_REPOS_SYSTEM);
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The repositories the AI named, of those it was shown, at most `max`. */
export function readTaskRepos(reply: string, candidates: RepoGroup[], max: number): { repos: string[]; why?: string } {
  const answer = jsonIn(reply) as { repos?: unknown; why?: unknown } | undefined;
  if (!answer || !Array.isArray(answer.repos)) throw new Error('The AI did not answer in a form that can be read. Try again.');
  const known = new Set(candidates.slice(0, MAX_REPOS_SHOWN).map(g => g.key));
  const repos = [...new Set(answer.repos.filter((k): k is string => typeof k === 'string' && known.has(k.trim())).map(k => k.trim()))].slice(0, max);
  const why = text(answer.why, 300);
  return { repos, ...(why ? { why } : {}) };
}

/** The AI's answer as suggestions, keeping only what makes sense: repositories that were asked about, once each, and usable names. */
export function readSuggestions(reply: string, loose: RepoGroup[], within: Company | undefined, companies: Company[], projects: Project[]): RepoSuggestion[] {
  const list = (jsonIn(reply) as { suggestions?: unknown } | undefined)?.suggestions;
  if (!Array.isArray(list)) throw new Error('The AI did not answer in a form that can be read. Try again.');
  const asked = new Map(loose.slice(0, MAX_REPOS_SHOWN).map(g => [g.key, g]));
  const seen = new Set<string>();
  const out: RepoSuggestion[] = [];
  for (const item of list as Record<string, unknown>[]) {
    const group = asked.get(text(item?.repo, 500));
    if (!group || seen.has(group.key)) continue;
    const named = text(item?.company, 80);
    const company = within ?? companies.find(c => c.name.toLowerCase() === named.toLowerCase());
    const companyName = company?.name ?? named;
    if (!companyName || companyName.toLowerCase() === OTHER_COMPANY.toLowerCase()) continue;
    const projectName = text(item?.project, 80);
    const project = company && projectName ? projects.find(p => p.companyId === company.id && p.name.toLowerCase() === projectName.toLowerCase()) : undefined;
    // Within a company, a repository that fits no project is left as it is.
    if (within && !projectName) continue;
    seen.add(group.key);
    const why = text(item?.why, 200);
    out.push({
      repo: group.key, name: group.name, ...(company ? { companyId: company.id } : {}), company: companyName,
      ...(project ? { projectId: project.id } : {}), ...(projectName ? { project: project?.name ?? projectName } : {}), ...(why ? { why } : {}),
    });
  }
  const byName = (a = '', b = '') => a.localeCompare(b, undefined, { sensitivity: 'base' });
  return out.sort((a, b) => byName(a.company, b.company) || byName(a.project, b.project) || byName(a.name, b.name));
}

/** Asks for suggestions (nothing is filed). */
export async function suggestFiling(backend: AssistantBackend, loose: RepoGroup[], within: Company | undefined, companies: Company[], projects: Project[], board: RepoBoard): Promise<RepoSuggestion[]> {
  const request = filingPrompt(loose, within, companies, projects, board);
  return readSuggestions(await backend.complete({ ...request, effort: 'medium' }), loose, within, companies, projects);
}

export async function suggestTaskRepos(backend: AssistantBackend, task: Parameters<typeof taskReposPrompt>[0], candidates: RepoGroup[], ownOnly: boolean, max: number): Promise<{ repos: string[]; why?: string }> {
  const request = taskReposPrompt(task, candidates, ownOnly);
  return readTaskRepos(await backend.complete({ ...request, effort: 'low' }), candidates, max);
}
