// Skills, the manager's part: kept by name and checked, given to sessions in their first prompt (or
// a prompt of their own while they run), the overseer's own, and versions for one CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceInfo, ManagerMessage, SessionInfo } from '../src/shared/protocol/index.ts';
import type { Hub } from '../src/manager/hub/index.ts';
import { readSkillDraft, readSkillFile } from '../src/manager/text/skilltext.ts';
import { device as baseDevice, makeHub, sid, worker as fakeWorker } from './manager-helpers.ts';
import { startServer } from './manager-server-helpers.ts';

const device = (id: string, name: string, platform = 'linux'): DeviceInfo => baseDevice({
  id, name, hostname: name, platform,
  clis: [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'codex', path: '/usr/bin/codex' }, { provider: 'grok', path: '/usr/bin/grok' }, { provider: 'tmux', path: '/usr/bin/tmux' }],
});
const FOLDER = '/home/alex/projects/overseer';
const APP = '/home/alex/projects/app';

/** Starts and prompts what it is asked to, as a device's worker does. */
function worker(hub: Hub, info: DeviceInfo, n: { next: number }) {
  const w = fakeWorker(hub, (m: ManagerMessage) => m.type === 'start'
    ? { id: sid(++n.next), deviceId: info.id, provider: m.provider, cwd: m.cwd, status: 'running', createdAt: new Date().toISOString(), startedBy: m.startedBy } as SessionInfo
    : undefined);
  w.hello(info, []);
  return { ...w, starts: () => w.of('start'), prompts: () => w.of('prompt').map(m => m.text) };
}

/** A hub with the always-on host (where the overseer runs) and a Windows laptop. */
function setup(hub = makeHub()) {
  hub.useOverseer({ deviceId: 'host', folder: FOLDER });
  const n = { next: 0 };
  return { hub, host: worker(hub, device('host', 'workstation'), n), pc: worker(hub, device('pc', 'laptop', 'win32'), n) };
}

const start = (hub: Hub, deviceId: string, cwd: string, prompt: string | undefined, options: Parameters<Hub['sessions']['start']>[2] = {}, provider: 'claude' | 'codex' | 'grok' | 'tmux' = 'claude') =>
  hub.sessions.start(deviceId, { provider, cwd, ...(prompt ? { prompt } : {}), startedBy: '' }, options);

test('a SKILL.md pasted in whole gives its name and description', () => {
  assert.deepEqual(readSkillFile('---\nname: deploy-app\ndescription: "How we deploy to the host"\n---\n\n# Steps\n1. Push.'),
    { name: 'deploy-app', description: 'How we deploy to the host', body: '\n# Steps\n1. Push.' });
  assert.deepEqual(readSkillFile('---\nname: x\ndescription: >\n  Runs on\n  two lines.\nallowed-tools: Bash\n---\nBody'),
    { name: 'x', description: 'Runs on two lines.', body: 'Body' });
  assert.deepEqual(readSkillFile('No header here.'), { body: 'No header here.' });
  assert.equal(readSkillDraft('```markdown\n## Steps\n1. Run it.\n```'), '## Steps\n1. Run it.');
});

test('skills are kept by name, listed without their instructions, and checked', () => {
  const { hub } = setup();
  const deploy = hub.skills.add({ body: '---\nname: deploy-app\ndescription: How we deploy\n---\nPush to main, then pull on the host.' });
  assert.deepEqual([deploy.name, deploy.description, deploy.body], ['deploy-app', 'How we deploy', 'Push to main, then pull on the host.']);
  assert.throws(() => hub.skills.add({ name: 'Deploy-App', body: 'x' }), /already a skill called Deploy-App/);
  assert.throws(() => hub.skills.add({ name: 'empty', body: '   ' }), /needs its instructions/);
  assert.throws(() => hub.skills.add({ body: 'no name' }), /A name is required/);
  assert.throws(() => hub.skills.add({ name: 'big', body: 'x'.repeat(30_001) }), /too long/);
  const style = hub.skills.add({ name: 'code-style', description: 'Our code style', body: 'Short functions.' });
  // Only what is changed changes.
  const renamed = hub.skills.update(style.id, { name: 'style' });
  assert.deepEqual([renamed.name, renamed.description, renamed.body], ['style', 'Our code style', 'Short functions.']);
  assert.deepEqual(hub.tasks.work().skills.map(s => [s.name, s.description, s.size]), [['deploy-app', 'How we deploy', 36], ['style', 'Our code style', 16]]);
  assert.equal('body' in hub.tasks.work().skills[0]!, false);
  assert.throws(() => hub.skills.update('nope', { name: 'x' }), /Unknown skill/);
  hub.close();
});

