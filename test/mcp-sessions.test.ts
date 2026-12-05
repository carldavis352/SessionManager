// The session tools for one session: prompting it and waiting for the reply (or saying why it is
// held), reading it (its whole conversation a part at a time), and naming it by a short ID.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage, DashboardState } from '../src/shared/protocol/index.ts';
import { ApiError, handleMessage, setReplyTiming, tools } from '../src/mcp/server.ts';
import { newSince } from '../src/mcp/tools/prompt.ts';
import { SLACK } from './helpers.ts';
import { call, fakeApi, state } from './mcp-helpers.ts';

test('send_prompt waits for the reply to finish, and says so when the device is offline', async () => {
  setReplyTiming(5, 30);
  const messages: ChatMessage[] = [{ role: 'user', text: 'earlier' }, { role: 'assistant', text: 'earlier reply' }];
  // The reply arrives in two parts, one per look, so the first part alone must not count as finished.
  const arriving: ChatMessage[][] = [];
  const { api } = fakeApi({
    'GET /api/sessions/s-1/messages': () => {
      messages.push(...(arriving.shift() ?? []));
      return [...messages];
    },
    'POST /api/sessions/s-1/prompt': body => {
      arriving.push([{ role: 'user', text: body.text }, { role: 'assistant', text: 'Looking…' }], [{ role: 'assistant', text: 'Done: 51' }]);
      return { delivered: true };
    },
    'GET /api/sessions/ext-1/messages': () => [],
    'POST /api/sessions/ext-1/prompt': () => ({ delivered: false }),
  });
  const reply = (await call(api, 'send_prompt', { session_id: 's-1', text: 'what is 17 times 3?' })).content[0]!.text;
  assert.equal(reply, 'Reply from s-1 "Fix the login bug" (claude on pi-kitchen):\n[assistant] Looking…\n\n[assistant] Done: 51');
  const queued = (await call(api, 'send_prompt', { session_id: 'ext-1', text: 'hi' })).content[0]!.text;
  assert.match(queued, /queued/);
  assert.match((await call(api, 'send_prompt', { session_id: 's-1', text: '  ' })).content[0]!.text, /text is the prompt to send: it is missing/);
});

test('send_prompt with no wait returns once delivered; with no reply in time it says how to look', async () => {
  setReplyTiming(5, 30);
  const { api } = fakeApi({ 'GET /api/sessions/s-1/messages': () => [], 'POST /api/sessions/s-1/prompt': () => ({ delivered: true }) });
  assert.equal((await call(api, 'send_prompt', { session_id: 's-1', text: 'go', wait_seconds: 0 })).content[0]!.text, 'Prompt delivered to s-1 "Fix the login bug" (claude on pi-kitchen).');
  assert.match((await call(api, 'send_prompt', { session_id: 's-1', text: 'go', wait_seconds: 0.05 })).content[0]!.text,
    /^Prompt delivered to s-1 .*; no reply after 0\.05 s\.\n\nUse read_session to check on it \(do not send the prompt again\)/);
  // At most nine minutes, so the whole call stays inside the apps' 660 s.
  assert.match(JSON.stringify(tools.find(t => t.name === 'send_prompt')!.inputSchema), /at most 540/);
});

test('once delivered, send_prompt never reports an error: a failed look for the reply says so, and not to send it again', async () => {
  setReplyTiming(5, 30);
  let looks = 0;
  const { api, calls } = fakeApi({
    'GET /api/sessions/s-1/messages': () => {
      if (looks++ > 0) throw new ApiError(0, 'The session manager at http://127.0.0.1:7410 did not answer (ECONNRESET).');
      return [];
    },
    'POST /api/sessions/s-1/prompt': () => ({ delivered: true }),
  });
  const result = await call(api, 'send_prompt', { session_id: 's-1', text: 'Run the migrations' });
  assert.equal(result.isError, undefined);
  assert.match(result.content[0]!.text, /^Prompt delivered to s-1 "Fix the login bug" \(claude on pi-kitchen\), but its reply could not be read \(.*ECONNRESET.*\)\. Do not send it again/);
  assert.equal(calls.filter(([method]) => method === 'POST').length, 1);
});

