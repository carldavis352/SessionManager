// Copy chat: a session's whole conversation as Markdown (read again on its device where its app can,
// else what the manager keeps, saying why), and for an agent the same a part at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage, DeviceInfo, ManagerMessage, SessionInfo } from '../src/shared/protocol/index.ts';
import { CHAT_PART_CHARS, chatFileName, chatMarkdown, chatParts } from '../src/manager/text/chatexport.ts';
import { device as baseDevice, sid, worker } from './manager-helpers.ts';
import { startServer } from './manager-server-helpers.ts';

const claudeId = '44444444-4444-4444-8444-444444444444';
const S1 = sid(1);

test('the Markdown has each message with its time, and under a reply the steps it took', () => {
  const messages: ChatMessage[] = [
    { role: 'user', text: 'Fix the login', timestamp: '2026-11-12T20:03:00Z' },
    { role: 'assistant', text: 'Done:\n\n```ts\nlogin();\n```', timestamp: '2026-11-12T20:04:00Z', steps: [
      { id: 't1', kind: 'command', title: 'npm test' },
      { id: 't1', kind: 'command', title: 'npm test', done: true, failed: true },
      { id: 't2', kind: 'edit', title: 'src/login.ts', added: 3, removed: 1, done: true },
      { id: 't3', kind: 'command', title: 'echo `date`', done: true },
    ] },
  ];
  const at = new Date('2026-11-12T20:10:00Z');
  const md = chatMarkdown({ title: 'Fix the login', cli: 'Claude', device: 'laptop', cwd: 'C:\\projects\\app', sessionId: S1, providerSessionId: claudeId, messages, whole: true, at, timeZone: 'America/Chicago' });
  assert.match(md, new RegExp(`^# Fix the login\\n\\nClaude on laptop, in \`C:\\\\projects\\\\app\` {2}\\nSession ${S1} · Claude's own ID 4{8}-`));
  assert.match(md, /The whole conversation \(2 messages\), as Claude keeps it on laptop\. Copied 2026-11-12 14:10 \(America\/Chicago\)\./);
  assert.match(md, /## User · 2026-11-12 14:03\n\nFix the login\n\n## Claude · 2026-11-12 14:04\n\nDone:\n\n```ts\nlogin\(\);\n```\n\n> - Ran `npm test` \(failed\)\n> - Edited src\/login\.ts \(\+3 −1\)\n> - Ran `` echo `date` ``\n$/);
  assert.equal(md.match(/npm test/g)!.length, 1, 'a call and its result are one line');

  // Not the whole of it: why, and the summary of what came before.
  const kept = chatMarkdown({ title: 'Fix the login', cli: 'Codex', device: 'pi-kitchen', cwd: '/home/alex/app', sessionId: sid(2), messages: messages.slice(0, 1), whole: false,
    why: 'the app on pi-kitchen is too old to read it all again', earlier: 'They set up the repository.', at, timeZone: 'Not/AZone' });
  assert.match(kept, /Not the whole conversation: the 1 message the manager keeps, as the app on pi-kitchen is too old to read it all again\. Copied 2026-11-12 20:10 \(UTC\)\./);
  assert.match(kept, /## Earlier, in short\n\nThe manager kept a summary[^\n]*\n\nThey set up the repository\.\n\n---\n\n## User · 2026-11-12 20:03/);
  assert.equal(chatFileName('Fix the login — v2!', at, 'America/Chicago'), 'fix-the-login-v2-2026-11-12.md');
  assert.equal(chatFileName('***', at), 'chat-2026-11-12.md');
});

test('for an agent, a long conversation comes in parts cut between messages, and a message too long alone in pieces', () => {
  const at = new Date('2026-11-12T20:10:00Z');
  const of = (messages: ChatMessage[]) => ({ title: 'Long', cli: 'Claude', device: 'pi-kitchen', cwd: '/home/alex/app', sessionId: S1, messages, whole: true, at, timeZone: 'UTC' });
  const messages: ChatMessage[] = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `Message ${i + 1} ${'x'.repeat(80)}`, timestamp: '2026-11-12T20:00:00Z' }));
  const parts = chatParts(of(messages), 1_000);
  const head = chatMarkdown(of(messages)).split('\n\n## ')[0]!;
  assert.ok(parts.length > 3);
  assert.ok(parts[0]!.text.startsWith(`${head}\n\n## User`), 'the head comes before the first part\'s messages');
  assert.ok([parts[0]!.text.slice(head.length + 2), ...parts.slice(1).map(p => p.text)].every(t => t.length <= 1_000 && t.startsWith('## ')));
  // Every message once, in order, each part starting where the one before ended.
  assert.deepEqual([parts[0]!.from, parts.at(-1)!.to], [1, 30]);
  parts.slice(1).forEach((p, i) => assert.equal(p.from, parts[i]!.to + 1));
  assert.equal(parts.map(p => p.text).join('\n\n') + '\n', chatMarkdown(of(messages)), 'put together, the parts are the Markdown');
  // As the conversation grows (its count in the head with it), only the last part changes.
  const grown = chatParts(of([...messages, { role: 'user', text: 'one more' }]), 1_000);
  assert.deepEqual(grown.slice(1, parts.length - 1), parts.slice(1, -1));
  assert.deepEqual(grown.slice(0, parts.length - 1).map(p => [p.from, p.to]), parts.slice(0, -1).map(p => [p.from, p.to]));

  // One message longer than a part (with a line longer than one too) is cut into pieces of it.
  const long: ChatMessage[] = [{ role: 'user', text: 'Short' }, { role: 'assistant', text: `${'line\n'.repeat(300)}${'y'.repeat(2_500)}\nend` }, { role: 'user', text: 'After' }];
  const cut = chatParts(of(long), 1_000);
  assert.ok(cut.slice(1).every(p => p.text.length <= 1_000));
  assert.ok(cut.filter(p => p.from === 2 && p.to === 2).length >= 3);
  assert.equal(cut.map(p => p.text).join('').replace(/\s/g, ''), chatMarkdown(of(long)).replace(/\s/g, ''), 'nothing lost but line breaks');
  assert.deepEqual(chatParts(of([])), [{ text: chatMarkdown(of([])).trimEnd(), from: 0, to: 0 }]);
  assert.equal(CHAT_PART_CHARS, 40_000);
});

