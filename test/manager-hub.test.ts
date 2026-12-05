// The hub with fake workers and pages: hello, ownership, queued prompts, resume, removal, output
// only to viewers, and asking only for what is missing after a reconnect.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkerLink } from '../src/manager/hub/index.ts';
import { Store } from '../src/manager/store/index.ts';
import { browser, device, makeHub, session, sid, until, worker } from './manager-helpers.ts';

test('hello registers the device and its sessions; nothing is accepted before hello', () => {
  const hub = makeHub();
  const w = worker(hub);
  hub.workerMessage(w.link, { type: 'session', session: session() });
  assert.equal(hub.state().sessions.length, 0);
  w.hello(device(), [session()]);
  const state = hub.state();
  assert.equal(state.devices[0]!.connected, true);
  assert.equal(state.sessions[0]!.id, sid(1));
  hub.workerClosed(w.link);
  assert.equal(hub.state().devices[0]!.connected, false);
  hub.close();
});

test('a worker cannot report output, messages or sessions for another device', () => {
  const store = new Store(':memory:');
  const hub = makeHub({}, store);
  const a = worker(hub);
  const b = worker(hub);
  a.hello(device(), [session()]);
  b.hello(device({ id: 'dev-2', name: 'laptop' }), []);
  hub.workerMessage(b.link, { type: 'messages', sessionId: sid(1), messages: [{ role: 'user', text: 'spoofed' }] });
  hub.workerMessage(b.link, { type: 'session', session: session({ title: 'hijacked' }) });
  hub.workerMessage(b.link, { type: 'session', session: session({ deviceId: 'dev-2', title: 'hijacked' }) });
  hub.workerMessage(b.link, { type: 'output', sessionId: sid(1), data: 'spoofed' });
  assert.deepEqual(store.chat.messages(sid(1)), []);
  assert.equal(hub.state().sessions[0]!.title, undefined);
  assert.equal(hub.state().sessions[0]!.deviceId, 'dev-1');
  assert.equal(hub.chat.screen(sid(1)), '');
  hub.close();
});

test('prompts for an offline device are queued, then delivered after it reconnects and resumes', async () => {
  const hub = makeHub();
  const first = worker(hub);
  first.hello(device(), [session()]);
  hub.workerClosed(first.link);
  const result = await hub.prompts.send(sid(1), 'keep going');
  assert.equal(result.delivered, false);
  assert.equal(hub.state().queued.length, 1);
  const second = worker(hub, m => (m.type === 'resume' ? session() : undefined));
  second.hello(device(), [session({ status: 'interrupted' })]);
  await until(() => hub.state().queued.length === 0);
  assert.deepEqual(second.received.filter(m => m.type !== 'sessionTools').map(m => m.type), ['resume', 'prompt']);
  assert.equal(second.of('prompt')[0]!.text, 'keep going');
  assert.equal(second.of('prompt')[0]!.source, 'owner');
  assert.equal(hub.state().sessions[0]!.status, 'running');
  hub.close();
});

test('interrupted sessions resume automatically; stopped ones, found ones and foreign ids do not', async () => {
  const hub = makeHub();
  const w = worker(hub);
  w.hello(device(), [
    session({ id: sid(11), status: 'interrupted' }),
    session({ id: sid(12), status: 'stopped' }),
    session({ id: sid(13), status: 'exited' }),
    session({ id: 'not-a-uuid', status: 'interrupted' }),
    session({ id: sid(14), status: 'interrupted', external: { match: 'exact' } }),
  ]);
  await until(() => w.of('resume').length > 0);
  assert.deepEqual(w.of('resume').map(m => m.sessionId), [sid(11)]);
  hub.close();
});

test('sessions the worker no longer reports are marked interrupted, and it gets enough to adopt them', async () => {
  const hub = makeHub();
  const w = worker(hub);
  w.hello(device(), [session()]);
  hub.workerClosed(w.link);
  const again = worker(hub, m => (m.type === 'resume' ? session() : undefined));
  again.hello(device(), []);
  assert.equal(hub.ctx.sessions.get(sid(1))!.status, 'interrupted');
  const resume = again.of('resume')[0]!;
  assert.equal(resume.session!.id, sid(1));
  hub.close();
});

test('starting a session asks the worker and returns its answer', async () => {
  const hub = makeHub();
  await assert.rejects(hub.sessions.start('dev-1', { provider: 'claude', cwd: '/x', startedBy: 't' }), /offline/);
  const w = worker(hub, m => (m.type === 'start' ? session({ id: sid(20), cwd: m.cwd }) : undefined));
  w.hello();
  await assert.rejects(hub.sessions.start('dev-1', { provider: 'bash' as never, cwd: '/x', startedBy: 't' }), /Unknown CLI/);
  const s = await hub.sessions.start('dev-1', { provider: 'claude', cwd: '/home/alex/projects/app', prompt: 'hi', startedBy: 'ignored' }, {}, { by: 'helper-app' });
  assert.equal(s.id, sid(20));
  assert.equal(hub.state().sessions[0]!.id, sid(20));
  assert.equal(w.of('start')[0]!.startedBy, 'helper-app');
  hub.close();
});

