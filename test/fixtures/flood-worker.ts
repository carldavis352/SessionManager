// A fake worker in a process of its own, for the manager's load test: it says hello with a number
// of sessions, then floods every one of them with terminal output in ~16 ms batches, and echoes
// each keystroke it is sent straight back as output of that session.
// Usage: node flood-worker.ts <port> <token> <sessions> <bytesPerBatch>
import WebSocket from 'ws';

const [port, token, count, bytes] = process.argv.slice(2);
const sessions = Array.from({ length: Number(count) }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
const ws = new WebSocket(`ws://127.0.0.1:${port}/worker`, { headers: { authorization: `Bearer ${token}` }, perMessageDeflate: false });
const ends = new Map(sessions.map(id => [id, 0]));
const send = (m: unknown) => ws.send(JSON.stringify(m));
const output = (sessionId: string, data: string) => {
  const end = ends.get(sessionId)! + data.length;
  ends.set(sessionId, end);
  send({ type: 'output', sessionId, data, end });
};

// What a busy CLI draws: colours, cursor moves, a spinner, words.
const line = '\x1b[32m⠋\x1b[0m Working on it \x1b[2m(esc to interrupt)\x1b[0m \x1b[1;34msrc/app.ts\x1b[0m lorem ipsum dolor sit amet\r\n';
const batch = line.repeat(Math.ceil(Number(bytes) / line.length)).slice(0, Number(bytes));

ws.on('open', () => {
  send({
    type: 'hello', sessions: sessions.map(id => ({ id, deviceId: 'dev-load', provider: 'claude', cwd: '/home/alex/projects/app', status: 'running', createdAt: new Date().toISOString(), startedBy: 'test' })),
    device: { id: 'dev-load', name: 'workstation', hostname: 'workstation', platform: 'linux', arch: 'x64', clis: [{ provider: 'claude', path: '/usr/bin/claude' }], roots: ['/home/alex/projects'] },
  });
  let tick = 0;
  setInterval(() => {
    tick++;
    for (const id of sessions) output(id, batch);
    if (tick % 60 === 0) for (const id of sessions) send({ type: 'activity', sessionId: id, at: new Date().toISOString(), busy: true });
  }, 16);
});

ws.on('message', raw => {
  const m = JSON.parse(String(raw));
  // Keystrokes go straight back: the echo the person at the keyboard waits for.
  if (m.type === 'input') output(m.sessionId, `\x1b[7mecho:${m.data}\x1b[0m`);
  else if ('requestId' in m) send({ type: 'reply', requestId: m.requestId, ok: true });
});
ws.on('close', () => process.exit(0));
ws.on('error', () => process.exit(1));
