// Repositories, companies and projects: where each repository is on each device, and filing them
// into the owner's companies and projects (only when the owner asks).
import type { Company, DashboardState, Project, RepoBoard, Task, Work } from '../../shared/protocol/index.ts';
import type { Tool } from './common.ts';
import { ApiError, ago, clip, deviceName, findDevice, reposIfAny, text } from './common.ts';
import { findCompany, findProject, findRepo, repoNames } from './work.ts';

export const repoTools: Tool[] = [
  {
    name: 'list_repos',
    description: 'The git repositories on every connected device, by the company the owner put them in ("Other" for ones in no company), with the projects each is in. For each copy of a repository: the device, its folder there, the branch, how many files have uncommitted changes and how many commits are not pushed. Use it to see which computer holds which work and where a project already exists. Optionally only one company or one device.',
    inputSchema: {
      type: 'object',
      properties: { company: { type: 'string', description: 'Only this company, e.g. "Acme Co".' }, device: deviceName },
    },
    async run(args, api) {
      const state: DashboardState = await api('GET', '/api/state');
      const only = args.device ? findDevice(state, args.device).id : undefined;
      const company = String(args.company ?? '').trim().toLowerCase();
      const [board, work]: [RepoBoard, Work] = await Promise.all([api('GET', '/api/repos'), api('GET', '/api/work')]);
      const name = (id: string) => state.devices.find(d => d.id === id)?.name ?? 'unknown device';
      const lines: string[] = [];
      for (const c of board.companies) {
        if (company && c.name.toLowerCase() !== company) continue;
        const repos = c.repos.map(r => ({ ...r, copies: r.copies.filter(copy => !only || copy.deviceId === only) })).filter(r => r.copies.length);
        if (!repos.length) continue;
        lines.push(c.name);
        for (const repo of repos) {
          const projects = work.projects.filter(p => p.companyId === c.id && p.repos.includes(repo.key)).map(p => p.name);
          lines.push(`  ${repo.name}${projects.length ? ` (project ${projects.join(', ')})` : ''}`);
          for (const copy of repo.copies) {
            lines.push(copy.error ? `    ${name(copy.deviceId)}: ${copy.path} (git could not read it: ${copy.error})` : `    ${name(copy.deviceId)}: ${copy.path}, ` + [
              copy.branch ? `branch ${copy.branch}` : 'no branch checked out',
              copy.changed ? `${copy.changed} file(s) with uncommitted changes` : 'nothing uncommitted',
              copy.ahead ? `${copy.ahead} commit(s) not pushed` : '',
              copy.behind ? `${copy.behind} behind its remote branch` : '',
              copy.lastCommit ? `last commit ${ago(copy.lastCommit.at)}: "${clip(copy.lastCommit.subject, 80)}"` : 'no commits yet',
            ].filter(Boolean).join(', '));
          }
        }
      }
      const problems = board.devices.filter(d => d.error && (!only || d.deviceId === only)).map(d => d.error!);
      if (!lines.length) {
        lines.push(company ? `No repositories for a company called "${args.company}". Companies: ${board.companies.map(c => c.name).join(', ') || 'none'}` : 'No repositories found.');
      }
      return [...lines, ...(problems.length ? ['', ...problems] : [])].join('\n');
    },
  },
  {
    name: 'list_companies',
    description: 'The owner\'s companies and the projects in each: how many tasks are open, which repositories are in each, and the email commits in a company\'s repositories are made with (the manager sets it in their git config and tells the sessions it starts there). Work is organised as company › project › task. A project is a set of the company\'s repositories that are worked on together; a session for it is started with all of them.',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, api) {
      const [work, board]: [Work, RepoBoard] = await Promise.all([api('GET', '/api/work'), reposIfAny(api)]);
      if (!work.companies.length) return 'No companies are set up yet. The owner makes them in the dashboard, under Companies.';
      const open = (tasks: Task[]) => `${tasks.filter(t => t.status !== 'done').length} open task(s)`;
      const names = repoNames(board);
      const repos = (keys: string[]) => (keys.length ? `repositories: ${keys.map(k => names.get(k) ?? k).join(', ')}` : 'no repositories');
      const loose = board.companies.find(c => !c.id)?.repos.length ?? 0;
      return [
        ...work.companies.map(c => [
          `${c.name}: ${open(work.tasks.filter(t => t.companyId === c.id))}, ${repos(c.repos)}${c.commitEmail ? `; commits as ${c.commitEmail}` : ''}`,
          ...work.projects.filter(p => p.companyId === c.id).map(p =>
            `  ${p.name}: ${open(work.tasks.filter(t => t.projectId === p.id))}, ${repos(p.repos)}${p.description ? ` — ${clip(p.description, 200)}` : ''}`),
        ].join('\n')),
        loose ? `\n${loose} repositories are in no company (list_repos shows them under "Other").` : '',
      ].filter(Boolean).join('\n');
    },
  },
  {
    name: 'file_repos',
    description: 'Adds repositories to a company, or to one of its projects (which adds them to the company too), and takes others out. A repository can be in several projects. Only when the owner asked for it. Name repositories as list_repos does, or by key (github.com/owner/name).',
    inputSchema: {
      type: 'object',
      properties: {
        company: { type: 'string', description: 'A company from list_companies.' },
        project: { type: 'string', description: 'One of its projects; without it, the company itself.' },
        add: { type: 'array', items: text, description: 'Repositories to add.' },
        remove: { type: 'array', items: text, description: 'Repositories to take out. Out of a company also means out of its projects; out of a project, they stay in the company.' },
      },
      required: ['company'],
    },
    async run(args, api) {
      const [work, board]: [Work, RepoBoard] = await Promise.all([api('GET', '/api/work'), api('GET', '/api/repos')]);
      const company = findCompany(work, args.company);
      const project = args.project ? findProject(work, company, args.project) : undefined;
      const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
      const add = list(args.add).map(name => findRepo(board, name));
      const remove = list(args.remove).map(name => findRepo(board, name));
      if (!add.length && !remove.length) throw new Error('Name repositories to add or remove.');
      try {
        await api('POST', project ? `/api/projects/${project.id}/repos` : `/api/companies/${company.id}/repos`, { add, remove });
      } catch (e) {
        // A company with a commit email has it written into its repositories' git settings: the owner files those.
        if (!(e instanceof ApiError && e.status === 403 && company.commitEmail)) throw e;
        throw new Error(`${company.name} has a commit email (${company.commitEmail}), which the manager writes into the git settings of its repositories, so only the owner adds repositories to it or takes them out, in the dashboard. Ask them to; nothing was changed.`);
      }
      const names = repoNames(board);
      const place = [company.name, project?.name].filter(Boolean).join(' › ');
      return [
        add.length ? `Added to ${place}: ${add.map(k => names.get(k) ?? k).join(', ')}.` : '',
        remove.length ? `Taken out of ${place}: ${remove.map(k => names.get(k) ?? k).join(', ')}.` : '',
      ].filter(Boolean).join('\n');
    },
  },
  {
    name: 'add_company',
    description: 'Makes a new company, for repositories and projects to be filed in. Only when the owner asked for it.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Its name.' } }, required: ['name'] },
    async run(args, api) {
      const company: Company = await api('POST', '/api/companies', { name: args.name });
      return `Made the company ${company.name}.`;
    },
  },
  {
    name: 'add_project',
    description: 'Makes a new project in a company: a set of its repositories worked on together. Add its repositories with file_repos. Only when the owner asked for it.',
    inputSchema: {
      type: 'object',
      properties: { company: { type: 'string', description: 'A company from list_companies.' }, name: { type: 'string', description: 'Its name.' }, description: text },
      required: ['company', 'name'],
    },
    async run(args, api) {
      const company = findCompany(await api('GET', '/api/work'), args.company);
      const project: Project = await api('POST', '/api/projects', { companyId: company.id, name: args.name, description: args.description || undefined });
      return `Made the project ${project.name} in ${company.name}.`;
    },
  },
];
