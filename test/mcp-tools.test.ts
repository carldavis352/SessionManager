// The session tools (src/mcp) against a fake manager API: what each tool asks of the manager, and
// what it tells the agent, in words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DashboardState, RepoBoard, Work } from '../src/shared/protocol/index.ts';
import { ApiError, handleMessage, tools } from '../src/mcp/server.ts';
import { call, fakeApi, state } from './mcp-helpers.ts';

test('it introduces itself and lists its tools; notifications get no reply', async () => {
  const { api } = fakeApi();
  const hello: any = await handleMessage({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, api);
  assert.equal(hello.result.protocolVersion, '2025-03-26');
  assert.deepEqual(hello.result.capabilities, { tools: {} });
  assert.equal(hello.result.serverInfo.name, 'session-manager');
  assert.equal(await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, api), undefined);
  assert.equal(await handleMessage('not a message', api), undefined);
  const list: any = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, api);
  assert.deepEqual(list.result.tools.map((t: any) => t.name), tools.map(t => t.name));
  assert.deepEqual(new Set(tools.map(t => t.name)), new Set([
    'list_devices', 'find_folders', 'list_repos', 'list_companies', 'file_repos', 'add_company', 'add_project', 'list_tasks', 'read_task',
    'add_task', 'update_task', 'continue_task', 'list_sessions', 'read_session', 'start_session', 'stop_session', 'restart_session',
    'resume_session', 'move_session', 'send_prompt', 'list_skills', 'read_skill', 'give_skills', 'save_skill',
  ]));
  // An agent may see and steer sessions; removing them, taking over outside ones and typing keys stay with the person.
  assert.ok(!tools.some(t => /forget|remove|delete|takeover|take_over|input|keys|terminal/.test(t.name)));
  const unknown: any = await handleMessage({ jsonrpc: '2.0', id: 3, method: 'resources/list' }, api);
  assert.equal(unknown.error.code, -32601);
  assert.deepEqual((await handleMessage({ jsonrpc: '2.0', id: 4, method: 'ping' }, api) as any).result, {});
});