test('worker errors and timeouts surface to the caller', async () => {
  const hub = makeHub({ requestTimeoutMs: 50 });
  const silent: WorkerLink = { send: () => {}, close: () => {} };
  hub.workerMessage(silent, { type: 'hello', device: device(), sessions: [session()] });
  await assert.rejects(hub.sessions.stop(sid(1)), /did not respond/);
  const failing: WorkerLink = {
    send: m => { if ('requestId' in m) queueMicrotask(() => hub.workerMessage(failing, { type: 'reply', requestId: m.requestId, ok: false, error: 'Folder is not in an approved area' })); },
    close: () => {},
  };
  hub.workerMessage(failing, { type: 'hello', device: device(), sessions: [session()] });
  await assert.rejects(hub.sessions.start('dev-1', { provider: 'claude', cwd: '/etc', startedBy: 't' }), /approved area/);
  hub.close();
});

test('removing a session while its device is offline is replayed when it reconnects', async () => {
  const hub = makeHub();
  const w = worker(hub);
  w.hello(device(), [session({ status: 'stopped' })]);
  hub.workerClosed(w.link);
  await hub.sessions.forget(sid(1));
  assert.equal(hub.state().sessions.length, 0);
  const again = worker(hub);
  again.hello(device(), [session({ status: 'stopped' })]);
  assert.equal(hub.state().sessions.length, 0, 'not re-added from the stale worker report');
  assert.equal(again.received[0]!.type, 'forget');
  hub.close();
});

test('pages only get output for the session they show, and keystrokes go straight to the worker', () => {
  const hub = makeHub();
  const w = worker(hub);
  w.hello(device(), [session(), session({ id: sid(2) })]);
  const page = browser();
  hub.addBrowser(page.link);
  hub.browserMessage(page.link, { type: 'subscribe', sessionId: sid(2) });
  hub.workerMessage(w.link, { type: 'output', sessionId: sid(1), data: 'one' });
  hub.workerMessage(w.link, { type: 'output', sessionId: sid(2), data: 'two' });
  assert.deepEqual(page.output.map(o => o.data), ['two']);
  // Nothing kept for it yet: the worker is asked for a snapshot.
  assert.ok(w.received.some(m => m.type === 'redraw'));
  hub.browserMessage(page.link, { type: 'input', sessionId: sid(2), data: 'y' });
  assert.deepEqual(w.received.at(-1), { type: 'input', sessionId: sid(2), data: 'y' });
  hub.close();
});

test('opening a session sends a bounded tail of its screen; opening it again sends nothing new', () => {
  const hub = makeHub();
  const w = worker(hub);
  w.hello(device(), [session()]);
  for (let i = 0; i < 400; i++) hub.workerMessage(w.link, { type: 'output', sessionId: sid(1), data: `${'x'.repeat(1000)}\n` });
  const page = browser();
  hub.addBrowser(page.link);
  hub.browserMessage(page.link, { type: 'subscribe', sessionId: sid(1) });
  const snap = page.of('snapshot');
  assert.equal(snap.length, 1);
  assert.ok(snap[0]!.data.length <= 64 * 1024, 'at most 64 KB');
  assert.ok(snap[0]!.data.startsWith('x'), 'starts at a line');
  hub.browserMessage(page.link, { type: 'subscribe', sessionId: sid(1) });
  assert.equal(page.of('snapshot').length, 1, 'already shown: no replay');
  hub.close();
});

test('a page whose socket backs up stops getting output, then gets one snapshot once it catches up', async () => {
  const hub = makeHub();
  const w = worker(hub);
  w.hello(device(), [session()]);
  await new Promise(resolve => setImmediate(resolve)); // the screen it sends after hello
  const page = browser();
  hub.addBrowser(page.link);
  hub.browserMessage(page.link, { type: 'subscribe', sessionId: sid(1) });
  hub.workerMessage(w.link, { type: 'output', sessionId: sid(1), data: 'a' });
  page.page.buffered = 10 * 1024 * 1024;
  hub.workerMessage(w.link, { type: 'output', sessionId: sid(1), data: 'b' });
  hub.workerMessage(w.link, { type: 'output', sessionId: sid(1), data: 'c' });
  assert.deepEqual(page.output.map(o => o.data), ['a']);
  page.page.buffered = 0;
  await until(() => page.of('snapshot').length > 0);
  assert.equal(page.of('snapshot').at(-1)!.data, 'abc');
  hub.workerMessage(w.link, { type: 'output', sessionId: sid(1), data: 'd' });
  assert.deepEqual(page.output.map(o => o.data), ['a', 'd']);
  hub.close();
});

