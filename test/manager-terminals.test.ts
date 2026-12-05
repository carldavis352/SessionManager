// Terminals, the manager's part: started without a folder, tmux sessions listed and ended on the
// device, and the owner's alone: an AI app or a session's tools can see that one exists, but not
// read, drive, start or end it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceInfo, ManagerMessage, SessionInfo } from '../src/shared/protocol/index.ts';
import { device as baseDevice, makeHub, session, sid, worker } from './manager-helpers.ts';
import { socketWorker, startServer } from './manager-server-helpers.ts';

const device = (over: Partial<DeviceInfo> = {}): DeviceInfo => baseDevice({
  clis: [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'tmux', path: '/usr/bin/tmux' }], ...over,
});
const T1 = sid(1);
const T2 = sid(2);
const A1 = sid(3);
const terminal = session({ id: T1, provider: 'tmux', providerSessionId: 'work', cwd: '/home/alex', title: 'Terminal: work' });
const shell = session({ id: T2, provider: 'powershell', providerSessionId: undefined, cwd: '/home/alex', title: 'Terminal: PowerShell' });
const ai = session({ id: A1, provider: 'claude', providerSessionId: 'p-1', cwd: '/home/alex/projects/app', title: 'Fix it' });

const bare = (m: ManagerMessage | undefined) => {
  const { requestId: _r, ...rest } = m as ManagerMessage & { requestId?: string };
  return JSON.parse(JSON.stringify(rest)) as object; // as it goes over the socket
};

test('the manager starts terminals without a folder, lists tmux sessions, and will not move one', async () => {
  const hub = makeHub();
  const w = worker(hub, m => m.type === 'terminals' ? { terminals: [{ name: 'work', windows: 1, attached: false, open: true }] }
    : m.type === 'start' ? terminal : undefined);
  w.hello(device(), []);
  const started = await hub.sessions.start('dev-1', { provider: 'tmux', cwd: undefined as never, resume: 'work', startedBy: 'ignored' });
  assert.equal(started.id, T1);
  assert.deepEqual(bare(w.of('start')[0]), { type: 'start', provider: 'tmux', cwd: '', resume: 'work', startedBy: 'dashboard' });
  assert.deepEqual(await hub.devices.terminals('dev-1'), [{ name: 'work', windows: 1, attached: false, open: true }]);
  hub.workerMessage(w.link, { type: 'messages', sessionId: T1, messages: [{ role: 'user', text: 'x' }] });
  await assert.rejects(hub.move.move(T1, { deviceId: 'dev-1', stopOriginal: true }, { by: 'dashboard' }), /no conversation to hand over/);
  // Not in other folders, and not for a review with no task.
  await assert.rejects(hub.sessions.start('dev-1', { provider: 'tmux', cwd: '', dirs: ['/home/alex/projects'], startedBy: '' }), /not started in folders/);
  await assert.rejects(hub.sessions.start('dev-1', { provider: 'tmux', cwd: '', startedBy: '' }, { review: true }), /review is of a task/);

  // A device that has not switched terminals on is not even asked.
  const asked = w.received.length;
  hub.workerMessage(w.link, { type: 'device', device: device({ clis: [{ provider: 'claude', path: '/usr/bin/claude' }] }) });
  await assert.rejects(hub.devices.terminals('dev-1'), /not switched on for workstation/);
  await assert.rejects(hub.devices.endTerminal('dev-1', 'work'), /not switched on for workstation/);
  assert.equal(w.received.length, asked);
  // A Windows shell only: terminals are on, but there are no tmux sessions to list.
  hub.workerMessage(w.link, { type: 'device', device: device({ clis: [{ provider: 'powershell', path: 'p' }] }) });
  assert.deepEqual(await hub.devices.terminals('dev-1'), []);
  assert.equal(w.received.length, asked);
  hub.close();
});

