// Tasks: listing and reading the owner's board, adding tasks, moving them along with notes, and
// asking a session that worked on one for more (or a review) in that same session.
import type { DashboardState, RepoBoard, SessionInfo, Task, Work } from '../../shared/protocol/index.ts';
import type { Api, Tool } from './common.ts';
import { actingId, aiSession, ago, describe, reposIfAny, text } from './common.ts';
import {
  findCompany, findProject, findSkill, findTask, keepGoing, repoNames, reposNamed, skillNames, skillsOf, statusWords, taskNumber, taskRepos,
  taskStatus,
} from './work.ts';

/** The files its sessions' latest reports found changed, by repository; '' when none were looked up. */
function changedFiles(task: Task, state: DashboardState): string {
  const latest = new Map<string, NonNullable<Task['notes'][number]['files']>>();
  for (const n of task.notes) if (n.files?.length) latest.set(n.by, n.files);
  const files = [...latest.values()].flat();
  if (!files.length) return '';
  const where = (f: (typeof files)[number]) => `${f.repo} on ${state.devices.find(d => d.id === f.deviceId)?.name ?? f.deviceId}`;
  const places = [...new Set(files.map(where))];
  return `Files changed, as of its sessions' latest reports:\n${places.map(place =>
    `  ${place}: ${files.filter(f => where(f) === place).map(f => `${f.path} (${f.commit ? `commit ${f.commit.slice(0, 7)}` : f.kind})`).join(', ')}`).join('\n')}`;
}

const placeOf = (task: Task, work: Work) =>
  [work.companies.find(c => c.id === task.companyId)?.name, work.projects.find(p => p.id === task.projectId)?.name].filter(Boolean).join(' › ');

function taskLine(task: Task, state: DashboardState): string {
  const at = task.sessionIds.map(id => state.sessions.find(s => s.id === id)).filter((s): s is SessionInfo => !!s)
    .map(s => `${s.id} (${s.status} on ${state.devices.find(d => d.id === s.deviceId)?.name ?? 'unknown device'})`);
  return `#${task.id} [${statusWords[task.status]}${task.archivedAt ? ', archived by the owner' : ''}] ${task.title}` + [
    at.length ? `sessions: ${at.join(', ')}` : '', task.notes.length ? `${task.notes.length} note(s)` : '', `updated ${ago(task.updatedAt)}`,
  ].filter(Boolean).map(part => ` · ${part}`).join('');
}

const names = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

async function readTask(args: Record<string, any>, api: Api): Promise<string> {
  const [state, work, board]: [DashboardState, Work, RepoBoard] = await Promise.all([api('GET', '/api/state'), api('GET', '/api/work'), reposIfAny(api)]);
  const task = findTask(work, args.task);
  const working = task.sessionIds.map(id => state.sessions.find(s => s.id === id)).filter((s): s is SessionInfo => !!s);
  const repoName = repoNames(board);
  const project = work.projects.find(p => p.id === task.projectId);
  const repos = task.repos.length ? task.repos : project?.repos ?? [];
  const email = work.companies.find(c => c.id === task.companyId)?.commitEmail;
  return [
    `#${task.id} ${task.title}`,
    `${placeOf(task, work)} · ${statusWords[task.status]} · added by ${task.createdBy} ${ago(task.createdAt)}`,
    task.description ? `What needs doing:\n${task.description}` : 'No description.',
    repos.length
      ? `Repositories${task.repos.length ? '' : ' (its project\'s; the task names none, so use the ones it concerns)'}: ${repos.map(k => repoName.get(k) ?? k).join(', ')}`
      : 'No repositories named, by the task or a project.',
    [
      email ? `Commits for it are made as ${email}, its company's email (the manager tells the sessions it starts in its repositories).` : '',
      task.skills.length ? `Skills its sessions get: ${skillsOf(task.skills, work)}.` : '',
      task.keepGoing ? 'The owner wants it seen through: the manager reminds its session to carry on when it stops before its report.' : '',
      task.attention ? `Needs the owner now: ${task.attention}` : '',
    ].filter(Boolean).join('\n'),
    task.notes.length
      ? `Notes:\n${task.notes.map(n => `[${n.by}, ${ago(n.at)}${n.context ? ', given to its sessions' : ''}]${n.title ? ` ${n.title}:` : ''} ${n.text}`).join('\n')}`
      : 'No notes yet.',
    changedFiles(task, state),
    working.length ? `Sessions:\n${working.map(s => describe(s, state)).join('\n')}` : 'No session is working on it.',
  ].join('\n\n');
}