const device = (fullChat: boolean): DeviceInfo => baseDevice({
  id: 'pc', name: 'laptop', hostname: 'laptop', platform: 'win32', roots: ['C:\\projects'],
  clis: [{ provider: 'claude', path: 'claude.exe' }], ...(fullChat ? { fullChat: true } : {}),
});
const session: SessionInfo = {
  id: S1, deviceId: 'pc', provider: 'claude', cwd: 'C:\\projects\\app', title: 'Fix the login', status: 'running',
  createdAt: '2026-11-12T20:00:00Z', startedBy: 'dashboard', transcriptPath: 'C:\\Users\\alex\\.claude\\projects\\app\\x.jsonl', providerSessionId: claudeId,
};

/** A manager with one device whose app answers `chat` with `whole` (or refuses), behind a real server. */
async function managerWith(fullChat: boolean, whole?: ChatMessage[] | Error) {
  const s = await startServer();
  const asked: ManagerMessage[] = [];
  const w = worker(s.hub, m => (m.type === 'chat' ? (asked.push(m), whole instanceof Error ? undefined : { chat: whole }) : undefined));
  if (whole instanceof Error) {
    const send = w.link.send;
    w.link.send = m => {
      if (m.type !== 'chat') return send(m);
      asked.push(m);
      queueMicrotask(() => s.hub.workerMessage(w.link, { type: 'reply', requestId: m.requestId, ok: false, error: whole.message }));
    };
  }
  w.hello(device(fullChat), [session]);
  // What the manager keeps: the latest two messages, one with a step after it.
  s.hub.workerMessage(w.link, { type: 'messages', sessionId: S1, replace: true, messages: [
    { role: 'user', text: 'Prompt 9', timestamp: '2026-11-12T20:09:00Z' },
    { role: 'assistant', text: 'Reply 9', timestamp: '2026-11-12T20:09:30Z', steps: [{ id: 't9', kind: 'read', title: 'C:\\projects\\app\\README.md', done: true }] },
  ] });
  return { ...s, asked };
}

