// Moving a session's work to another device (or folder or CLI): a new session there continues from
// the conversation, and the original is stopped only once the new one has started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceInfo, ManagerMessage, RepoInfo, SessionInfo, WorkerReply } from '../src/shared/protocol/index.ts';
import type { Hub, WorkerLink } from '../src/manager/hub/index.ts';
import { Store } from '../src/manager/store/index.ts';
import { device, makeHub, session as base, sid, until, wait, worker } from './manager-helpers.ts';

const BY = { by: 'dashboard' };
const workstation = device();
const laptop = device({ id: 'dev-2', name: 'laptop', hostname: 'laptop', platform: 'win32', clis: [{ provider: 'claude', path: 'C:/claude.exe' }], roots: ['C:/projects'] });
const session = (over: Partial<SessionInfo> = {}) => base({ title: 'Fix the login bug', ...over });
const conversation = [{ role: 'user' as const, text: 'fix login' }, { role: 'assistant' as const, text: 'Found it in auth.ts' }];
const S1 = sid(1);
const S2 = sid(2);

/** A worker whose `answer` gives the session a request replies with, or an error message to refuse it. */
function refusing(hub: Hub, answer: (m: ManagerMessage) => SessionInfo | string | undefined) {
  const received: ManagerMessage[] = [];
  const link: WorkerLink = {
    send: m => {
      received.push(m);
      if (!('requestId' in m)) return;
      const a = answer(m);
      queueMicrotask(() => hub.workerMessage(link, (typeof a === 'string'
        ? { type: 'reply', requestId: m.requestId, ok: false, error: a }
        : { type: 'reply', requestId: m.requestId, ok: true, ...(a ? { session: a } : {}) }) as WorkerReply));
    },
    close: () => {},
  };
  return { link, received };
}
/** The laptop as a target that starts whatever it is asked to. */
const target = (hub: Hub) => worker(hub, m => (m.type === 'start' ? session({ id: S2, deviceId: 'dev-2', cwd: m.cwd }) : undefined));
const find = (hub: Hub, id: string) => hub.state().sessions.find(s => s.id === id)!;

test('moving a session continues it on the other device from its conversation, then stops the original', async () => {
  const store = new Store(':memory:');
  const hub = makeHub({}, store);
  const from = worker(hub, m => (m.type === 'stop' ? session({ status: 'stopped' }) : undefined));
  const to = target(hub);
  from.hello(workstation, [session()]);
  to.hello(laptop);
  hub.workerMessage(from.link, { type: 'messages', sessionId: S1, messages: conversation });

  const result = await hub.move.move(S1, { deviceId: 'dev-2', stopOriginal: true, note: 'Tests first.' }, { by: 'Claude overseer' });
  const start = to.of('start')[0]!;
  assert.equal(start.cwd, 'C:/projects/app');
  assert.equal(start.provider, 'claude');
  assert.equal(start.startedBy, 'Claude overseer');
  assert.match(start.prompt!, /^Continue from workstation: Fix the login bug/);
  assert.match(start.prompt!, /Found it in auth\.ts/);
  assert.match(start.prompt!, /Tests first\./);
  assert.equal(result.session.id, S2);
  assert.equal(result.originalStopped, true);
  assert.deepEqual(from.received.map(m => m.type), ['stop']);
  assert.equal(find(hub, S1).status, 'stopped');
  assert.deepEqual({ ...find(hub, S1).movedTo, at: '' }, { deviceId: 'dev-2', sessionId: S2, at: '' });
  // The mark survives a manager restart and what the worker reports later.
  hub.ctx.save();
  const restarted = makeHub({}, store);
  assert.equal(restarted.state().sessions.find(s => s.id === S1)!.movedTo?.sessionId, S2);
  restarted.close();
  hub.workerMessage(from.link, { type: 'session', session: session({ status: 'stopped' }) });
  assert.equal(find(hub, S1).movedTo?.sessionId, S2);
  hub.close();
});