test('after a reconnect the manager asks only for the messages and screen it lacks', async () => {
  const hub = makeHub();
  const w = worker(hub);
  w.hello(device(), [session(), session({ id: sid(2) }), session({ id: sid(3) })]);
  hub.workerMessage(w.link, { type: 'messages', sessionId: sid(1), messages: [{ role: 'user', text: 'one' }, { role: 'assistant', text: 'two' }], upTo: 2 });
  hub.workerMessage(w.link, { type: 'output', sessionId: sid(1), data: 'hello', end: 5 });
  hub.workerMessage(w.link, { type: 'messages', sessionId: sid(2), messages: [{ role: 'user', text: 'x' }], upTo: 1 });
  hub.workerClosed(w.link);
  const again = worker(hub);
  again.hello(device(), [session(), session({ id: sid(2) }), session({ id: sid(3) })], {
    [sid(1)]: { messages: 4, output: 9 }, [sid(2)]: { messages: 1, output: 0 }, [sid(3)]: { messages: 1, output: 0 },
  });
  const resend = again.of('resend');
  assert.deepEqual(resend.find(m => m.sessionId === sid(1)), { type: 'resend', sessionId: sid(1), messagesAfter: 2, snapshot: true });
  assert.deepEqual(resend.find(m => m.sessionId === sid(2)), { type: 'resend', sessionId: sid(2), snapshot: true }, 'no messages missing; its screen was not seen since the link went');
  assert.deepEqual(resend.find(m => m.sessionId === sid(3)), { type: 'resend', sessionId: sid(3), messagesAfter: 0, snapshot: true });
  hub.close();
});

test('a batch of messages resent after a reconnect is kept once, in one go', () => {
  const store = new Store(':memory:');
  const hub = makeHub({}, store);
  const w = worker(hub);
  w.hello(device(), [session()]);
  const messages = Array.from({ length: 500 }, (_, i) => ({ role: 'user' as const, text: `m${i}`, timestamp: new Date(1_700_000_000_000 + i).toISOString() }));
  hub.workerMessage(w.link, { type: 'messages', sessionId: sid(1), messages, replace: true });
  hub.workerMessage(w.link, { type: 'messages', sessionId: sid(1), messages, replace: true });
  assert.equal(store.chat.messages(sid(1)).length, 500);
  assert.equal(hub.ctx.sessions.get(sid(1))!.lastMessageAt, messages.at(-1)!.timestamp);
  hub.close();
});

test('activity is kept in memory and goes out as a patch, not the whole state', async () => {
  const hub = makeHub();
  const w = worker(hub);
  w.hello(device(), [session(), session({ id: sid(2) })]);
  const page = browser();
  hub.addBrowser(page.link);
  hub.flush();
  const before = page.got.length;
  hub.workerMessage(w.link, { type: 'activity', sessionId: sid(1), at: '2026-10-01T10:00:00.000Z' });
  hub.flush();
  const sent = page.got.slice(before);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.type, 'patch');
  const patch = sent[0] as Extract<typeof sent[0], { type: 'patch' }>;
  assert.deepEqual(patch.sessions.map(s => s.id), [sid(1)]);
  assert.deepEqual(patch.set, {});
  hub.close();
});

test('heavy requests run a few at a time per device; beyond the waiting room they are refused', async () => {
  const hub = makeHub({ requestTimeoutMs: 60_000 });
  const asked: string[] = [];
  const pending: (() => void)[] = [];
  const link: WorkerLink = {
    send: m => {
      if (!('requestId' in m)) return;
      asked.push(m.type);
      const reply = () => hub.workerMessage(link, { type: 'reply', requestId: m.requestId, ok: true, chat: [] });
      if (m.type === 'chat') pending.push(reply);
      else queueMicrotask(reply);
    },
    close: () => {},
  };
  hub.workerMessage(link, { type: 'hello', device: device({ fullChat: true }), sessions: [session()] });
  const exports = Array.from({ length: 10 }, () => hub.chat.export(sid(1)));
  await until(() => asked.filter(t => t === 'chat').length === 2);
  await assert.rejects(hub.chat.export(sid(1)).then(x => { if (x.why) throw new Error(x.why); }), /busy/);
  // Light requests are not held up behind them.
  await hub.sessions.stop(sid(1));
  while (pending.length) pending.shift()!();
  await until(() => asked.filter(t => t === 'chat').length === 4);
  while (asked.filter(t => t === 'chat').length < 10 || pending.length) {
    while (pending.length) pending.shift()!();
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.equal((await Promise.all(exports)).length, 10);
  hub.close();
});
