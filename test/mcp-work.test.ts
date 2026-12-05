// The session tools for the owner's work: companies, projects, repositories filed in them, tasks,
// and skills.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RepoBoard, Skill, Work } from '../src/shared/protocol/index.ts';
import { ApiError, tools } from '../src/mcp/server.ts';
import { call, fakeApi } from './mcp-helpers.ts';

const now = () => new Date().toISOString();

function board(): { work: Work; repos: RepoBoard } {
  const work: Work = {
    companies: [{ id: 'c-acme', name: 'Acme Co', repos: ['github.com/acme/api', 'github.com/acme/web'] }, { id: 'c-club', name: 'Riverside Club', repos: [] }],
    projects: [{ id: 'p-suite', companyId: 'c-acme', name: 'Example Suite', description: 'The web app and its API.', repos: ['github.com/acme/web', 'github.com/acme/api'] }],
    tasks: [
      { id: 1, companyId: 'c-acme', projectId: 'p-suite', title: 'Role names in the API', description: 'Issue 12.', status: 'doing',
        createdAt: now(), updatedAt: now(), createdBy: 'dashboard', sessionIds: ['s-1'],
        notes: [
          { id: 1, at: now(), by: 'Claude overseer', text: 'The API side is done.' },
          { id: 2, at: now(), by: 'dashboard', title: 'Roles', text: 'Admin, editor, viewer.', context: true },
          { id: 3, at: now(), by: 'Claude on pi-kitchen', text: '## Task report\nStatus: review', files: [
            { deviceId: 'dev-1', repo: '/home/alex/projects/api', path: 'src/roles.ts', kind: 'modified' },
            { deviceId: 'dev-1', repo: '/home/alex/projects/api', path: 'src/old.ts', kind: 'deleted', commit: 'abc1234def' },
          ] },
        ], repos: [], skills: [], keepGoing: false },
      { id: 2, companyId: 'c-acme', title: 'Renew the certificate', description: '', status: 'todo',
        createdAt: now(), updatedAt: now(), createdBy: 'dashboard', sessionIds: [], notes: [], repos: ['github.com/acme/api'], skills: [], keepGoing: false },
      { id: 3, companyId: 'c-club', title: 'Map the mixer scenes', description: '', status: 'done',
        createdAt: now(), updatedAt: now(), createdBy: 'dashboard', sessionIds: [], notes: [], repos: [], skills: [], keepGoing: false },
    ],
    skills: [], overseerSkills: [],
  };
  const repos: RepoBoard = { companies: [
    { id: 'c-acme', name: 'Acme Co', repos: [{ key: 'github.com/acme/api', name: 'api', copies: [] }, { key: 'github.com/acme/web', name: 'web', copies: [] }] },
    { name: 'Other', repos: [{ key: 'github.com/me/notes', name: 'notes', copies: [] }, { key: 'github.com/you/notes', name: 'notes', copies: [] }] },
  ], devices: [] };
  return { work, repos };
}

