// Tasks the owner wants seen through: their sessions are told to carry on when they go quiet before
// their report. And sessions waiting for a key: nothing is typed into them (a tool's prompts and
// the manager's own words are held until the question is answered), and their task shows it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER } from '../src/manager/hub/index.ts';
import { device, makeHub, session, sid, until, wait, worker } from './manager-helpers.ts';
import { signIn, socketWorker, startServer } from './manager-server-helpers.ts';

const FOLDER = '/home/alex/projects/session-overseer';
const DB = '/home/alex/projects/db';
const QUIET = 1_000;
/** Long enough after everything so far for any session to count as quiet. */
const later = () => Date.now() + 5 * QUIET;
const MENU = ' Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. Yes, and don\'t ask again\r\n   3. No (esc)\r\n';
const AT_WORK = '\r\n'.repeat(3) + Array.from({ length: 60 }, (_, i) => `● step ${i}`).join('\r\n');
const HERMES = { by: 'Hermes on Telegram' };
const OVERSEER_TOOLS = { by: 'Claude overseer' };

function setup(max = 10) {
  const hub = makeHub({ quietMs: QUIET, keepGoingMax: max });
  hub.useOverseer({ deviceId: 'host', folder: FOLDER });
  let n = 0;
  const join = (id: string, name: string) => {
    const w = worker(hub, m => (m.type === 'start'
      ? session({ id: sid(100 + ++n), deviceId: id, provider: m.provider, cwd: m.cwd, startedBy: m.startedBy, createdAt: new Date().toISOString() }) : undefined));
    w.hello(device({ id, name, hostname: name }));
    return { ...w, prompts: () => w.of('prompt').map(m => m.text) };
  };
  const host = join('host', 'workstation');
  const pi = join('pi', 'pi-kitchen');
  const acme = hub.tasks.addCompany({ name: 'Acme Co' });
  const say = (sessionId: string, role: 'user' | 'assistant', text: string) =>
    hub.workerMessage(pi.link, { type: 'messages', sessionId, messages: [{ role, text, timestamp: new Date().toISOString() }] });
  /** The overseer's own session, and a task session it started (so it runs that task). */
  const overseen = async (taskId: number, prompt: string) => {
    const overseer = await hub.sessions.start('host', { provider: 'claude', cwd: FOLDER, startedBy: 't' });
    const s = await hub.sessions.start('pi', { provider: 'claude', cwd: DB, prompt, startedBy: 't' }, { taskIds: [taskId] }, { ...OVERSEER_TOOLS, from: overseer.id });
    return { overseer, s };
  };
  return { hub, host, pi, acme, say, overseen };
}