test('a session gets its skills after its prompt and before a task\'s instructions; a task\'s skills by default', async () => {
  const { hub, host } = setup();
  const deploy = hub.skills.add({ name: 'deploy-app', description: 'How we deploy', body: 'Push to main, then pull on the host.' });
  const style = hub.skills.add({ name: 'style', body: 'Short functions.' });
  const acme = hub.tasks.addCompany({ name: 'Acme Co' });
  const task = hub.tasks.addTask({ companyId: acme.id, title: 'Ship it', skills: [deploy.id] }, 'dashboard');
  assert.deepEqual(task.skills, [deploy.id]);
  assert.throws(() => hub.tasks.addTask({ companyId: acme.id, title: 'x', skills: ['nope'] }, 'dashboard'), /Unknown skill/);

  // Started for the task, with nothing said about skills: the task's.
  const first = await start(hub, 'host', APP, 'Ship it', { taskIds: [task.id] });
  const prompt = host.starts()[0]!.prompt!;
  assert.match(prompt, /^Ship it\n\n## Skills\nThe owner gives you this skill for this session[\s\S]*### Skill: deploy-app\n\nUse it for: How we deploy\n\nPush to main, then pull on the host\.\n\nYou are working on a task/);
  assert.match(prompt, /## Task report/);
  assert.deepEqual(first.skills, [deploy.id]);
  assert.deepEqual(hub.state().sessions.find(s => s.id === first.id)!.skills, [deploy.id]);

  // Chosen in the dialog: exactly those.
  await start(hub, 'host', APP, 'Look', { taskIds: [task.id], skills: [style.id] }, 'codex');
  assert.match(host.starts()[1]!.prompt!, /### Skill: style\n\nShort functions\./);
  assert.doesNotMatch(host.starts()[1]!.prompt!, /deploy-app/);
  // None chosen: none, and no prompt is made up for a session without one.
  await start(hub, 'host', APP, undefined, { skills: [] });
  assert.equal(host.starts()[2]!.prompt, undefined);
  // A skill only, no prompt: the skill is the prompt.
  await start(hub, 'host', APP, undefined, { skills: [style.id] });
  // A composed prompt that would start with "#" (Claude Code's memory) gets a plain first line when a tool starts it.
  assert.match(host.starts()[3]!.prompt!, /^Prompt:\n## Skills\n/);
  await assert.rejects(start(hub, 'host', '', undefined, { skills: [style.id] }, 'tmux'), /not a terminal/);
  await assert.rejects(start(hub, 'host', APP, undefined, { skills: 'style' }), /given as a list/);
  assert.equal(host.starts().length, 4);
  hub.close();
});

test('the overseer has its own skills: given when it starts, and when they are added while it runs', async () => {
  const { hub, host } = setup();
  const runbook = hub.skills.add({ name: 'runbook', body: 'Check the kitchen Pi first.' });
  const style = hub.skills.add({ name: 'style', body: 'Short functions.' });
  assert.deepEqual(await hub.skills.setOverseerSkills([runbook.id]), [runbook.id]);
  assert.deepEqual(hub.tasks.work().overseerSkills, [runbook.id]);

  // Started in its folder: with its skills.
  const overseer = await start(hub, 'host', FOLDER, 'What runs where?');
  assert.match(host.starts()[0]!.prompt!, /^What runs where\?\n\n## Skills[\s\S]*### Skill: runbook/);
  // Another session elsewhere does not get them.
  await start(hub, 'host', APP, 'Hi');
  assert.equal(host.starts()[1]!.prompt, 'Hi');

  // Added while it runs: told there at once. Taken off the list: not told anything.
  await hub.skills.setOverseerSkills([runbook.id, style.id]);
  assert.match(host.prompts().at(-1)!, /^The owner gives you a skill for the rest of this session[\s\S]*### Skill: style\n\nShort functions\./);
  assert.deepEqual(hub.state().sessions.find(s => s.id === overseer.id)!.skills, [runbook.id, style.id]);
  const told = host.prompts().length;
  await hub.skills.setOverseerSkills([style.id]);
  assert.equal(host.prompts().length, told);
  // With no overseer set up there is none to give them to.
  hub.useOverseer(undefined);
  await assert.rejects(hub.skills.setOverseerSkills([style.id]), /No overseer/);
  hub.close();
});

test('a running session can be given skills and have them taken away; deleting a skill takes it off everything', async () => {
  const { hub, host } = setup();
  const deploy = hub.skills.add({ name: 'deploy-app', body: 'Push to main.' });
  const style = hub.skills.add({ name: 'style', body: 'Short functions.' });
  const acme = hub.tasks.addCompany({ name: 'Acme Co' });
  const task = hub.tasks.addTask({ companyId: acme.id, title: 'Ship it', skills: [deploy.id, style.id] }, 'dashboard');
  await hub.skills.setOverseerSkills([style.id]);
  const s = await start(hub, 'host', APP, 'Go', { skills: [] });

  const now = await hub.skills.give(s.id, { add: [deploy.id] }, { by: 'dashboard' });
  assert.deepEqual(now.skills, [deploy.id]);
  assert.match(host.prompts().at(-1)!, /^The owner gives you a skill for the rest of this session\. Whenever[\s\S]*carry on with what you were doing\.\n\n### Skill: deploy-app\n\nPush to main\.$/);
  // Again: nothing to tell.
  const told = host.prompts().length;
  await hub.skills.give(s.id, { add: [deploy.id] }, { by: 'dashboard' });
  assert.equal(host.prompts().length, told);
  const after = await hub.skills.give(s.id, { remove: [deploy.id], add: [style.id] }, { by: 'dashboard' });
  assert.deepEqual(after.skills, [style.id]);
  assert.match(host.prompts().at(-1)!, /### Skill: style[\s\S]*The owner takes away the skill "deploy-app": do not follow it any more\.$/);
  // While its screen waits for a key, the page is told to answer that first.
  hub.workerMessage(host.link, { type: 'output', sessionId: s.id, data: 'Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No (esc)\r\n' });
  await assert.rejects(hub.skills.give(s.id, { add: [deploy.id] }, { by: 'dashboard' }), /waiting in its terminal/);
  hub.workerMessage(host.link, { type: 'snapshot', sessionId: s.id, data: '> ' });

  hub.skills.delete(style.id);
  assert.deepEqual(hub.tasks.work().skills.map(k => k.name), ['deploy-app']);
  assert.deepEqual(hub.tasks.work().tasks.find(t => t.id === task.id)!.skills, [deploy.id]);
  assert.deepEqual(hub.tasks.work().overseerSkills, []);
  assert.equal(hub.state().sessions.find(x => x.id === s.id)!.skills, undefined);
  await assert.rejects(hub.skills.give(s.id, { add: [style.id] }, { by: 'dashboard' }), /Unknown skill/);
  hub.close();
});

test('on Windows a first prompt too long for a command line is typed in once the session is up', async () => {
  const { hub, pc } = setup();
  const long = hub.skills.add({ name: 'long', body: 'Step.\n'.repeat(4_500) });
  await start(hub, 'pc', 'C:/Users/alex/projects/app', 'Go', { skills: [long.id] });
  assert.equal(pc.starts()[0]!.prompt, undefined);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.match(pc.prompts()[0]!, /^Go\n\n## Skills[\s\S]*### Skill: long/);
  // A short one goes along as before.
  await start(hub, 'pc', 'C:/Users/alex/projects/app', 'Short');
  assert.equal(pc.starts()[1]!.prompt, 'Short');
  // More than a worker takes is refused before anything starts.
  const more = ['more', 'most', 'yet-more'].map((name, i) => hub.skills.add({ name, body: 'xyz'[i]!.repeat(29_000) }));
  await assert.rejects(start(hub, 'pc', 'C:/Users/alex/projects/app', 'Go', { skills: [long.id, ...more.map(s => s.id)] }), /prompt is too long with what the manager adds/);
  assert.equal(pc.starts().length, 2);
  hub.close();
});

test('skills over the API: kept, given to a running session, the overseer\'s, and no AI drafts yet', async () => {
  const s = await startServer();
  const { host } = setup(s.hub);
  try {
    const made = (await s.api('POST', '/api/skills', { name: 'deploy-app', description: 'How we deploy', body: 'Push to main.' })).json;
    assert.equal((await s.api('PATCH', `/api/skills/${made.id}`, { body: 'Push to main, then pull.' })).json.body, 'Push to main, then pull.');
    assert.deepEqual((await s.api('GET', '/api/skills')).json.map((k: { name: string }) => k.name), ['deploy-app']);
    assert.equal((await s.api('POST', '/api/skills/draft', { description: 'x' })).status, 503);
    assert.equal((await s.api('POST', '/api/skills', { name: 'deploy-app', body: 'again' })).status, 409);

    const acme = (await s.api('POST', '/api/companies', { name: 'Acme Co' })).json;
    const task = (await s.api('POST', '/api/tasks', { companyId: acme.id, title: 'Ship it', skills: [made.id] })).json;
    const style = (await s.api('POST', '/api/skills', { name: 'style', description: 'Our style', body: 'Shorter functions.' })).json;
    const started = await s.api('POST', '/api/sessions', { deviceId: 'host', provider: 'claude', cwd: APP, prompt: 'Ship it', taskId: task.id, skills: [made.id, style.id] });
    assert.equal(started.status, 201, started.text);
    assert.match(host.starts().at(-1)!.prompt!, /### Skill: deploy-app[\s\S]*### Skill: style/);

    const plain = (await s.api('POST', '/api/sessions', { deviceId: 'host', provider: 'codex', cwd: APP, prompt: 'Hi' })).json;
    const given = await s.api('POST', `/api/sessions/${plain.id}/skills`, { add: [style.id] });
    assert.deepEqual(given.json.skills, [style.id]);
    assert.match(host.prompts().at(-1)!, /### Skill: style\n\nUse it for: Our style\n\nShorter functions\./);
    assert.deepEqual((await s.api('PUT', '/api/overseer/skills', { skills: [made.id] })).json.skills, [made.id]);
    // Deleting is the owner's alone; deleted, it is off the overseer's list too.
    const app = (await s.api('POST', '/api/access/tokens', { name: 'Helper app' })).json.token;
    assert.equal((await s.api('DELETE', `/api/skills/${made.id}`, undefined, app)).status, 403);
    assert.equal((await s.api('DELETE', `/api/skills/${made.id}`)).status, 200);
    assert.deepEqual((await s.api('GET', '/api/work')).json.overseerSkills, []);
  } finally { await s.close(); }
});

test('a skill can have a version for one CLI: its sessions get that one, and a skill for some CLIs only is not given to others', async () => {
  const { hub, host } = setup();
  // The owner's "how to use models and agents": written for Claude, with its own for Codex; nothing for the rest.
  const agents = hub.skills.add({ name: 'models-and-agents', description: 'Choosing models and agents', body: '', versions: { claude: 'Spawn Sonnet subagents.', codex: 'Use codex exec.' } });
  const style = hub.skills.add({ name: 'style', body: 'Short functions.', versions: { grok: 'Short functions, Grok.' } });
  assert.throws(() => hub.skills.add({ name: 'empty', body: '', versions: { claude: '  ' } }), /needs its instructions/);
  assert.throws(() => hub.skills.add({ name: 'odd', body: 'x', versions: { vim: 'y' } }), /no versions for vim/);
  const listed = hub.tasks.work().skills.find(s => s.id === agents.id)!;
  assert.deepEqual([listed.anyCli, listed.clis], [false, ['claude', 'codex']]);

  // Each session gets the version for its CLI.
  await start(hub, 'host', APP, 'Go', { skills: [agents.id, style.id] });
  const claude = host.starts().at(-1)!.prompt!;
  assert.match(claude, /Spawn Sonnet subagents\./);
  assert.match(claude, /Short functions\./);
  assert.doesNotMatch(claude, /codex exec|Grok/);
  await start(hub, 'host', APP, 'Go', { skills: [agents.id] }, 'codex');
  assert.match(host.starts().at(-1)!.prompt!, /Use codex exec\./);

  // Grok has none of it: refused when chosen for it, left out when it comes with a task.
  await assert.rejects(start(hub, 'host', APP, 'Go', { skills: [agents.id] }, 'grok'), /models-and-agents has no instructions for Grok: it is written for Claude, Codex only/);
  const company = hub.tasks.addCompany({ name: 'Beta Ltd' });
  const task = hub.tasks.addTask({ companyId: company.id, title: 'Try', skills: [agents.id, style.id] }, 'dashboard');
  const grok = await start(hub, 'host', APP, 'Go', { taskIds: [task.id] }, 'grok');
  assert.match(host.starts().at(-1)!.prompt!, /Short functions, Grok\./);
  assert.doesNotMatch(host.starts().at(-1)!.prompt!, /Spawn Sonnet|codex exec/);
  assert.deepEqual(hub.state().sessions.find(s => s.id === grok.id)!.skills, [style.id]);
  // Given to a running session: the same.
  await assert.rejects(hub.skills.give(grok.id, { add: [agents.id] }, { by: 'dashboard' }), /no instructions for Grok/);

  // Changing only the versions keeps the rest; removing the last one leaves the one for any CLI.
  const changed = hub.skills.update(style.id, { versions: {} });
  assert.deepEqual([changed.body, changed.versions], ['Short functions.', undefined]);
  assert.equal(hub.skills.list().find(s => s.id === style.id)!.versions, undefined);
  assert.throws(() => hub.skills.update(agents.id, { versions: null }), /needs its instructions/);
  hub.close();
});