test('companies and projects are listed, made, and repositories filed in them', async () => {
  const { work, repos } = board();
  const { api, calls } = fakeApi({
    'GET /api/work': () => work, 'GET /api/repos': () => repos,
    'POST /api/companies/c-acme/repos': () => work.companies[0], 'POST /api/projects/p-suite/repos': () => work.projects[0],
    'POST /api/companies': body => ({ id: 'c-new', name: body.name, repos: [] }),
    'POST /api/projects': body => ({ id: 'p-new', ...body, repos: [] }),
  });
  const say = async (name: string, args: object = {}) => (await call(api, name, args)).content[0]!.text;
  assert.equal(await say('list_companies'), [
    'Acme Co: 2 open task(s), repositories: api, web', '  Example Suite: 1 open task(s), repositories: web, api — The web app and its API.', 'Riverside Club: 0 open task(s), no repositories',
    '', '2 repositories are in no company (list_repos shows them under "Other").',
  ].join('\n'));
  // Filing repositories, by name or key; a name two repositories share has to be a key.
  assert.equal(await say('file_repos', { company: 'acme co', project: 'example suite', add: ['github.com/me/notes'], remove: ['api'] }),
    'Added to Acme Co › Example Suite: notes.\nTaken out of Acme Co › Example Suite: api.');
  assert.deepEqual(calls.at(-1), ['POST', '/api/projects/p-suite/repos', { add: ['github.com/me/notes'], remove: ['github.com/acme/api'] }]);
  assert.match(await say('file_repos', { company: 'Acme Co', add: ['notes'] }), /More than one repository is called "notes": github.com\/me\/notes, github.com\/you\/notes/);
  assert.match(await say('file_repos', { company: 'Acme Co', add: ['nope'] }), /No repository called "nope"/);
  assert.match(await say('file_repos', { company: 'Acme Co' }), /Name repositories to add or remove/);
  assert.equal(await say('add_company', { name: 'Personal' }), 'Made the company Personal.');
  assert.equal(await say('add_project', { company: 'Riverside Club', name: 'Sound desk' }), 'Made the project Sound desk in Riverside Club.');
  assert.deepEqual(calls.at(-1), ['POST', '/api/projects', { companyId: 'c-club', name: 'Sound desk', description: undefined }]);
  // Renaming companies and projects, and deleting anything, stay with the owner.
  assert.ok(!tools.some(t => /company|project/.test(t.name) && /^(update|rename|delete|remove)/.test(t.name)));
  assert.ok(!tools.some(t => /^(delete|remove)/.test(t.name)));
});