test('ending a terminal closes it on the device and takes it off the page', async () => {
  const hub = makeHub();
  let tmuxAnswer: string | undefined; // an error message to refuse with
  const w = worker(hub);
  // This worker refuses as told, so it answers by hand.
  w.link.send = (m: ManagerMessage) => {
    w.received.push(m);
    if (!('requestId' in m)) return;
    const error = m.type === 'endTerminal' ? tmuxAnswer : undefined;
    const stopped = m.type === 'stop' ? { ...(m.sessionId === T1 ? terminal : shell), status: 'stopped' as const } : undefined;
    queueMicrotask(() => hub.workerMessage(w.link, error
      ? { type: 'reply', requestId: m.requestId, ok: false, error }
      : { type: 'reply', requestId: m.requestId, ok: true, ...(stopped ? { session: stopped } : {}) }));
  };
  const types = () => w.received.splice(0).map(m => m.type === 'endTerminal' ? `endTerminal ${m.name}` : 'sessionId' in m ? `${m.type} ${m.sessionId}` : m.type);
  const ids = () => hub.state().sessions.map(s => s.id).sort();
  w.hello(device({ clis: [...device().clis, { provider: 'powershell', path: 'p' }] }), [terminal, shell, ai]);
  w.received.length = 0;

  // A tmux session nobody has open in the app: just ended on the device.
  await hub.devices.endTerminal('dev-1', 'other');
  assert.deepEqual(types(), ['endTerminal other']);
  // Only names the app can use are ever handed to tmux.
  for (const bad of ['-t evil', 'work:1', '../x', `a${'\n'}b`, '']) await assert.rejects(hub.devices.endTerminal('dev-1', bad), /not a terminal's name/, bad);
  assert.deepEqual(types(), []);
  const end = (id: string) => hub.sessions.end(id, (d, name) => hub.devices.endTerminal(d, name));
  // One open in the app: ended on the device, then its entry is closed and removed.
  await end(T1);
  assert.deepEqual(types(), ['endTerminal work', `stop ${T1}`, `forget ${T1}`]);
  assert.deepEqual(ids(), [T2, A1].sort());
  // A PowerShell is simply closed and removed.
  await end(T2);
  assert.deepEqual(types(), [`stop ${T2}`, `forget ${T2}`]);
  assert.deepEqual(ids(), [A1]);

  // An AI session is not ended this way, and a refusal from the device is passed on.
  await assert.rejects(end(A1), /Only terminals are ended this way/);
  tmuxAnswer = 'tmux could not end other: permission denied';
  await assert.rejects(hub.devices.endTerminal('dev-1', 'other'), /permission denied/);
  // Already gone on the device (someone typed exit): the entry in the app still goes.
  hub.workerMessage(w.link, { type: 'session', session: { ...terminal, status: 'exited' } });
  tmuxAnswer = 'There is no tmux session named work';
  await end(T1);
  assert.deepEqual(ids(), [A1]);
  await assert.rejects(hub.devices.endTerminal('dev-1', 'work'), /no tmux session named work/, 'with nothing open in the app, that is simply the answer');
  // Offline: nothing is ended.
  hub.workerClosed(w.link);
  await assert.rejects(hub.devices.endTerminal('dev-1', 'work'), /offline/);
  hub.close();
});

test('an AI app or a session\'s tools can see that a terminal exists but cannot read, drive, start or end one', async () => {
  const s = await startServer();
  const w = await socketWorker(s.port, device({ sessionTools: true, clis: [...device().clis, { provider: 'powershell', path: 'p' }] }), [terminal, shell, ai]);
  try {
    const app = (await s.api('POST', '/api/access/tokens', { name: 'Helper app' })).json.token as string;
    const tools = s.hub.tokens.forSession(A1, 'dev-1', 'Claude on workstation');
    const before = w.received.length;
    for (const token of [app, tools]) {
      // It is there to see, so nothing is started over it.
      const seen = (await s.api('GET', '/api/state', undefined, token)).json.sessions.map((x: SessionInfo) => x.id).sort();
      assert.deepEqual(seen, [T1, T2, A1].sort());
      for (const id of [T1, T2]) {
        for (const [method, path, body] of [
          ['GET', 'messages'], ['GET', 'chat.md'], ['GET', 'agents'], ['POST', 'stop', {}], ['POST', 'resume', {}], ['POST', 'restart', {}],
          ['POST', 'move', { deviceId: 'dev-1' }], ['POST', 'fork', {}], ['POST', 'files', { name: 'a.png', data: 'AAAA' }],
          ['POST', 'skills', { skills: [] }], ['PATCH', '', { pinned: true }],
        ] as [string, string, unknown?][]) {
          const res = await s.api(method, `/api/sessions/${id}${path ? `/${path}` : ''}`, body, token);
          assert.equal(res.status, 403, `${method} ${path} on ${id}`);
          assert.match(res.json.error, /for the owner/);
        }
      }
      for (const provider of ['tmux', 'powershell']) {
        assert.equal((await s.api('POST', '/api/sessions', { deviceId: 'dev-1', provider, cwd: '/home/alex' }, token)).status, 403, provider);
      }
    }
    assert.deepEqual(w.received.slice(before).filter(m => m.type !== 'sessionTools'), [], 'nothing reached the device');
    // The owner may.
    assert.equal((await s.api('GET', `/api/sessions/${T1}/messages`)).status, 200);
  } finally { w.close(); await s.close(); }
});