test('a move can keep the original running, and choose the folder and CLI', async () => {
  const hub = makeHub();
  const from = worker(hub);
  const to = target(hub);
  from.hello(workstation, [session()]);
  to.hello({ ...laptop, clis: [...laptop.clis, { provider: 'codex', path: 'C:/codex.cmd' }] });
  hub.workerMessage(from.link, { type: 'messages', sessionId: S1, messages: conversation });

  const result = await hub.move.move(S1, { deviceId: 'dev-2', cwd: 'C:/projects/other', provider: 'codex', stopOriginal: false }, BY);
  const start = to.of('start')[0]!;
  assert.deepEqual([start.cwd, start.provider], ['C:/projects/other', 'codex']);
  assert.equal(result.originalStopped, false);
  assert.deepEqual(from.received, []);
  assert.equal(find(hub, S1).movedTo, undefined);
  hub.close();
});

test('a move that cannot start is refused and leaves the original alone', async () => {
  const hub = makeHub();
  const from = worker(hub);
  const to = refusing(hub, m => (m.type === 'start' ? `Folder does not exist: ${m.cwd}` : undefined));
  const empty = sid(3);
  const odd = sid(4);
  from.hello(workstation, [session(), session({ id: empty })]);
  hub.workerMessage(to.link, { type: 'hello', device: laptop, sessions: [] });
  hub.workerMessage(from.link, { type: 'messages', sessionId: S1, messages: conversation });
  const move = (id: string, over = {}) => hub.move.move(id, { deviceId: 'dev-2', stopOriginal: true, ...over }, BY);

  await assert.rejects(move(S1), /Folder does not exist: C:\/projects\/app/);
  await assert.rejects(move(S1, { deviceId: 'nope' }), /Unknown device/);
  await assert.rejects(move(S1, { provider: 'grok' }), /grok is not installed on laptop/);
  await assert.rejects(move(empty), /no conversation to hand over/);
  // Outside the approved folders there is nothing to match, so it asks instead of guessing.
  hub.workerMessage(from.link, { type: 'session', session: session({ id: odd, cwd: '/tmp/elsewhere' }) });
  hub.workerMessage(from.link, { type: 'messages', sessionId: odd, messages: conversation });
  await assert.rejects(move(odd), /Choose a folder on laptop/);
  hub.workerClosed(to.link);
  await assert.rejects(move(S1), /laptop is offline/);

  assert.deepEqual(from.received, []);
  assert.equal(find(hub, S1).status, 'running');
  assert.equal(find(hub, S1).movedTo, undefined);
  hub.close();
});

test('work moved while its device was away is stopped there when the device returns, and not resumed', async () => {
  const hub = makeHub();
  const first = worker(hub);
  const to = target(hub);
  first.hello(workstation, [session()]);
  hub.workerMessage(first.link, { type: 'messages', sessionId: S1, messages: conversation });
  to.hello(laptop);
  hub.workerClosed(first.link);

  const result = await hub.move.move(S1, { deviceId: 'dev-2', stopOriginal: true }, BY);
  assert.equal(result.originalStopped, false);
  assert.equal(find(hub, S1).movedTo?.stopPending, true);

  // The network came back with the session still open there.
  const back = worker(hub, m => (m.type === 'stop' ? session({ status: 'stopped' }) : undefined));
  back.hello(workstation, [session()]);
  await until(() => find(hub, S1).status === 'stopped' && !find(hub, S1).movedTo?.stopPending);
  assert.deepEqual(back.received.map(m => m.type), ['stop']);
  assert.equal(find(hub, S1).movedTo?.sessionId, S2);

  // After a reboot it is interrupted; it stays down instead of resuming by itself.
  const rebooted = worker(hub);
  rebooted.hello(workstation, [session({ status: 'interrupted' })]);
  await wait(30);
  assert.equal(rebooted.received.length, 0);

  // Prompting it puts it back in use here.
  await hub.prompts.send(S1, 'carry on here after all');
  assert.deepEqual(rebooted.received.map(m => m.type), ['resume', 'prompt']);
  assert.equal(find(hub, S1).movedTo, undefined);
  hub.close();
});