test('tasks are listed by company and project, read in full, added and moved along', async () => {
  const { work, repos } = board();
  const { api, calls } = fakeApi({
    'GET /api/work': () => work, 'GET /api/repos': () => repos,
    'POST /api/tasks': body => ({ id: 4, ...body }),
    'PATCH /api/tasks/1': body => ({ ...work.tasks[0], status: body.status ?? 'doing' }),
    'POST /api/tasks/1/notes': body => ({ id: 2, at: now(), by: 'Claude overseer', ...body }),
    'POST /api/tasks/1/continue': () => ({ delivered: true }),
    'POST /api/sessions': body => ({ id: 's-9', cwd: body.cwd, dirs: body.dirs }),
  });
  const say = async (name: string, args: object = {}) => (await call(api, name, args)).content[0]!.text;
  // Finished tasks are left out unless asked for.
  assert.equal(await say('list_tasks'), [
    'Acme Co', '  Example Suite', '    #1 [in progress] Role names in the API · sessions: s-1 (running on pi-kitchen) · 3 note(s) · updated just now',
    '  (no project)', '    #2 [to do] Renew the certificate · updated just now',
  ].join('\n'));
  assert.match(await say('list_tasks', { include_done: true }), /Riverside Club\n {2}\(no project\)\n {4}#3 \[done\] Map the mixer scenes/);
  assert.equal(await say('list_tasks', { company: 'acme co', project: 'example suite' }), 'Acme Co\n  Example Suite\n    #1 [in progress] Role names in the API · sessions: s-1 (running on pi-kitchen) · 3 note(s) · updated just now');
  assert.equal(await say('list_tasks', { company: 'Riverside Club' }), 'No open tasks.');
  assert.match(await say('list_tasks', { company: 'Nope' }), /No company called "Nope". Companies: Acme Co, Riverside Club/);
  assert.match(await say('list_tasks', { company: 'Acme Co', project: 'Nope' }), /Acme Co has no project called "Nope". Its projects: Example Suite/);

  const read = await say('read_task', { task: 1 });
  assert.match(read, /^#1 Role names in the API\n\nAcme Co › Example Suite · in progress · added by dashboard just now\n\nWhat needs doing:\nIssue 12\./);
  assert.match(read, /Notes:\n\[Claude overseer, just now\] The API side is done\.\n\[dashboard, just now, given to its sessions\] Roles: Admin, editor, viewer\./);
  assert.match(read, /\nFiles changed, as of its sessions' latest reports:\n {2}\/home\/alex\/projects\/api on pi-kitchen: src\/roles\.ts \(modified\), src\/old\.ts \(commit abc1234\)\n/);
  // Its project's repositories, as it names none; one that names its own has those.
  assert.match(read, /Repositories \(its project's; the task names none, so use the ones it concerns\): web, api/);
  assert.match(await say('read_task', { task: 2 }), /\nRepositories: api\n/);
  assert.match(await say('read_task', { task: 3 }), /No repositories named, by the task or a project\./);
  assert.match(read, /Sessions:\ns-1 {2}"Fix the login bug"/);
  assert.match(await say('read_task', { task: 9 }), /There is no task #9/);

  assert.equal(await say('add_task', { company: 'acme co', project: 'Example Suite', title: 'Write the release notes', description: 'For 2.4' }), 'Added task #4 to Acme Co › Example Suite.');
  assert.deepEqual(calls.at(-1), ['POST', '/api/tasks', { companyId: 'c-acme', projectId: 'p-suite', title: 'Write the release notes', description: 'For 2.4' }]);
  assert.equal(await say('update_task', { task: 1, status: 'review', note: 'Ready to look at.', note_title: 'Done here' }), '#1 is in review, note added.');
  assert.deepEqual(calls.slice(-2), [
    ['PATCH', '/api/tasks/1', { status: 'review', title: undefined, description: undefined }],
    ['POST', '/api/tasks/1/notes', { title: 'Done here', text: 'Ready to look at.' }],
  ]);
  // More on a task in the session that worked on it, or a review there.
  assert.equal(await say('continue_task', { task: 1, session_id: 's-1', review: true }), 'Sent: a review on #1 in session s-1. Its report will be written on the task.');
  assert.deepEqual(calls.at(-1), ['POST', '/api/tasks/1/continue', { sessionId: 's-1', prompt: undefined, review: true }]);
  await say('update_task', { task: 1, project: '' });
  assert.equal((calls.at(-1)![2] as any).projectId, null);
  // The repositories a task needs, by name.
  await say('add_task', { company: 'Acme Co', title: 'Both', repos: ['api', 'web'] });
  assert.deepEqual((calls.at(-1)![2] as any).repos, ['github.com/acme/api', 'github.com/acme/web']);
  await say('update_task', { task: 1, repos: [] });
  assert.deepEqual((calls.at(-1)![2] as any).repos, []);

  // A session started for a task is tied to it.
  assert.equal(await say('start_session', { device: 'pi-kitchen', cli: 'claude', folder: '/home/alex/projects/api', prompt: 'Do it', task: 1 }),
    'Started session s-9 on pi-kitchen in /home/alex/projects/api for task #1. Its report will be written on the task.');
  assert.equal((calls.at(-1)![2] as any).taskId, 1);
  // A review of it; a review needs the task.
  assert.match(await say('start_session', { device: 'pi-kitchen', cli: 'claude', folder: '/home/alex/projects/api', task: 1, review: true }), /to review task #1/);
  assert.equal((calls.at(-1)![2] as any).review, true);
  assert.match(await say('start_session', { device: 'pi-kitchen', cli: 'claude', folder: '/home/alex/projects/api', review: true }), /A review is of a task/);
  // A project's other repositories go along.
  assert.equal(await say('start_session', { device: 'pi-kitchen', cli: 'claude', folder: '/home/alex/projects/api', also_folders: ['/home/alex/projects/web', ''], prompt: 'Both' }),
    'Started session s-9 on pi-kitchen in /home/alex/projects/api, also working in /home/alex/projects/web.');
  assert.deepEqual((calls.at(-1)![2] as any).dirs, ['/home/alex/projects/web']);
});

test('skills are listed, read in the version for a CLI, given to a session and written', async () => {
  const { work } = board();
  work.skills = [
    { id: 'k-1', name: 'deploy', description: 'How we deploy.', updatedAt: now(), size: 10, anyCli: true, clis: ['codex'] },
    { id: 'k-2', name: 'style', description: '', updatedAt: now(), size: 5, anyCli: false, clis: ['claude'] },
  ];
  work.overseerSkills = ['k-1'];
  const skills: Skill[] = [
    { id: 'k-1', name: 'deploy', description: 'How we deploy.', body: 'Run the script.', versions: { codex: 'Run it with care.' }, createdAt: now(), updatedAt: now() },
    { id: 'k-2', name: 'style', description: '', body: '', versions: { claude: 'Two spaces.' }, createdAt: now(), updatedAt: now() },
  ];
  const { api, calls } = fakeApi({
    'GET /api/work': () => work, 'GET /api/skills': () => skills,
    'POST /api/sessions/s-1/skills': body => ({ id: 's-1', skills: body.add }),
    'PATCH /api/skills/k-1': body => ({ ...skills[0], ...body }),
    'POST /api/skills': body => ({ id: 'k-3', ...body }),
  });
  const say = async (name: string, args: object = {}) => (await call(api, name, args)).content[0]!.text;
  assert.match(await say('list_skills'), /^deploy \(own versions for codex\) \(you have it\): How we deploy\.\nstyle \(only for claude sessions\): \(no description\)/);
  assert.match(await say('read_skill', { skill: 'Deploy' }), /This is the one for any CLI\.\n\nRun the script\.$/);
  assert.match(await say('read_skill', { skill: 'deploy', cli: 'codex' }), /the codex version\.\n\nRun it with care\.$/);
  assert.match(await say('read_skill', { skill: 'style' }), /Two spaces\.$/);
  assert.match(await say('read_skill', { skill: 'style', cli: 'grok' }), /style has no instructions for grok: it is written for claude only\./);
  assert.equal(await say('give_skills', { session_id: 's-1', add: ['deploy'] }), 's-1 has these skills: deploy.');
  assert.deepEqual(calls.at(-1), ['POST', '/api/sessions/s-1/skills', { add: ['k-1'], remove: [] }]);
  assert.match(await say('give_skills', { session_id: 's-1' }), /Name skills to add or remove/);
  assert.equal(await say('save_skill', { name: 'deploy', instructions: 'New.', cli: 'grok' }), 'Rewrote the skill deploy\'s grok version.');
  assert.deepEqual((calls.at(-1)![2] as any).versions, { codex: 'Run it with care.', grok: 'New.' });
  assert.equal(await say('save_skill', { name: 'release', instructions: 'Tag it.' }), 'Added the skill release.');
});

test('with an AI app\'s token a new skill can be added, and changing one is said to be the owner\'s', async () => {
  const { work } = board();
  work.skills = [{ id: 'k-1', name: 'deploy', description: '', updatedAt: now(), size: 3, anyCli: true }];
  const { api } = fakeApi({
    'GET /api/work': () => work,
    'PATCH /api/skills/k-1': () => { throw new ApiError(403, 'This token cannot do that: it is for the owner, signed in on the dashboard.'); },
    'POST /api/skills': body => ({ id: 'k-2', ...body }),
  });
  const rewrite = await call(api, 'save_skill', { name: 'Deploy', instructions: 'Push it.' });
  assert.equal(rewrite.isError, true);
  assert.match(rewrite.content[0]!.text, /^There is a skill called deploy already, and only the owner can change it \(in the dashboard, under Skills\)\. Save yours under a new name/);
  assert.equal((await call(api, 'save_skill', { name: 'deploy-staging', instructions: 'Push it.' })).content[0]!.text, 'Added the skill deploy-staging.');
});

test('filing into a company with a commit email, refused to a token, says why and that it is the owner\'s', async () => {
  const { work, repos } = board();
  work.companies[0]!.commitEmail = 'dev@acme.example';
  const { api } = fakeApi({
    'GET /api/work': () => work, 'GET /api/repos': () => repos,
    'POST /api/companies/c-acme/repos': () => { throw new ApiError(403, 'Acme Co has a commit email'); },
  });
  const said = (await call(api, 'file_repos', { company: 'Acme Co', add: ['github.com/me/notes'] })).content[0]!.text;
  assert.match(said, /Acme Co has a commit email \(dev@acme\.example\).*only the owner adds repositories to it or takes them out.*nothing was changed/);
});
