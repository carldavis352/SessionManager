// What the worker does with each manager message: requests answered by requestId, found sessions
// read-only, repositories answered as not supported yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkerMessage } from '../src/shared/protocol/index.ts';
import { NOT_YET, createHandler } from '../src/worker/handlers.ts';

function setup() {
  const sent: WorkerMessage[] = [];
  const calls: unknown[][] = [];
  const sessions: any = {
    has: (id: string) => id === 'mine',
    list: () => [],
    start: async (request: unknown) => { calls.push(['start', request]); return { id: 'new' }; },
    prompt: async (...args: unknown[]) => { calls.push(['prompt', ...args]); },
    input: (...args: unknown[]) => calls.push(['input', ...args]),
    resend: (...args: unknown[]) => calls.push(['resend', ...args]),
  };
  const found: any = { has: (id: string) => id === 'theirs', resend: (...args: unknown[]) => calls.push(['found.resend', ...args]) };
  const tokens: unknown[] = [];
  const tools: any = { set: async (t: Record<string, string>, known: (id: string) => boolean) => { tokens.push(Object.keys(t).filter(known)); } };
  const handle = createHandler({
    home: '/home/alex', roots: ['/home/alex/projects'], uploadFolder: '/home/alex/Downloads', sessionTools: true,
    sessions, found, tools, clis: () => [], send: m => sent.push(m), checkNow: async () => {}, log: () => {},
  });
  const replies = () => sent.filter(m => m.type === 'reply') as any[];
  return { handle, sent, calls, tokens, replies };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 10));

test('a start gets the request alone and is answered with the session', async () => {
  const f = setup();
  f.handle({ type: 'start', requestId: 'r1', provider: 'claude', cwd: '/home/alex/projects/example-project', startedBy: 'dashboard' });
  await settle();
  assert.deepEqual(f.calls[0], ['start', { provider: 'claude', cwd: '/home/alex/projects/example-project', startedBy: 'dashboard' }]);
  assert.deepEqual(f.replies()[0], { type: 'reply', requestId: 'r1', ok: true, session: { id: 'new' } });
});

test('repositories are answered as not supported yet', async () => {
  const f = setup();
  f.handle({ type: 'repos', requestId: 'r1' });
  f.handle({ type: 'repo', requestId: 'r2', path: '/home/alex/projects/example-project', ask: { what: 'status' } });
  await settle();
  assert.deepEqual(f.replies().map(r => [r.requestId, r.ok, r.error]), [['r1', false, NOT_YET], ['r2', false, NOT_YET]]);
});

test('a session found running outside the app can only be read', async () => {
  const f = setup();
  f.handle({ type: 'prompt', requestId: 'r1', sessionId: 'theirs', text: 'hello' });
  f.handle({ type: 'input', sessionId: 'theirs', data: 'x' });
  f.handle({ type: 'file', requestId: 'r2', sessionId: 'theirs', name: 'shot.png', data: '' });
  f.handle({ type: 'resend', sessionId: 'theirs', messagesAfter: 4 });
  f.handle({ type: 'resend', sessionId: 'mine', snapshot: true });
  await settle();
  assert.equal(f.replies().length, 2);
  assert.ok(f.replies().every(r => r.ok === false && /outside the app/.test(r.error)));
  assert.deepEqual(f.calls, [['found.resend', 'theirs', 4], ['resend', 'mine', undefined, true]]);
});

test('session tools tokens are kept only for sessions this worker runs', async () => {
  const f = setup();
  f.handle({ type: 'sessionTools', tokens: { mine: 'a.b.c', elsewhere: 'd.e.f' } });
  await settle();
  assert.deepEqual(f.tokens, [['mine']]);
});

test('a tmux request on a device without terminals is refused plainly', async () => {
  const f = setup();
  f.handle({ type: 'terminals', requestId: 'r1' });
  f.handle({ type: 'endTerminal', requestId: 'r2', name: 'main' });
  await settle();
  assert.deepEqual(f.replies()[0], { type: 'reply', requestId: 'r1', ok: true, terminals: [] });
  assert.match(f.replies()[1].error, /not switched on/);
});
