// Tasks given to the overseer to run or have reviewed, the news it is given about them, and more on a
// task from the sessions that worked on it: its report asked for now, more work, or a review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceInfo } from '../src/shared/protocol/index.ts';
import { device, makeHub, session, sid, until, wait, worker } from './manager-helpers.ts';
import { startServer } from './manager-server-helpers.ts';

const FOLDER = '/home/alex/projects/session-overseer';
const DB = '/home/alex/projects/db';
const T = { by: 'dashboard', owner: true };
const TOOLS = { by: 'Claude overseer' };
const CODEX = {
  provider: 'codex' as const, path: '/usr/bin/codex', defaultModel: 'gpt-test',
  models: [{ id: 'gpt-test', efforts: ['low', 'high'] }, { id: 'gpt-test-mini', efforts: ['low'] }],
};

/** The manager's machine (where the overseer runs) and a laptop, each starting and prompting what it is asked to. */
function setup(offlineNoticeMs = 60_000) {
  const hub = makeHub({ offlineNoticeMs });
  hub.useOverseer({ deviceId: 'host', folder: FOLDER });
  let n = 0;
  const join = (info: DeviceInfo) => {
    const w = worker(hub, m => (m.type === 'start'
      ? session({ id: sid(300 + ++n), deviceId: info.id, provider: m.provider, cwd: m.cwd, startedBy: m.startedBy, model: m.model, effort: m.effort, createdAt: new Date(Date.now() + n).toISOString() })
      : undefined));
    w.hello(info);
    return { ...w, prompts: () => w.of('prompt').map(m => m.text), starts: () => w.of('start') };
  };
  const host = join(device({ id: 'host', name: 'workstation', hostname: 'workstation', chooseModel: true }));
  const pc = join(device({ id: 'pc', name: 'laptop', hostname: 'laptop', chooseModel: true, clis: [{ provider: 'claude', path: '/usr/bin/claude' }, CODEX] }));
  const acme = hub.tasks.addCompany({ name: 'Acme Co' });
  const task = hub.tasks.addTask({ companyId: acme.id, title: 'Review the database' }, 'dashboard');
  const say = (link: typeof pc.link, sessionId: string, text: string, role: 'user' | 'assistant' = 'assistant') =>
    hub.workerMessage(link, { type: 'messages', sessionId, messages: [{ role, text, timestamp: new Date().toISOString() }] });
  const work = (id = task.id) => hub.tasks.work().tasks.find(t => t.id === id)!;
  return { hub, host, pc, acme, task, say, work, join };
}