test('a found session can be moved, but it is not the app\'s to stop', async () => {
  const hub = makeHub();
  const from = worker(hub);
  const to = target(hub);
  from.hello(workstation, [session({ id: 'ext-1', external: { match: 'exact' } })]);
  to.hello(laptop);
  hub.workerMessage(from.link, { type: 'messages', sessionId: 'ext-1', messages: conversation });

  const result = await hub.move.move('ext-1', { deviceId: 'dev-2', stopOriginal: true }, BY);
  assert.equal(result.session.id, S2);
  assert.equal(result.originalStopped, false);
  assert.deepEqual(from.received, []);
  assert.equal(find(hub, 'ext-1').movedTo, undefined);
  hub.close();
});

test('a moved session stays on its tasks, and takes its other repositories along where the device has them', async () => {
  const hub = makeHub();
  const repo = (path: string, remote?: string): RepoInfo => ({ path, name: path.split(/[\\/]/).pop()!, changed: 0, ...(remote ? { remote } : {}) });
  /** A worker that lists `repos` and starts whatever it is asked to. */
  const lists = (info: DeviceInfo, repos: RepoInfo[]) => {
    const w = worker(hub, m => m.type === 'repos' ? { repos }
      : m.type === 'start' ? session({ id: S2, deviceId: info.id, cwd: m.cwd, ...(m.dirs ? { dirs: m.dirs } : {}) }) : undefined);
    w.hello(info);
    return w;
  };
  // The workstation keeps them flat; the laptop in a folder per company, and it has no copy of the database.
  const here = lists({ ...workstation, repos: true, addDirs: true }, [
    repo('/home/alex/projects/api', 'https://github.com/acme/api.git'), repo('/home/alex/projects/web', 'git@github.com:acme/web.git'),
    repo('/home/alex/projects/db', 'https://github.com/acme/db.git'),
  ]);
  const there = lists({ ...laptop, repos: true, addDirs: true }, [
    repo('C:/projects/acme/api', 'https://github.com/Acme/api'), repo('C:/projects/acme/web-app', 'https://github.com/acme/web.git'),
  ]);
  const original = session({ cwd: '/home/alex/projects/api', dirs: ['/home/alex/projects/web', '/home/alex/projects/db'] });
  hub.workerMessage(here.link, { type: 'session', session: original });
  hub.workerMessage(here.link, { type: 'messages', sessionId: S1, messages: conversation });
  const acme = hub.tasks.addCompany({ name: 'Acme Co' });
  const task = hub.tasks.addTask({ companyId: acme.id, title: 'Rename the field' }, 't');
  hub.tasks.updateTask(task.id, { linkSession: S1 }, 't');

  await hub.move.move(S1, { deviceId: 'dev-2', stopOriginal: false }, BY);
  const start = there.of('start')[0]!;
  // Found by origin, whatever folder each is kept in there.
  assert.deepEqual([start.cwd, start.dirs], ['C:/projects/acme/api', ['C:/projects/acme/web-app']]);
  assert.match(start.prompt!, /It also worked in other repositories, which you have here too:\n- C:\/projects\/acme\/web-app/);
  assert.match(start.prompt!, /It also worked in db, which this machine does not have\. Say so if the work needs them\./);
  // The task has the new session as well as the one it came from.
  assert.deepEqual(hub.tasks.work().tasks[0]!.sessionIds, [S1, S2]);
  hub.close();
});

test('the screen is the terminal\'s last lines as plain text', () => {
  const hub = makeHub();
  const w = worker(hub);
  w.hello(workstation, [session()]);
  hub.workerMessage(w.link, { type: 'output', sessionId: S1, data: '\x1b]0;claude\x07\x1b[2J\x1b[1;1H\x1b[1mDo you trust this folder?\x1b[0m\r\n\x1b[32m>\x1b[1C1.\x1b[1CYes\x1b[0m\r\n  2. No\r\n' });
  assert.equal(hub.chat.screen(S1), 'Do you trust this folder?\n> 1. Yes\n  2. No');
  assert.throws(() => hub.chat.screen('nope'), /Unknown session/);
  hub.close();
});