test('a task to be seen through: its session is told to carry on when it stops before its report', async () => {
  const { hub, pi, acme, say } = setup();
  const task = hub.tasks.addTask({ companyId: acme.id, title: 'Clean up the database', keepGoing: true }, 'dashboard');
  const s = await hub.sessions.start('pi', { provider: 'claude', cwd: DB, prompt: 'Clean it up', startedBy: 'dashboard' }, { taskIds: [task.id] });
  assert.match(pi.of('start')[0]!.prompt!, /- Keep working until the task is complete\. Do not stop to give a progress update/);

  // Still working (it just wrote): nothing.
  say(s.id, 'user', 'Clean it up');
  say(s.id, 'assistant', 'I have looked at the tables. Shall I go on with the migrations?');
  hub.taskWatch.check(Date.now());
  assert.equal(pi.prompts().length, 0);
  // Quiet since, with the last word and no report: told to carry on, once for that message.
  hub.taskWatch.check(later());
  assert.equal(pi.prompts().length, 1);
  assert.match(pi.prompts()[0]!, /^\[Keep going 1\/10\] Task #1 is not finished: no report has finished it\. Carry on with the work now, without waiting for the owner to confirm/);
  assert.equal(pi.of('prompt')[0]!.source, 'tool', 'the manager\'s words are not the owner\'s');
  hub.taskWatch.check(later());
  assert.equal(pi.prompts().length, 1);

  // It answers and stops again: told again.
  say(s.id, 'user', pi.prompts()[0]!);
  say(s.id, 'assistant', 'Migrations written. Next I will run them.');
  hub.taskWatch.check(later());
  assert.match(pi.prompts()[1]!, /^\[Keep going 2\/10\]/);

  // It asks the owner (blocked): that is a stop on purpose, and it waits for them.
  say(s.id, 'user', pi.prompts()[1]!);
  say(s.id, 'assistant', 'I need the production password.\n\n## Task report\nStatus: blocked\nOpen questions: the password?');
  hub.taskWatch.check(later());
  assert.equal(pi.prompts().length, 2);
  assert.equal(hub.tasks.work().tasks[0]!.status, 'doing');

  // The owner answers; it works on and reports the task finished: it moves on, and nothing more is said.
  say(s.id, 'user', 'It is in the vault.');
  say(s.id, 'assistant', 'Working on it.');
  hub.taskWatch.check(later());
  assert.equal(pi.prompts().length, 3);
  say(s.id, 'user', pi.prompts()[2]!);
  say(s.id, 'assistant', 'Done.\n\n## Task report\nStatus: review\nWhat was done: cleaned.');
  assert.equal(hub.tasks.work().tasks[0]!.status, 'review');
  say(s.id, 'user', 'Thanks, one more thing?');
  say(s.id, 'assistant', 'Sure.');
  hub.taskWatch.check(later());
  assert.equal(pi.prompts().length, 3);
  hub.close();
});

test('only for a task the owner wants seen through, never for a review, and not forever', async () => {
  const { hub, pi, acme, say } = setup(2);
  const plain = hub.tasks.addTask({ companyId: acme.id, title: 'Plain' }, 'dashboard');
  const a = await hub.sessions.start('pi', { provider: 'claude', cwd: DB, prompt: 'Go', startedBy: 'dashboard' }, { taskIds: [plain.id] });
  assert.doesNotMatch(pi.of('start')[0]!.prompt!, /Keep working until/);
  say(a.id, 'assistant', 'Halfway there.');
  hub.taskWatch.check(later());
  assert.equal(pi.prompts().length, 0);

  // Asked for when it is run: kept on the task.
  const review = await hub.sessions.start('pi', { provider: 'codex', cwd: DB, prompt: 'Review', startedBy: 'dashboard' }, { taskIds: [plain.id], review: true, keepGoing: true });
  assert.equal(hub.tasks.work().tasks[0]!.keepGoing, false, 'a review does not change it');
  say(review.id, 'assistant', 'Looking.');
  const b = await hub.sessions.start('pi', { provider: 'claude', cwd: DB, prompt: 'Go on', startedBy: 'dashboard' }, { taskIds: [plain.id], keepGoing: true });
  assert.equal(hub.tasks.work().tasks[0]!.keepGoing, true);
  say(b.id, 'assistant', 'Step one done.');
  hub.taskWatch.check(later());
  // Both of its sessions that do the work are told; the review is not.
  assert.deepEqual(pi.of('prompt').map(m => m.sessionId).sort(), [a.id, b.id]);

  // After the most it is told, a note on the task, and it is left alone.
  for (const step of ['two', 'three', 'four']) {
    say(b.id, 'user', 'carry on');
    say(b.id, 'assistant', `Step ${step} done.`);
    hub.taskWatch.check(later());
  }
  assert.equal(pi.of('prompt').filter(m => m.sessionId === b.id).length, 2);
  assert.match(hub.tasks.work().tasks[0]!.notes.at(-1)!.text, /was told 2 times to carry on and has still not finished; it is not told again/);
  hub.close();
});

test('a session waiting for an approval is not typed into: its task shows it, and the overseer running it is told', async () => {
  const { hub, host, pi, acme, say, overseen } = setup();
  const task = hub.tasks.addTask({ companyId: acme.id, title: 'Deploy', keepGoing: true }, 'dashboard');
  const { overseer, s } = await overseen(task.id, 'Deploy');
  assert.equal(hub.tasks.work().tasks[0]!.overseer, overseer.id);
  say(s.id, 'assistant', 'Running the deploy script.');
  hub.workerMessage(pi.link, { type: 'output', sessionId: s.id, data: 'Bash command\r\n  ./deploy.sh\r\n Do you want to proceed?\r\n \x1b[36m❯ 1. Yes\x1b[0m\r\n   2. Yes, and don\'t ask again\r\n   3. No, and tell Claude what to do differently (esc)\r\n' });
  // Drawn just now: it may still be at work.
  hub.taskWatch.check(Date.now());
  assert.equal(hub.tasks.work().tasks[0]!.attention, undefined);
  hub.taskWatch.check(later());
  assert.equal(pi.prompts().length, 0);
  assert.equal(hub.tasks.work().tasks[0]!.attention, `Its session ${s.id} (claude on pi-kitchen) is waiting in its terminal for an approval.`);
  const told = () => host.prompts().filter(p => p.startsWith('[About task #1'));
  assert.equal(told().length, 1);
  assert.match(told()[0]!, /waiting in its terminal for an approval\. Only the owner can answer it there/);
  // Still waiting: not told again.
  hub.taskWatch.check(later());
  assert.equal(told().length, 1);
  // Answered (it draws again and works on): no longer shown.
  hub.workerMessage(pi.link, { type: 'output', sessionId: s.id, data: '\x1b[2J● Deploying…' });
  hub.taskWatch.check(Date.now());
  assert.equal(hub.tasks.work().tasks[0]!.attention, undefined);
  hub.close();
});

test('a prompt from a session tool is held while its session waits for a key, and goes once it is answered, in order; the owner\'s own goes as typed', async () => {
  const { hub, pi } = setup();
  const s = await hub.sessions.start('pi', { provider: 'claude', cwd: DB, startedBy: 't' }, {}, HERMES);
  hub.workerMessage(pi.link, { type: 'output', sessionId: s.id, data: MENU });
  const first = await hub.prompts.send(s.id, 'Also update the README', HERMES);
  assert.deepEqual([first.delivered, first.waitsFor], [false, 'an approval']);
  assert.equal((await hub.prompts.send(s.id, 'And push it', OVERSEER_TOOLS)).waitsFor, 'an approval');
  assert.deepEqual(hub.state().queued.map(q => [q.text, q.waitsFor, q.from]),
    [['Also update the README', 'an approval', 'Hermes on Telegram'], ['And push it', 'an approval', 'Claude overseer']]);
  hub.tick(later());
  await wait(20);
  assert.equal(pi.prompts().length, 0, 'nothing typed into the question');
  // The owner sees the question on the page, and what they send goes as they typed it.
  assert.equal((await hub.prompts.send(s.id, 'Carry on after this', OWNER)).delivered, true);
  assert.deepEqual(pi.prompts(), ['Carry on after this']);
  assert.equal(pi.of('prompt')[0]!.source, 'owner');
  // Answered, and at work again: one held prompt at each look, the oldest first.
  hub.workerMessage(pi.link, { type: 'output', sessionId: s.id, data: AT_WORK });
  // Sent while the first still waits its turn: after it, not before.
  assert.equal((await hub.prompts.send(s.id, 'Then tell me', HERMES)).waitsFor, 'an approval');
  hub.tick(Date.now());
  await until(() => hub.state().queued.length === 2); // a held prompt leaves the line once it was delivered
  assert.deepEqual(pi.prompts().slice(1), ['Also update the README']);
  hub.tick(Date.now());
  await until(() => hub.state().queued.length === 1);
  hub.tick(Date.now());
  await until(() => hub.state().queued.length === 0);
  assert.deepEqual(pi.prompts().slice(1), ['Also update the README', 'And push it', 'Then tell me']);
  assert.deepEqual(pi.of('prompt').slice(1).map(m => m.source), ['tool', 'tool', 'tool']);
  assert.equal(hub.state().queued.length, 0);
  // Not waiting: a tool's prompt goes at once.
  assert.equal((await hub.prompts.send(s.id, 'Thanks', HERMES)).delivered, true);
  hub.close();
});

test('a held prompt can be cancelled; a stopped session keeps its held prompts, which do not wake it; those of a removed one go', async () => {
  const { hub, pi } = setup();
  const s = await hub.sessions.start('pi', { provider: 'claude', cwd: DB, startedBy: 't' }, {}, OVERSEER_TOOLS);
  hub.workerMessage(pi.link, { type: 'output', sessionId: s.id, data: MENU });
  const held = await hub.prompts.send(s.id, 'Deploy it too', OVERSEER_TOOLS);
  hub.prompts.cancel(held.queued!.id);
  assert.equal(hub.state().queued.length, 0);
  // Held, then the owner stops the session: it stays held, and coming back does not resume it for that.
  await hub.prompts.send(s.id, 'Deploy it too', OVERSEER_TOOLS);
  const stopped = { ...hub.state().sessions.find(x => x.id === s.id)!, status: 'stopped' as const };
  hub.workerMessage(pi.link, { type: 'session', session: stopped });
  hub.tick(Date.now());
  await wait(20);
  assert.equal(pi.prompts().length, 0);
  assert.equal(hub.state().queued.length, 1);
  hub.workerClosed(pi.link);
  pi.hello(device({ id: 'pi', name: 'pi-kitchen', hostname: 'pi-kitchen' }), [stopped]);
  await wait(20);
  assert.deepEqual(pi.received.filter(m => m.type === 'resume' || m.type === 'prompt'), []);
  // Removed: its held prompt goes with it.
  await hub.sessions.remove({ ids: [s.id] });
  hub.tick(Date.now());
  assert.equal(hub.state().queued.length, 0);
  hub.close();
});

test('through the API, a prompt from a session tool is held while the session waits for a key; one from the signed-in page is not', async () => {
  const srv = await startServer();
  try {
    const w = await socketWorker(srv.port, device(), [session()]);
    await until(() => srv.hub.state().sessions.length === 1);
    w.send({ type: 'output', sessionId: sid(1), data: MENU });
    await until(() => srv.hub.chat.screen(sid(1)).includes('proceed'));
    const path = `/api/sessions/${sid(1)}/prompt`;
    const held = await srv.api('POST', path, { text: 'Push it' }, undefined, { 'x-sm-client': 'Hermes on Telegram' });
    assert.deepEqual([held.json.delivered, held.json.waitsFor, held.json.queued.from], [false, 'an approval', 'Hermes on Telegram']);
    const owner = { cookie: await signIn(srv.base), origin: srv.base };
    assert.deepEqual((await srv.api('POST', path, { text: 'Yes, push it' }, false, owner)).json, { delivered: true });
    const prompts = w.received.filter(m => m.type === 'prompt') as Extract<typeof w.received[0], { type: 'prompt' }>[];
    assert.deepEqual(prompts.map(m => [m.text, m.source]), [['Yes, push it', 'owner']]);
    w.close();
  } finally {
    await srv.close();
  }
});

test('what the manager says by itself waits while a session waits for a key; skills from the page are refused then', async () => {
  const { hub, host, acme, say, overseen } = setup();
  const task = hub.tasks.addTask({ companyId: acme.id, title: 'Deploy' }, 'dashboard');
  const { overseer, s } = await overseen(task.id, 'Deploy');
  // The overseer itself is asked whether it may run something.
  hub.workerMessage(host.link, { type: 'output', sessionId: overseer.id, data: MENU });
  const before = host.prompts().length;
  say(s.id, 'assistant', '## Task report\nStatus: review\nWhat was done: deployed.');
  await wait(20);
  assert.equal(host.prompts().length, before, 'not typed into its approval');
  const style = hub.skills.add({ name: 'style', body: 'Short functions.' });
  await assert.rejects(hub.skills.give(overseer.id, { add: [style.id] }, OWNER), /waiting in its terminal for an approval\. Answer that first/);
  await hub.skills.setOverseerSkills([style.id]);
  assert.equal(host.prompts().length, before);
  // Answered, and at work again: both are said, together.
  hub.workerMessage(host.link, { type: 'output', sessionId: overseer.id, data: AT_WORK });
  hub.tick(Date.now());
  await until(() => host.prompts().length === before + 1);
  assert.match(host.prompts().at(-1)!, new RegExp(`^\\[About task #1 "Deploy"\\]\\nIts session ${s.id}[\\s\\S]*wrote a report[\\s\\S]*\\n\\nThe owner gives you a skill for the rest of this session[\\s\\S]*### Skill: style`));
  hub.close();
});