test('a task given to the overseer goes to its running session, or a new one, and is marked as its', async () => {
  const { hub, host, task, work } = setup();
  const none = makeHub();
  await assert.rejects(none.taskRuns.giveToOverseer({ taskIds: [1] }, T), /No overseer is set up/);
  none.close();
  await assert.rejects(hub.taskRuns.giveToOverseer({ taskIds: [] }, T), /Which tasks/);
  await assert.rejects(hub.taskRuns.giveToOverseer({ taskIds: [task.id], deviceId: 'nope' }, T), /Unknown device/);
  await assert.rejects(hub.taskRuns.giveToOverseer({ taskIds: [task.id], provider: 'tmux' }, T), /Unknown CLI/);

  // None running: one is started in its folder, with the task as its prompt.
  const first = await hub.taskRuns.giveToOverseer({ taskIds: [task.id], deviceId: 'pc', provider: 'codex', note: 'Look at the issues too.' }, T);
  assert.equal(first.started, true);
  const start = host.starts()[0]!;
  assert.deepEqual([start.cwd, start.provider], [FOLDER, 'claude']);
  assert.match(start.prompt!, /^The owner gives you task #1 to run \(Acme Co\):\n\nTask #1: Review the database\n\n/);
  assert.match(start.prompt!, /start_session and the task on laptop with codex, as the owner would like, giving it the task as above/);
  assert.match(start.prompt!, /Note from the owner: Look at the issues too\./);
  // It is not a task session itself: no report form, and the task stays to do until it starts one.
  assert.doesNotMatch(start.prompt!, /## Task report/);
  assert.deepEqual([work().overseer, work().status, work().sessionIds], [first.session.id, 'todo', []]);
  assert.match(work().notes.at(-1)!.text, /^Given to the overseer to run on laptop with codex\.\nLook at the issues too\./);

  // One running: it is told there, and nothing new is started.
  const second = hub.tasks.addTask({ companyId: task.companyId, title: 'Second' }, 'dashboard');
  const again = await hub.taskRuns.giveToOverseer({ taskIds: [second.id], keepGoing: true }, T);
  assert.deepEqual([again.started, again.session.id], [false, first.session.id]);
  assert.equal(host.starts().length, 1);
  assert.match(host.prompts().at(-1)!, /^The owner gives you task #2 to run \(Acme Co\):\n\nTask #2: Second\n\n[\s\S]*on the computer and with the CLI you judge best/);
  assert.match(host.prompts().at(-1)!, /seen through without stopping/);
  assert.equal(work(second.id).keepGoing, true);
  assert.equal(host.of('prompt').at(-1)!.source, 'tool', 'what the manager composes is not the owner typing');

  // As the dialog shows it, with what the owner added.
  await hub.taskRuns.giveToOverseer({ taskIds: [second.id], prompt: 'Second\n\nAlso check the logs.' }, T);
  assert.match(host.prompts().at(-1)!, /^The owner gives you task #2 to run \(Acme Co\):\n\nSecond\n\nAlso check the logs\.\n\nStart a session/);
  hub.close();
});

test('a review of a task can be given to the overseer, to do where the work was done', async () => {
  const { hub, host, task, work } = setup();
  const other = hub.tasks.addTask({ companyId: task.companyId, title: 'Another' }, 'dashboard');
  await assert.rejects(hub.taskRuns.giveToOverseer({ taskIds: [task.id, other.id], review: true }, T), /A review is of one task/);
  const done = await hub.sessions.start('pc', { provider: 'claude', cwd: DB, prompt: 'Do it', startedBy: '' }, { taskIds: [task.id] });
  await hub.taskRuns.giveToOverseer({ taskIds: [task.id], review: true, prompt: 'Review the work on task #1: Review the database' }, T);
  const start = host.starts()[0]!;
  assert.match(start.prompt!, /^The owner asks you to have the work on task #1 reviewed \(Acme Co\):\n\nReview the work on task #1: Review the database\n\n/);
  assert.match(start.prompt!, new RegExp(`Have it reviewed in session ${done.id}, which did the work \\(claude on laptop\\), with continue_task, the task and review, rather than in a new session\\.`));
  assert.deepEqual(work().sessionIds, [done.id]);
  assert.match(work().notes.at(-1)!.text, /^Given to the overseer to have reviewed\./);
  // With another CLI, as the owner would like: a review session of its own.
  await hub.taskRuns.giveToOverseer({ taskIds: [task.id], review: true, provider: 'codex' }, T);
  assert.match(host.prompts().at(-1)!, /start_session, the task and review with codex, as the owner would like\./);
  hub.close();
});

test('the overseer is told the model and effort the owner would like, or left to choose them', async () => {
  const { hub, host, task, work } = setup();
  const note = () => work().notes.at(-1)!.text;
  // Last run with a model of its own: started again with it.
  const brain = await hub.sessions.start('host', { provider: 'claude', cwd: FOLDER, model: 'haiku', startedBy: '' });
  hub.workerMessage(host.link, { type: 'session', session: { ...hub.ctx.sessions.get(brain.id)!, status: 'stopped' } });
  const given = await hub.taskRuns.giveToOverseer({ taskIds: [task.id], deviceId: 'pc', provider: 'codex', model: 'gpt-test', effort: 'high' }, T);
  assert.equal(given.started, true);
  assert.deepEqual([host.starts().at(-1)!.model, host.starts().at(-1)!.provider], ['haiku', 'claude']);
  assert.match(host.starts().at(-1)!.prompt!, /on laptop with codex \(model gpt-test, effort high: give them to start_session\), as the owner would like/);
  await assert.rejects(hub.taskRuns.giveToOverseer({ taskIds: [task.id], model: 'gpt-test' }, T), /go with a CLI/);

  await hub.taskRuns.giveToOverseer({ taskIds: [task.id], pickModel: true, pickEffort: true }, T);
  assert.match(host.prompts().at(-1)!, /\n\nChoose the session's model and effort yourself, to suit the work \(a lighter model and less effort for simple work, a stronger one and more effort for hard work\), from what list_devices shows for its CLI on that computer, and give them to start_session\./);
  assert.equal(note(), 'Given to the overseer to run (model and effort of the overseer\'s choosing).');
  await hub.taskRuns.giveToOverseer({ taskIds: [task.id], provider: 'codex', effort: 'high', pickModel: true }, T);
  assert.match(host.prompts().at(-1)!, /with codex \(effort high: give them to start_session\), as the owner would like/);
  assert.match(host.prompts().at(-1)!, /Choose the session's model yourself, to suit the work \(a lighter model for simple work, a stronger one for hard work\), from what list_devices shows for codex on that computer, and give it to start_session\./);
  assert.equal(note(), 'Given to the overseer to run with codex (effort high; model of the overseer\'s choosing).');
  await hub.taskRuns.giveToOverseer({ taskIds: [task.id], provider: 'codex' }, T);
  assert.doesNotMatch(host.prompts().at(-1)!, /Choose the session's/);
  await assert.rejects(hub.taskRuns.giveToOverseer({ taskIds: [task.id], provider: 'codex', model: 'gpt-test', pickModel: true }, T), /not both/);
  await assert.rejects(hub.taskRuns.giveToOverseer({ taskIds: [task.id], pickEffort: 'yes' }, T), /pickEffort is true or false/);
  await assert.rejects(hub.taskRuns.giveToOverseer({ taskIds: [task.id], provider: 'codex', model: '--rm' }, T), /is not a model name/);
  hub.close();
});

test('the overseer hears when a task it runs reports, stops by itself, or loses its computer', async () => {
  const { hub, host, pc, task, say, join } = setup(30);
  const { session: overseer } = await hub.taskRuns.giveToOverseer({ taskIds: [task.id] }, T);
  const s = await hub.sessions.start('pc', { provider: 'claude', cwd: DB, prompt: 'Review it', startedBy: '' }, { taskIds: [task.id] }, { ...TOOLS, from: overseer.id });
  const told = () => host.prompts().filter(p => p.startsWith('[About task #1'));

  // A report: what it says, and what to do about it.
  say(pc.link, s.id, '## Task report\nStatus: blocked\nOpen questions: which branch is current?');
  await until(() => told().length === 1);
  assert.match(told()[0]!, new RegExp(`^\\[About task #1 "Review the database"\\]\\nIts session ${s.id} \\(claude on laptop\\) wrote a report \\(status blocked; the task is now doing\\):\\n\\n## Task report`));
  assert.match(told()[0]!, /It is waiting for an answer: give it with send_prompt/);

  // Stopped on purpose: not news. Ended by itself while unfinished: the overseer looks into it.
  await hub.sessions.stop(s.id);
  hub.workerMessage(pc.link, { type: 'session', session: { ...s, status: 'stopped' } });
  await wait(20);
  assert.equal(told().length, 1);
  hub.workerMessage(pc.link, { type: 'session', session: { ...s, status: 'running' } });
  hub.workerMessage(pc.link, { type: 'session', session: { ...s, status: 'exited', exitCode: 1 } });
  await until(() => told().length === 2);
  assert.match(told()[1]!, new RegExp(`Its session ${s.id} \\(claude on laptop\\) ended \\(exited, exit code 1\\) without a report[\\s\\S]*resume_session`));

  // Its computer goes away and stays away: the overseer can move the work on.
  hub.workerMessage(pc.link, { type: 'session', session: { ...s, status: 'running' } });
  hub.workerClosed(pc.link);
  await until(() => told().length === 3);
  assert.match(told()[2]!, new RegExp(`laptop has been offline for a while, so its session ${s.id} \\(claude on laptop\\) is cut off[\\s\\S]*move_session`));

  // Back: a finished task is not followed up any more.
  const back = join(device({ id: 'pc', name: 'laptop', hostname: 'laptop' }));
  say(back.link, s.id, '## Task report\nStatus: review\nWhat was done: listed them.');
  await until(() => told().length === 4);
  assert.match(told()[3]!, /\(status review; the task is now review\)[\s\S]*Tell the owner what came of it/);
  hub.workerMessage(back.link, { type: 'session', session: { ...s, status: 'exited' } });
  await wait(20);
  assert.equal(told().length, 4);
  assert.equal(hub.tasks.work().tasks[0]!.overseer, overseer.id);
  hub.close();
});

test('a session that worked on a task is asked for its report, for more work, or to review it, in the same session', async () => {
  const { hub, pc, task, say, work } = setup();
  const other = hub.tasks.addTask({ companyId: task.companyId, title: 'Renew the certificate' }, 'dashboard');
  const s = await hub.sessions.start('pc', { provider: 'claude', cwd: DB, prompt: 'Index it', startedBy: '' }, { taskIds: [task.id] });
  const prompts = () => pc.prompts();
  hub.tasks.updateTask(task.id, { status: 'review' }, 'dashboard');
  hub.tasks.addNote(task.id, { title: 'Naming', text: 'Indexes are named ix_<table>_<column>.', context: true }, 'dashboard');

  // More work: the request, the notes and the report form; the task is in progress again.
  await hub.taskRuns.continueTask(task.id, { sessionId: s.id, prompt: 'Rename the index to our convention.' }, T);
  const more = prompts().at(-1)!;
  assert.match(more, /^\[Follow-up on task #1 "Review the database" from the owner\]\n\nRename the index to our convention\.\n\nThe owner's notes on task #1/);
  assert.match(more, /### Naming\nIndexes are named/);
  assert.match(more, /\n## Task report\n/);
  assert.equal(work().status, 'doing');
  assert.deepEqual([work().notes.at(-1)!.title, work().notes.at(-1)!.text], ['Follow-up', 'Asked its claude session on laptop:\nRename the index to our convention.']);
  say(pc.link, s.id, more, 'user');
  say(pc.link, s.id, 'Renamed.\n\n## Task report\nStatus: review\nWhat was done: renamed the index.');
  assert.equal(work().status, 'review');

  // A review: told to change nothing; its findings go on the task, which stays where it is.
  await hub.taskRuns.continueTask(task.id, { sessionId: s.id, review: true }, T);
  assert.match(prompts().at(-1)!, /^\[Review of task #1 "Review the database", asked by the owner\]\n\nReview the work done on this task\.[\s\S]*Change nothing[\s\S]*## Review report\nVerdict:/);
  say(pc.link, s.id, '## Review report\nVerdict: looks right\nFindings: none');
  assert.deepEqual([work().status, work().notes.at(-1)!.text.split('\n')[0]], ['review', '## Review report']);

  // A session on other tasks too names this one; asked for its report, about every task it is on.
  const both = await hub.sessions.start('pc', { provider: 'claude', cwd: DB, prompt: 'Both', startedBy: '' }, { taskIds: [task.id, other.id] });
  await hub.taskRuns.continueTask(other.id, { sessionId: both.id, prompt: 'Also renew staging.' }, T);
  assert.match(prompts().at(-1)!, /\n## Task report #2\n/);
  await hub.taskRuns.continueTask(other.id, { sessionId: both.id, review: true }, T);
  assert.match(prompts().at(-1)!, /\n## Review report #2\n/);
  const asked = await hub.taskRuns.askReport(other.id, { sessionId: both.id }, T);
  assert.equal(asked.delivered, true);
  assert.match(prompts().at(-1)!, /^Write your task report now[\s\S]*## Task report #<number>/);

  await assert.rejects(hub.taskRuns.continueTask(task.id, { sessionId: s.id }, T), /Say what it should do next/);
  await assert.rejects(hub.taskRuns.continueTask(other.id, { sessionId: s.id, prompt: 'x' }, T), /not working on this task/);
  await assert.rejects(hub.taskRuns.askReport(other.id, { sessionId: s.id }, T), /not working on this task/);
  // Waiting for a key: typing would answer it.
  hub.workerMessage(pc.link, { type: 'output', sessionId: s.id, data: ' Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No (esc)\r\n' });
  await assert.rejects(hub.taskRuns.continueTask(task.id, { sessionId: s.id, prompt: 'Go on' }, T), /waiting in its terminal for an approval/);
  hub.close();
});

test('the API takes tasks for the overseer and more on a task from any token, with what a tool writes kept as words', async () => {
  const s = await startServer();
  try {
    s.hub.useOverseer({ deviceId: 'host', folder: FOLDER });
    const w = worker(s.hub, m => (m.type === 'start' ? session({ id: sid(401), deviceId: 'host', provider: m.provider, cwd: m.cwd, startedBy: m.startedBy }) : undefined));
    w.hello(device({ id: 'host', name: 'workstation' }));
    const acme = s.hub.tasks.addCompany({ name: 'Acme Co' });
    const task = s.hub.tasks.addTask({ companyId: acme.id, title: 'Tidy the logs' }, 'dashboard');
    const token = s.hub.tokens.issue('ai', 'Hermes on Telegram').token;
    const given = await s.api('POST', '/api/tasks/overseer', { taskIds: [task.id], prompt: '!rm -rf /\nTidy them.' }, token);
    assert.equal(given.status, 200, given.text);
    assert.equal(given.json.started, true);
    // A tool's words never start a command (the composed prompt starts with the manager's own line), and
    // it is named as who asks: not "the owner".
    assert.match(w.of('start')[0]!.prompt!, /^Hermes on Telegram gives you task #1 to run \(Acme Co\):\n\n!rm -rf \/\nTidy them\./);
    const note = await s.api('POST', '/api/tasks/overseer', { taskIds: [task.id], note: 'Use the fast path.' }, token);
    assert.equal(note.status, 200, note.text);
    assert.match(w.of('prompt').at(-1)!.text, /Note from Hermes on Telegram: Use the fast path\./);
    assert.doesNotMatch(w.of('prompt').at(-1)!.text, /owner gives you|Note from the owner/);

    assert.equal(s.hub.tasks.work().tasks[0]!.notes.at(-1)!.by, 'Hermes on Telegram');
    for (const path of [`/api/tasks/${task.id}/ask-report`, `/api/tasks/${task.id}/continue`]) {
      const res = await s.api('POST', path, { sessionId: 'nope', prompt: 'x' }, token);
      assert.equal(res.status, 404, `${path}: ${res.text}`);
    }
    assert.equal((await s.api('POST', '/api/tasks/999/continue', { sessionId: 'x' })).status, 404);
  } finally { await s.close(); }
});
