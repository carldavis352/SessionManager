// End to end: a real manager server and a real worker (its session manager, handler and
// connection, with a fake terminal in place of the CLI) over a real local socket. A session is
// started from the API, prompted, its output reaches a page, its conversation reaches the manager;
// the worker reconnects and the manager asks only for what it lacks; the worker restarts and the
// interrupted session is resumed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeviceInfo, SessionInfo, WorkerMessage } from '../src/shared/protocol/index.ts';
import { decodeFrame } from '../src/shared/protocol/frames.ts';
import { ManagerConnection } from '../src/worker/connection.ts';
import { createHandler } from '../src/worker/handlers.ts';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import { SessionToolsFiles } from '../src/worker/sessiontools.ts';
import { fakeSpawner } from './helpers.ts';
import { until } from './manager-helpers.ts';
import { WORKER_TOKEN, signIn, socketPage, startServer } from './manager-server-helpers.ts';

function realWorker(base: string, port: number, saved: { sessions: SessionInfo[]; token?: string }) {
  const home = join(base, 'home');
  const root = join(base, 'projects');
  mkdirSync(join(root, 'app'), { recursive: true });
  const { spawn, ptys } = fakeSpawner();
  const clis = [{ provider: 'claude' as const, path: join(base, 'bin', 'claude.exe') }];
  let connection: ManagerConnection | undefined;
  const send = (m: WorkerMessage) => { connection?.send(m); };
  const sessions = new SessionManager({
    deviceId: 'dev-e2e', roots: [root], clis, home, spawn, emit: send,
    store: { load: async () => saved.sessions, save: s => { saved.sessions = s; } },
    transcriptPollMs: 20, transcriptFindMs: 20, transcriptFindMaxMs: 40, outputFlushMs: 5, readyQuietMs: 30, readyMaxMs: 300, activityMs: 50,
  });
  const device: DeviceInfo = { id: 'dev-e2e', name: 'workstation', hostname: 'workstation', platform: 'linux', arch: 'x64', clis, roots: [root] };
  const url = `ws://127.0.0.1:${port}/worker`;
  const handle = createHandler({
    home, roots: [root], uploadFolder: join(home, 'Downloads'), sessionTools: false, sessions,
    tools: new SessionToolsFiles(join(base, 'data'), url), clis: () => clis, send, log: () => {}, checkNow: async () => {},
    // The device's own token, given on its first hello: used from then on.
    enrolled: (token, deviceId) => { saved.token = token; send({ type: 'enrolledAck', deviceId }); },
  });
  const connect = () => {
    connection = new ManagerConnection({
      url, token: () => saved.token ?? WORKER_TOKEN, log: () => {}, minBackoffMs: 50, maxBackoffMs: 200,
      onRejected: () => (saved.token ? (saved.token = undefined, true) : false),
      hello: async () => ({ type: 'hello', device, sessions: sessions.list(), heads: sessions.heads() }),
      onMessage: handle, snapshot: id => sessions.snapshot(id),
    });
    connection.start();
    return connection;
  };
  return { sessions, ptys, home, root, connect, stop: () => { connection?.stop(); sessions.shutdown(); } };
}

test('a session started from the API runs on a real worker, and survives the worker reconnecting and restarting', async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-e2e-')));
  const s = await startServer({ askEveryMs: 50 });
  const saved: { sessions: SessionInfo[]; token?: string } = { sessions: [] };
  let w = realWorker(base, s.port, saved);
  try {
    let conn = w.connect();
    // A new computer waits for the owner, with nothing to do, until approved.
    await until(() => s.hub.state().pendingDevices?.length === 1);
    assert.equal(s.hub.state().devices.length, 0);
    assert.equal((await s.api('POST', '/api/access/computers/dev-e2e/approve', {})).status, 200);
    await until(() => s.hub.state().devices[0]?.connected === true);
    // Approved: it connects with its own token from now on.
    assert.match(saved.token!, /^smd_/);
    assert.equal(s.hub.state().pendingDevices, undefined);
    const started = await s.api('POST', '/api/sessions', { deviceId: 'dev-e2e', provider: 'claude', cwd: join(w.root, 'app') });
    assert.equal(started.status, 201, started.text);
    const id: string = started.json.id;
    assert.equal(w.ptys.length, 1);

    // A page shows it; the CLI draws; the page gets the output as frames.
    const cookie = await signIn(s.base);
    const page = await socketPage(s.port, { cookie, origin: s.base });
    page.send({ type: 'subscribe', sessionId: id });
    w.ptys[0]!.output('Welcome to the CLI\r\n> ');
    const shown = () => [...page.messages.filter(m => m.type === 'snapshot').map(m => m.data), ...page.frames.map(f => decodeFrame(f)?.data ?? '')].join('');
    await until(() => shown().includes('Welcome'));
    await until(() => w.sessions.heads()[id]!.output > 0);
    w.ptys[0]!.output('ready\r\n');
    await until(() => page.frames.map(f => decodeFrame(f)?.data ?? '').join('').includes('ready'));

    // A prompt from the page is typed into the CLI.
    const prompted = await s.api('POST', `/api/sessions/${id}/prompt`, { text: 'add dark mode' }, false, { cookie, origin: s.base });
    assert.equal(prompted.status, 200, prompted.text);
    await until(() => w.ptys[0]!.written.join('').includes('add dark mode'), 5_000);

    // Its conversation reaches the manager and the page.
    const session = w.sessions.list()[0]!;
    const dir = join(w.home, '.claude', 'projects', 'p-app');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${session.providerSessionId}.jsonl`);
    const record = (role: string, text: string, uuid: string) =>
      `${JSON.stringify({ type: role, uuid, message: { role, content: [{ type: 'text', text }] }, timestamp: '2026-09-29T10:00:00Z' })}\n`;
    writeFileSync(file, record('user', 'add dark mode', 'u1'));
    appendFileSync(file, record('assistant', 'Done: dark mode added.', 'a1'));
    await until(() => s.hub.ctx.store.chat.messages(id).length === 2, 5_000);
    await until(() => page.messages.some(m => m.type === 'messages' && m.messages.some((x: { text: string }) => x.text.startsWith('Done'))));

    // The worker's link drops and comes back: only what the manager lacks is sent again.
    conn.stop();
    await until(() => s.hub.state().devices[0]?.connected === false);
    w.ptys[0]!.output('more output while away\r\n');
    appendFileSync(file, record('user', 'and a light one', 'u2'));
    await until(() => w.sessions.heads()[id]!.messages >= 3, 5_000);
    conn = w.connect();
    await until(() => s.hub.ctx.store.chat.messages(id).length === 3, 5_000);
    await until(() => s.hub.ctx.terminals.get(id)!.head.messages === w.sessions.heads()[id]!.messages);
    await until(() => s.hub.chat.screen(id).includes('more output while away'));

    // The worker restarts: its running session was cut off, and the manager resumes it.
    w.stop();
    await until(() => s.hub.state().devices[0]?.connected === false);
    w = realWorker(base, s.port, saved);
    await w.sessions.restore();
    w.connect();
    await until(() => w.ptys.length === 1, 5_000);
    await until(() => s.hub.ctx.sessions.get(id)?.status === 'running');
    assert.ok(w.ptys[0]!.args.includes('--resume') || w.ptys[0]!.args.some(a => a.includes(session.providerSessionId!)), w.ptys[0]!.args.join(' '));
    page.close();
  } finally {
    w.stop();
    await s.close();
    rmSync(base, { recursive: true, force: true });
  }
});