test('cancelled by the agent, send_prompt stops waiting at once', async () => {
  setReplyTiming(5, 30);
  const { api } = fakeApi({ 'GET /api/sessions/s-1/messages': () => [], 'POST /api/sessions/s-1/prompt': () => ({ delivered: true }) });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 30);
  const started = Date.now();
  const reply: any = await handleMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'send_prompt', arguments: { session_id: 's-1', text: 'go', wait_seconds: 60 } } }, api, controller.signal);
  assert.ok(Date.now() - started < 2_000 * SLACK, 'not the 60 seconds it was asked to wait');
  assert.match(reply.result.content[0].text, /^Stopped waiting; the prompt was delivered to s-1/);
});

test('a reply is told from what was there before by the messages\' numbers, even when the last one grew', () => {
  const before: ChatMessage[] = [{ role: 'user', text: 'Go', seq: 1 }, { role: 'assistant', text: 'Work', seq: 2 }];
  const after: ChatMessage[] = [{ role: 'user', text: 'Go', seq: 1 }, { role: 'assistant', text: 'Working on it, step 2', seq: 2 }, { role: 'user', text: 'Next', seq: 3 }, { role: 'assistant', text: 'Done', seq: 4 }];
  assert.equal(newSince(before, after), 2);
  // Without numbers: by time, whatever the text has grown to.
  const at = (m: ChatMessage, timestamp: string) => ({ role: m.role, text: m.text, timestamp });
  assert.equal(newSince([at(before[1]!, 't2')], [at(after[1]!, 't2'), at(after[3]!, 't4')]), 1);
  // Without times either: a message that starts with the old text is that one.
  assert.equal(newSince([{ role: 'assistant', text: 'Work' }], [{ role: 'assistant', text: 'Working' }, { role: 'assistant', text: 'Done' }]), 1);
  // Not found at all (summarized away): only what came after as many messages as there were.
  assert.equal(newSince([{ role: 'user', text: 'x', seq: 99 }], [{ role: 'user', text: 'y', seq: 5 }]), 1);
});

test('send_prompt says when the prompt is held because the session waits for an approval, and does not wait for a reply', async () => {
  const { api, calls } = fakeApi({
    'GET /api/sessions/s-1/messages': () => [],
    'POST /api/sessions/s-1/prompt': () => ({ delivered: false, waitsFor: 'an approval', queued: { id: 'q-1', sessionId: 's-1', text: 'Push it', queuedAt: '2026-11-18T18:00:00Z', waitsFor: 'an approval' } }),
  });
  const text = (await call(api, 'send_prompt', { session_id: 's-1', text: 'Push it' })).content[0]!.text;
  assert.match(text, /^Held, not sent: s-1 "Fix the login bug" \(claude on pi-kitchen\) is waiting in its terminal for an approval, and typing the prompt there would answer it\. Only the owner can answer it/);
  assert.equal(calls.filter(([, path]) => path === '/api/sessions/s-1/messages').length, 1, 'no waiting for a reply');
});

test('read_session shows the summary, the latest messages and the terminal', async () => {
  const { api } = fakeApi({
    'GET /api/sessions/s-1/messages': () => [{ role: 'user', text: 'one' }, { role: 'assistant', text: 'two' }, { role: 'user', text: 'three' }],
    'GET /api/sessions/s-1/summary': () => ({ summary: { sessionId: 's-1', text: 'Goal\nFix login.', coveredMessages: 2, updatedAt: new Date().toISOString(), olderMessagesRemoved: false } }),
    'GET /api/sessions/s-1/screen': () => ({ text: 'Do you want to make this edit?\n> 1. Yes' }),
  });
  const text = (await call(api, 'read_session', { session_id: 's-1', messages: 2 })).content[0]!.text;
  assert.match(text, /Summary \(updated just now\):\nGoal\nFix login\./);
  assert.match(text, /Latest messages:\n\[assistant\] two\n\n\[user\] three/);
  assert.doesNotMatch(text, /\[user\] one/);
  assert.match(text, /Terminal right now:\nDo you want to make this edit\?/);
  assert.equal((await call(api, 'read_session', { session_id: 'nope' })).isError, true);
});