test('devices and sessions are listed in words, with what cannot be driven marked', async () => {
  const { api } = fakeApi();
  const devices = (await call(api, 'list_devices')).content[0]!.text;
  assert.match(devices, /pi-kitchen: connected \(linux\)\n {2}CLIs: claude\n {2}claude: models opus, haiku \[effort low\]; effort low, high; its default opus\n {2}Remote Control: not available here \(its app or Claude needs an update\)\n {2}Approved folders: \/home\/alex\/projects/);
  assert.match(devices, /The owner's choice, which a session gets when you name no model or effort \(where its CLI has it\): claude \(model opus, effort high\)/);
  assert.match(devices, /workstation: offline/);
  assert.match(devices, /without the app.*laptop/);
  const sessions = (await call(api, 'list_sessions')).content[0]!.text;
  assert.match(sessions, /s-1 {2}"Fix the login bug"\n {2}claude on pi-kitchen, folder \/home\/alex\/projects\/app/);
  assert.match(sessions, /codex on workstation \(device offline\)/);
  assert.match(sessions, /started outside the app, read-only/);
  const one = (await call(api, 'list_sessions', { device: 'PI-Kitchen' })).content[0]!.text;
  assert.doesNotMatch(one, /ext-1/);
});

test('folders on a device: approved ones, inside one, or found by name', async () => {
  const { api, calls } = fakeApi({
    'GET /api/devices/dev-1/folders?q=example': () => ({ folders: [{ path: '/home/alex/projects/example-project', name: 'example-project' }], truncated: true }),
    'GET /api/devices/dev-1/folders?': () => ({ folders: [] }),
  });
  assert.equal((await call(api, 'find_folders', { device: 'pi-kitchen', search: 'example' })).content[0]!.text,
    'Folders matching "example" on pi-kitchen:\n/home/alex/projects/example-project\n(There are more; narrow the search.)');
  assert.equal((await call(api, 'find_folders', { device: 'pi-kitchen' })).content[0]!.text, 'No folders in there.');
  assert.equal(calls.length, 4);
});

test('repositories are listed by company, with what each device has uncommitted and unpushed', async () => {
  const board = {
    companies: [
      { name: 'Acme Co', repos: [{ key: 'github.com/acme/api', name: 'api', copies: [
        { deviceId: 'dev-1', path: '/home/alex/projects/acme/api', name: 'api', branch: 'main', changed: 3, ahead: 2, lastCommit: { hash: 'abc', subject: 'Add roles', author: 'A', at: new Date().toISOString() } },
        { deviceId: 'dev-2', path: 'C:/work/api', name: 'api', branch: 'fix', changed: 0 },
      ] }] },
      { name: 'personal', repos: [{ key: 'github.com/me/notes', name: 'notes', copies: [{ deviceId: 'dev-2', path: 'C:/work/notes', name: 'notes', changed: 0, error: 'detected dubious ownership' }] }] },
    ],
    devices: [{ deviceId: 'dev-1' }, { deviceId: 'dev-2' }, { deviceId: 'dev-3', error: 'laptop cannot show repositories: its app needs an update there, or git is not installed.' }],
  };
  const { api } = fakeApi({ 'GET /api/repos': () => board, 'GET /api/work': () => ({ companies: [], projects: [], tasks: [] }) });
  const all = (await call(api, 'list_repos')).content[0]!.text;
  assert.match(all, /^Acme Co\n {2}api\n {4}pi-kitchen: \/home\/alex\/projects\/acme\/api, branch main, 3 file\(s\) with uncommitted changes, 2 commit\(s\) not pushed, last commit just now: "Add roles"/);
  assert.match(all, /workstation: C:\/work\/api, branch fix, nothing uncommitted, no commits yet/);
  assert.match(all, /personal\n {2}notes\n {4}workstation: C:\/work\/notes \(git could not read it: detected dubious ownership\)/);
  assert.match(all, /laptop cannot show repositories/);
  const one = (await call(api, 'list_repos', { company: 'acme co', device: 'workstation' })).content[0]!.text;
  assert.equal(one, 'Acme Co\n  api\n    workstation: C:/work/api, branch fix, nothing uncommitted, no commits yet');
  assert.match((await call(api, 'list_repos', { company: 'nope' })).content[0]!.text, /No repositories for a company called "nope". Companies: Acme Co, personal/);
});

test('what the manager cannot do yet (503) is said as it says it; names fall back to keys where repositories only name things', async () => {
  const later = () => { throw new ApiError(503, 'Not available yet: repositories come in a later version.'); };
  const work: Work = {
    companies: [{ id: 'c-acme', name: 'Acme Co', repos: ['github.com/acme/api'] }], projects: [],
    tasks: [{ id: 1, companyId: 'c-acme', title: 'Roles', description: '', status: 'todo', createdAt: state.sessions[0]!.createdAt, updatedAt: state.sessions[0]!.createdAt,
      createdBy: 'dashboard', sessionIds: [], notes: [], repos: ['github.com/acme/api'], skills: [], keepGoing: false }],
    skills: [], overseerSkills: [],
  };
  const { api } = fakeApi({ 'GET /api/repos': later, 'GET /api/work': () => work, 'POST /api/tasks/1/continue': () => {
    throw new ApiError(503, 'Not available yet: the manager\'s AI comes in a later version.');
  } });
  const repos = await call(api, 'list_repos');
  assert.deepEqual([repos.isError, repos.content[0]!.text], [true, 'Not available yet: repositories come in a later version.']);
  assert.equal((await call(api, 'list_companies')).content[0]!.text, 'Acme Co: 1 open task(s), repositories: github.com/acme/api');
  assert.match((await call(api, 'read_task', { task: 1 })).content[0]!.text, /\nRepositories: github\.com\/acme\/api\n/);
  const more = await call(api, 'continue_task', { task: 1, session_id: 's-1' });
  assert.deepEqual([more.isError, more.content[0]!.text], [true, 'Not available yet: the manager\'s AI comes in a later version.']);
});

test('starting and moving go to the device named, and refusals come back as readable errors', async () => {
  const { api, calls } = fakeApi({
    'POST /api/sessions': body => ({ ...state.sessions[0], id: 's-9', cwd: body.cwd, model: body.model, effort: body.effort }),
    'POST /api/sessions/s-1/move': () => ({ session: { ...state.sessions[0], id: 's-10', cwd: 'C:/work/app' }, originalStopped: true }),
    'POST /api/sessions/s-1/stop': () => { throw new Error('Device is offline'); },
  });
  const started = await call(api, 'start_session', { device: 'pi-kitchen', cli: 'claude', folder: '/home/alex/projects/app', prompt: 'hello' });
  assert.match(started.content[0]!.text, /Started session s-9 on pi-kitchen/);
  assert.deepEqual(calls.at(-1), ['POST', '/api/sessions', { deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app', prompt: 'hello' }]);
  // A model and effort of its own, instead of the owner's choice for the CLI.
  const chosen = await call(api, 'start_session', { device: 'pi-kitchen', cli: 'claude', folder: '/home/alex/projects/app', model: 'haiku', effort: 'Low' });
  assert.match(chosen.content[0]!.text, /Started session s-9 \(model haiku, effort low\) on pi-kitchen/);
  assert.deepEqual([(calls.at(-1)![2] as any).model, (calls.at(-1)![2] as any).effort], ['haiku', 'low']);
  // With Remote Control, under a name; or without, whatever the device's default.
  await call(api, 'start_session', { device: 'pi-kitchen', cli: 'claude', folder: '/home/alex/projects/app', name: ' nightly checks ', remote_control: true });
  assert.deepEqual([(calls.at(-1)![2] as any).name, (calls.at(-1)![2] as any).remoteControl], ['nightly checks', true]);
  await call(api, 'start_session', { device: 'pi-kitchen', cli: 'claude', folder: '/home/alex/projects/app', remote_control: false });
  assert.deepEqual([(calls.at(-1)![2] as any).name, (calls.at(-1)![2] as any).remoteControl], [undefined, false]);
  // Not a terminal, and not a CLI it does not know.
  assert.match((await call(api, 'start_session', { device: 'pi-kitchen', cli: 'tmux', folder: '/x' })).content[0]!.text, /cli must be one of claude, codex, grok, hermes, agy/);

  const moved = await call(api, 'move_session', { session_id: 's-1', to_device: 'workstation', note: 'Tests first.' });
  assert.match(moved.content[0]!.text, /^Moved s-1 "Fix the login bug" \(claude on pi-kitchen\): continuing on workstation as session s-10.*The original is stopped\./);
  assert.deepEqual(calls.at(-1)![2], { deviceId: 'dev-2', cwd: undefined, provider: undefined, note: 'Tests first.', stopOriginal: true });

  const refused = await call(api, 'stop_session', { session_id: 's-1' });
  assert.deepEqual([refused.isError, refused.content[0]!.text], [true, 'Device is offline']);
  const noDevice = await call(api, 'start_session', { device: 'nowhere', cli: 'claude', folder: '/x' });
  assert.equal(noDevice.isError, true);
  assert.match(noDevice.content[0]!.text, /No device named "nowhere". Devices: pi-kitchen, workstation/);
  const noTool: any = await handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'forget_session' } }, api);
  assert.equal(noTool.error.code, -32602);
});

test('a company\'s commit email is shown with it and with its tasks', async () => {
  const at = new Date().toISOString();
  const work: Work = {
    companies: [{ id: 'c-acme', name: 'Acme Co', repos: ['github.com/acme/api'], commitEmail: 'dev@acme.example' }, { id: 'c-globex', name: 'Globex', repos: [] }],
    projects: [],
    tasks: [{ id: 7, companyId: 'c-acme', title: 'Roles', description: '', status: 'todo', createdAt: at, updatedAt: at, createdBy: 'dashboard', sessionIds: [], notes: [], repos: [], skills: [], keepGoing: false }],
    skills: [], overseerSkills: [],
  };
  const board: RepoBoard = { companies: [{ id: 'c-acme', name: 'Acme Co', repos: [{ key: 'github.com/acme/api', name: 'api', copies: [] }] }], devices: [] };
  const { api } = fakeApi({ 'GET /api/work': () => work, 'GET /api/repos': () => board });
  assert.equal((await call(api, 'list_companies')).content[0]!.text,
    'Acme Co: 1 open task(s), repositories: api; commits as dev@acme.example\nGlobex: 0 open task(s), no repositories');
  assert.match((await call(api, 'read_task', { task: 7 })).content[0]!.text, /Commits for it are made as dev@acme\.example, its company's email/);
});

test('agy sessions are started, stopped and moved like any other', async () => {
  const withAgy: DashboardState = {
    ...state,
    devices: [{ ...state.devices[0]!, clis: [...state.devices[0]!.clis, { provider: 'agy', path: '/usr/bin/agy', models: [{ id: 'gemini-pro' }] }] }, state.devices[1]!],
    sessions: [...state.sessions, { id: 'agy-1', deviceId: 'dev-1', provider: 'agy', cwd: '/home/alex/projects/app', title: 'Try it', status: 'running', createdAt: '2026-10-04T10:00:00Z', startedBy: 'dashboard' }],
  };
  const { api, calls } = fakeApi({
    'GET /api/state': () => withAgy,
    'POST /api/sessions': body => ({ ...withAgy.sessions.at(-1)!, id: 'agy-2', cwd: body.cwd }),
    'POST /api/sessions/agy-1/stop': () => ({}),
    'POST /api/sessions/agy-1/move': () => ({ session: { ...withAgy.sessions.at(-1)!, id: 'agy-3', deviceId: 'dev-2' }, originalStopped: true }),
    'GET /api/sessions/agy-1/messages': () => [{ role: 'user', text: 'hi' }],
    'GET /api/sessions/agy-1/summary': () => ({ summary: null }),
    'GET /api/sessions/agy-1/screen': () => ({ text: '' }),
  });
  assert.match((await call(api, 'list_devices')).content[0]!.text, /CLIs: claude, agy\n {2}claude: models .*\n {2}agy: models gemini-pro/);
  assert.match((await call(api, 'list_sessions')).content[0]!.text, /agy-1 {2}"Try it"\n {2}agy on pi-kitchen, folder \/home\/alex\/projects\/app\n {2}status running, .*started by dashboard$/);
  assert.match((await call(api, 'read_session', { session_id: 'agy-1' })).content[0]!.text, /Latest messages:\n\[user\] hi/);
  const started = await call(api, 'start_session', { device: 'pi-kitchen', cli: 'agy', folder: '/home/alex/projects/app', prompt: 'go' });
  assert.match(started.content[0]!.text, /Started session agy-2 on pi-kitchen/);
  assert.deepEqual(calls.at(-1), ['POST', '/api/sessions', { deviceId: 'dev-1', provider: 'agy', cwd: '/home/alex/projects/app', prompt: 'go' }]);
  await call(api, 'stop_session', { session_id: 'agy-1' });
  assert.deepEqual(calls.at(-1), ['POST', '/api/sessions/agy-1/stop', {}]);
  const moved = await call(api, 'move_session', { session_id: 'agy-1', to_device: 'workstation', cli: 'agy' });
  assert.match(moved.content[0]!.text, /continuing on workstation as session agy-3/);
  assert.equal((calls.at(-1)![2] as any).provider, 'agy');
  assert.ok(JSON.stringify(tools.find(t => t.name === 'start_session')!.inputSchema).includes('agy'));
});