export const taskTools: Tool[] = [
  {
    name: 'list_tasks',
    description: 'The tasks, by company and project, with each one\'s status and the sessions working on it. Finished ones are left out unless asked for. Optionally only one company, project or status.',
    inputSchema: {
      type: 'object',
      properties: {
        company: { type: 'string', description: 'Only this company.' },
        project: { type: 'string', description: 'Only this project; needs company.' },
        status: taskStatus,
        include_done: { type: 'boolean', description: 'Also list finished tasks (default false).' },
      },
    },
    async run(args, api) {
      const [state, work]: [DashboardState, Work] = await Promise.all([api('GET', '/api/state'), api('GET', '/api/work')]);
      const company = args.company ? findCompany(work, args.company) : undefined;
      if (args.project && !company) throw new Error('Name the company the project is in.');
      const project = args.project ? findProject(work, company!, args.project) : undefined;
      const wanted = (t: Task) => (!company || t.companyId === company.id) && (!project || t.projectId === project.id)
        && (args.status ? t.status === args.status : args.include_done || t.status !== 'done');
      const lines: string[] = [];
      for (const c of work.companies) {
        const tasks = work.tasks.filter(t => t.companyId === c.id && wanted(t));
        if (!tasks.length) continue;
        lines.push(c.name);
        const groups: [string, Task[]][] = [
          ...work.projects.filter(p => p.companyId === c.id).map((p): [string, Task[]] => [p.name, tasks.filter(t => t.projectId === p.id)]),
          ['(no project)', tasks.filter(t => !work.projects.some(p => p.id === t.projectId))],
        ];
        for (const [name, list] of groups) {
          if (list.length) lines.push(`  ${name}`, ...list.map(t => `    ${taskLine(t, state)}`));
        }
      }
      return lines.join('\n') || (args.status || args.include_done ? 'No tasks match.' : 'No open tasks.');
    },
  },
  {
    name: 'read_task',
    description: 'One task in full: what needs doing, the repositories it needs (or its project\'s, when it names none), the notes written on it so far, and the sessions working on it.',
    inputSchema: { type: 'object', properties: { task: taskNumber }, required: ['task'] },
    run: readTask,
  },
  {
    name: 'add_task',
    description: 'Adds a task to a company, optionally in one of its projects. Use it for work the owner asks for that should be tracked, and to split a large task into parts. The owner sees it on the board at once.',
    inputSchema: {
      type: 'object',
      properties: {
        company: { type: 'string', description: 'A company name from list_companies.' },
        project: { type: 'string', description: 'One of that company\'s projects.' },
        title: { type: 'string', description: 'A short name for the task.' },
        description: { type: 'string', description: 'What needs doing and what done looks like.' },
        repos: taskRepos,
        skills: { ...skillNames, description: 'Skills every session for it gets, by name as list_skills shows them.' },
        keep_going: keepGoing,
      },
      required: ['company', 'title'],
    },
    async run(args, api) {
      const work: Work = await api('GET', '/api/work');
      const company = findCompany(work, args.company);
      const project = args.project ? findProject(work, company, args.project) : undefined;
      const repos = names(args.repos).length ? { repos: await reposNamed(api, names(args.repos)) } : {};
      const task: Task = await api('POST', '/api/tasks', {
        companyId: company.id, projectId: project?.id, title: args.title, description: args.description || undefined, ...repos,
        ...(names(args.skills).length ? { skills: names(args.skills).map(name => findSkill(work, name)) } : {}),
        ...(typeof args.keep_going === 'boolean' ? { keepGoing: args.keep_going } : {}),
      });
      return `Added task #${task.id} to ${[company.name, project?.name].filter(Boolean).join(' › ')}.`;
    },
  },
  {
    name: 'update_task',
    description: 'Moves a task along or writes on it. Set status to doing when work starts, and to review when it is finished and ready for the owner; leave done to the owner unless they said to close it. A note records what was found out or done: notes are added, never replaced.',
    inputSchema: {
      type: 'object',
      properties: {
        task: taskNumber, status: taskStatus,
        note: { type: 'string', description: 'What was found out or done, in a few sentences.' },
        note_title: { type: 'string', description: 'A heading for the note, a few words.' },
        title: text, description: text,
        project: { type: 'string', description: 'Move it to this project of its company; an empty string takes it out of its project.' },
        repos: { ...taskRepos, description: `${taskRepos.description} The whole list from now on; an empty list leaves it to its project's.` },
        skills: { ...skillNames, description: 'The skills every session for it gets, by name: the whole list from now on.' },
        keep_going: keepGoing,
      },
      required: ['task'],
    },
    async run(args, api) {
      const work: Work = await api('GET', '/api/work');
      const task = findTask(work, args.task);
      const company = work.companies.find(c => c.id === task.companyId);
      const body: Record<string, unknown> = { status: args.status, title: args.title, description: args.description };
      if (args.project !== undefined) {
        if (args.project !== '' && !company) throw new Error(`Task #${task.id} is in no company the manager knows.`);
        body.projectId = args.project === '' ? null : findProject(work, company!, args.project).id;
      }
      if (Array.isArray(args.repos)) body.repos = args.repos.length ? await reposNamed(api, args.repos) : [];
      if (Array.isArray(args.skills)) body.skills = args.skills.map((name: unknown) => findSkill(work, name));
      if (typeof args.keep_going === 'boolean') body.keepGoing = args.keep_going;
      const now: Task = await api('PATCH', `/api/tasks/${task.id}`, body);
      if (args.note) await api('POST', `/api/tasks/${task.id}/notes`, { title: args.note_title || undefined, text: args.note });
      return `#${now.id} is ${statusWords[now.status]}${args.note ? ', note added' : ''}.`;
    },
  },
  {
    name: 'continue_task',
    description: 'Asks a session that worked on a task for more on it, in that same session (resumed if it stopped) rather than a new one: more work, or with review a review of the work done there (it changes nothing). ' +
      'The owner\'s notes for the task and the report form go with it, and its report is written on the task like any other. Prefer it to a new session for follow-ups and reviews of the same work.',
    inputSchema: {
      type: 'object',
      properties: {
        task: taskNumber, session_id: actingId,
        prompt: { type: 'string', description: 'What it should do next; for a review, anything to look at in particular (optional).' },
        review: { type: 'boolean', description: 'Review the work done instead of doing more.' },
      },
      required: ['task', 'session_id'],
    },
    async run(args, api) {
      const work: Work = await api('GET', '/api/work');
      const task = findTask(work, args.task);
      const { session } = await aiSession(api, args.session_id);
      const result = await api('POST', `/api/tasks/${task.id}/continue`, { sessionId: session.id, prompt: args.prompt || undefined, review: args.review === true });
      return `${result.delivered ? 'Sent' : 'Queued until its device is back'}: ${args.review ? 'a review' : 'more work'} on #${task.id} in session ${session.id}. Its report will be written on the task.`;
    },
  },
];