test('read_session with whole_chat reads the whole conversation a part at a time, sessions started outside the app too', async () => {
  const { api, calls } = fakeApi({
    'GET /api/sessions/s-1/chat?part=1&tz=UTC': () => ({ text: '# Fix the login bug\n\n---\n\n## User · 2026-11-12 20:00\n\nFirst', from: 1, to: 120, part: 1, parts: 3, whole: true, count: 300 }),
    'GET /api/sessions/s-1/chat?part=3&tz=UTC': () => ({ text: '## Claude · 2026-11-14 09:00\n\nLast', from: 251, to: 300, part: 3, parts: 3, whole: true, count: 300 }),
    'GET /api/sessions/ext-1/chat?part=1&tz=UTC': () => ({ text: '# app\n\n---\n\n## User\n\nOne long message', from: 1, to: 1, part: 1, parts: 2, whole: false, count: 1, why: 'workstation is offline' }),
  });
  const first = (await call(api, 'read_session', { session_id: 's-1', whole_chat: true })).content[0]!.text;
  assert.match(first, /^s-1 {2}"Fix the login bug"/);
  assert.match(first, /\n\nWhole conversation, part 1 of 3: messages 1 to 120 of 300\. Times are UTC\.\n\n# Fix the login bug\n[\s\S]*\nFirst\n\nMore follows: read_session with whole_chat and part 2 \(of 3\)\.$/);
  assert.doesNotMatch(first, /Summary|Latest messages|Terminal right now/);
  const last = (await call(api, 'read_session', { session_id: 's-1', whole_chat: true, part: 3 })).content[0]!.text;
  assert.match(last, /part 3 of 3: messages 251 to 300 of 300\.[\s\S]*\nLast\n\nThat is the end of it\.$/);
  const found = (await call(api, 'read_session', { session_id: 'ext-1', whole_chat: true })).content[0]!.text;
  assert.match(found, /started outside the app, read-only/);
  assert.match(found, /Not the whole conversation \(workstation is offline\), only what the manager keeps, part 1 of 2: message 1 of 1 \(a long one: this may be only a piece of it\)\./);
  const wrong = await call(api, 'read_session', { session_id: 's-1', whole_chat: true, part: 0 });
  assert.deepEqual([wrong.isError, wrong.content[0]!.text], [true, 'part is a whole number from 1.']);
  assert.equal(calls.filter(([, path]) => path.includes('/chat?')).length, 3, 'a wrong part is not asked for');
});

test('a session can also be named by its CLI\'s conversation ID, as Copy ID gives it; terminals are not reached', async () => {
  // The same conversation found running outside the app, and run by it: the app's one is meant.
  const both: DashboardState = { ...state, sessions: [
    { ...state.sessions[1]!, id: 'ext-2', provider: 'claude', providerSessionId: 'c0ffee00-1111-2222-3333-444455556666' },
    { ...state.sessions[0]!, providerSessionId: 'c0ffee00-1111-2222-3333-444455556666' },
    { id: 'term-1', deviceId: 'dev-1', provider: 'tmux', providerSessionId: 'work', cwd: '/home/alex', status: 'running', createdAt: '2026-10-04T10:00:00Z', startedBy: 'dashboard' },
  ] };
  const { api, calls } = fakeApi({ 'GET /api/state': () => both, 'POST /api/sessions/s-1/stop': () => ({}) });
  await call(api, 'stop_session', { session_id: 'c0ffee00-1111-2222-3333-444455556666' });
  assert.deepEqual(calls.at(-1), ['POST', '/api/sessions/s-1/stop', {}]);
  // A terminal's tmux name is not taken for an ID, and a terminal by its own ID is refused.
  assert.equal((await call(api, 'stop_session', { session_id: 'work' })).isError, true);
  for (const tool of ['stop_session', 'read_session', 'send_prompt', 'restart_session']) {
    const refused = await call(api, tool, { session_id: 'term-1', text: 'ls' });
    assert.deepEqual([refused.isError, refused.content[0]!.text], [true, 'That is one of the owner\'s terminals. It is not available through these tools.'], tool);
  }
  const moved = await call(api, 'move_session', { session_id: 'term-1', to_device: 'workstation' });
  assert.equal(moved.isError, true);
  assert.ok(!calls.some(([, path]) => path.includes('term-1')), 'nothing asked of the manager about a terminal');
});

test('a session can be named by the start of its ID, as agents shorten them', async () => {
  const conversation = '1135b72f-9b8d-4626-8195-3742084120b5';
  const many: DashboardState = { ...state, sessions: [
    { ...state.sessions[1]!, id: `ext-claude-${conversation}`, provider: 'claude', providerSessionId: conversation },
    { ...state.sessions[0]!, id: '4852e9b8-0cfd-4d2b-9b7e-1f0e2a3b4c5d' },
    { ...state.sessions[0]!, id: '4852e9c0-aaaa-4bbb-8ccc-dddddddddddd' },
  ] };
  const read = (session_id: string) => call(fakeApi({
    'GET /api/state': () => many,
    [`GET /api/sessions/ext-claude-${conversation}/messages`]: () => [],
    [`GET /api/sessions/ext-claude-${conversation}/summary`]: () => ({ summary: null }),
    'GET /api/sessions/4852e9b8-0cfd-4d2b-9b7e-1f0e2a3b4c5d/messages': () => [],
    'GET /api/sessions/4852e9b8-0cfd-4d2b-9b7e-1f0e2a3b4c5d/summary': () => ({ summary: null }),
    'GET /api/sessions/4852e9b8-0cfd-4d2b-9b7e-1f0e2a3b4c5d/screen': () => ({ text: '' }),
  }).api, 'read_session', { session_id });
  const text = async (session_id: string) => (await read(session_id)).content[0]!.text;
  // The app's ID cut with "…", the start of the conversation ID, and of the app's ID without "ext-claude-".
  for (const id of ['ext-claude-1135b72f-…', '1135b72f', '`1135b72f`', 'ext-claude-1135b72f-9b8d...']) {
    assert.match(await text(id), new RegExp(`^ext-claude-${conversation}`), id);
  }
  assert.match(await text('4852e9b8'), /^4852e9b8-0cfd/);
  // Two sessions start alike: it says which, rather than guess.
  const both = await read('4852e9');
  assert.equal(both.isError, true);
  assert.match(both.content[0]!.text, /more than one session.*4852e9b8-0cfd.*4852e9c0-aaaa/);
  // Too short to be taken as a start, and no session at all.
  assert.match((await read('4852')).content[0]!.text, /at least its first 6 characters/);
  assert.match((await read('deadbeef')).content[0]!.text, /No session has the ID "deadbeef"/);
  assert.match((await read('')).content[0]!.text, /session_id is missing/);

  // To change a session, six characters are not enough: a slip must not stop or prompt another one.
  const acting = fakeApi({ 'GET /api/state': () => many, 'POST /api/sessions/4852e9b8-0cfd-4d2b-9b7e-1f0e2a3b4c5d/stop': () => ({}) });
  for (const tool of ['stop_session', 'restart_session', 'resume_session', 'send_prompt', 'move_session', 'give_skills']) {
    const short = await call(acting.api, tool, { session_id: '1135b7', text: 'go', to_device: 'workstation', add: ['x'] });
    assert.equal(short.isError, true, tool);
    assert.match(short.content[0]!.text, /at least its first 8 characters/, tool);
  }
  assert.ok(!acting.calls.some(([method]) => method !== 'GET'), 'nothing changed');
  // Eight are, and the reply says exactly which session it was.
  assert.equal((await call(acting.api, 'stop_session', { session_id: '4852e9b8' })).content[0]!.text,
    'Stopped 4852e9b8-0cfd-4d2b-9b7e-1f0e2a3b4c5d "Fix the login bug" (claude on pi-kitchen).');
});