test('Copy chat gets all of it from the device, where its app can read it again', async () => {
  const whole: ChatMessage[] = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `Message ${i + 1}`, timestamp: '2026-11-12T20:00:00Z' }));
  const m = await managerWith(true, whole);
  try {
    const res = await m.api('GET', `/api/sessions/${S1}/chat.md?tz=UTC`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type')!, /^text\/markdown/);
    assert.deepEqual([res.headers.get('x-chat-whole'), res.headers.get('x-chat-count')], ['1', '20']);
    assert.equal(res.headers.get('content-disposition'), null);
    assert.match(res.text, /The whole conversation \(20 messages\), as Claude keeps it on laptop/);
    assert.match(res.text, /## User · 2026-11-12 20:00\n\nMessage 1\n[\s\S]*Message 20\n$/);
    // The device was told where the conversation is kept, for one it no longer follows.
    assert.deepEqual(m.asked.map(a => (a as { transcriptPath?: string }).transcriptPath), [session.transcriptPath]);
    // Download: the same, as a file named after the session.
    const file = await m.api('GET', `/api/sessions/${S1}/chat.md?tz=UTC&download=1`);
    assert.equal(file.headers.get('content-disposition'), `attachment; filename="fix-the-login-${new Date().toISOString().slice(0, 10)}.md"`);
  } finally { await m.close(); }
});

test('an agent gets the same conversation a part at a time', async () => {
  const whole: ChatMessage[] = Array.from({ length: 2_000 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `Message ${i + 1} ${'z'.repeat(100)}`, timestamp: '2026-11-12T20:00:00Z' }));
  const m = await managerWith(true, whole);
  try {
    const part = (n: number | string) => m.api('GET', `/api/sessions/${S1}/chat?part=${n}&tz=UTC`);
    const first = (await part(1)).json;
    assert.deepEqual([first.part, first.whole, first.count, first.from], [1, true, 2_000, 1]);
    assert.ok(first.parts > 1);
    assert.match(first.text, /^# Fix the login\n[\s\S]*The whole conversation \(2000 messages\)[\s\S]*## User · 2026-11-12 20:00\n\nMessage 1 z/);
    const last = (await part(first.parts)).json;
    assert.equal(last.to, 2_000);
    assert.match(last.text, /Message 2000 z+$/);
    const beyond = await part(first.parts + 1);
    assert.equal(beyond.status, 400);
    assert.equal(beyond.json.error, `This conversation has ${first.parts} parts.`);
    for (const wrong of [0, 'x', 1.5]) assert.match((await part(wrong)).json.error, /part is a whole number/);
  } finally { await m.close(); }
});

test('without the device, Copy chat has what the manager keeps, and says why', async () => {
  const old = await managerWith(false);
  try {
    const res = await old.api('GET', `/api/sessions/${S1}/chat.md?tz=UTC`);
    assert.deepEqual([res.headers.get('x-chat-whole'), res.headers.get('x-chat-count')], ['0', '2']);
    assert.equal(decodeURIComponent(res.headers.get('x-chat-why')!), 'the app on laptop is too old to read it all again');
    assert.match(res.text, /## Claude · 2026-11-12 20:09\n\nReply 9\n\n> - Read C:\\projects\\app\\README\.md\n$/);
    assert.equal(old.asked.length, 0);
  } finally { await old.close(); }
  // The device could not read it, or has less of it than the manager now.
  for (const [answer, why] of [[new Error('file gone'), 'laptop could not read it (file gone)'], [[], 'laptop has less of it than the manager now']] as const) {
    const m = await managerWith(true, answer as ChatMessage[] | Error);
    try {
      const res = await m.api('GET', `/api/sessions/${S1}/chat.md`);
      assert.equal(res.headers.get('x-chat-whole'), '0');
      assert.equal(decodeURIComponent(res.headers.get('x-chat-why')!), why);
    } finally { await m.close(); }
  }
});

test('a terminal has no conversation to copy', async () => {
  const m = await managerWith(true, []);
  try {
    const pi = worker(m.hub);
    pi.hello({ ...device(true), id: 'pi', name: 'pi-kitchen' }, [{ ...session, id: sid(2), deviceId: 'pi', provider: 'tmux' }]);
    const res = await m.api('GET', `/api/sessions/${sid(2)}/chat.md`);
    assert.equal(res.status, 409);
    assert.match(res.json.error, /A terminal has no conversation/);
  } finally { await m.close(); }
});
