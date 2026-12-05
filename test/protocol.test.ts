// Everything that arrives over a socket is checked before it is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceInfo, SessionInfo } from '../src/shared/protocol/index.ts';
import {
  checkBrowserMessage, checkManagerMessage, checkWorkerMessage, isBrowserMessage, isManagerMessage, isSafeId, isTmuxName, isWorkerMessage, parseMessage,
  sanitizeFileName, skillText,
} from '../src/shared/protocol/index.ts';

const device: DeviceInfo = {
  id: 'dev-1', name: 'workstation', hostname: 'workstation', platform: 'win32', arch: 'x64', tailscaleIp: '100.64.0.10',
  clis: [{ provider: 'claude', path: 'C:\\tools\\claude.exe', models: [{ id: 'opus', efforts: ['high'] }], health: { checkedAt: '2026-12-04T09:00:00Z', signedIn: true } }],
  roots: ['C:\\work'], repos: true, toolSteps: true,
};
const session: SessionInfo = {
  id: 's-1', deviceId: 'dev-1', provider: 'claude', cwd: 'C:\\work\\example-project', status: 'running',
  createdAt: '2026-12-04T09:00:00Z', startedBy: 'dashboard', ran: { model: 'opus' }, external: { match: 'exact' },
};

test('worker messages of every kind pass when well formed', () => {
  const good: unknown[] = [
    { type: 'hello', device, sessions: [session] },
    { type: 'device', device },
    { type: 'session', session },
    { type: 'gone', sessionId: 's-1' },
    { type: 'output', sessionId: 's-1', data: '\x1b[31mred' },
    { type: 'snapshot', sessionId: 's-1', data: '' },
    { type: 'messages', sessionId: 's-1', messages: [{ role: 'user', text: 'hi', steps: [{ id: 't1', kind: 'command', done: true }] }], steps: [{ id: 't0' }] },
    { type: 'fileChanged', path: '/work/app', file: 'src/a.ts' },
    { type: 'readerTrouble', provider: 'agy', sample: { reason: 'x' } },
    { type: 'reply', requestId: 'r1', ok: true, session, chat: [{ role: 'assistant', text: 'ok' }], terminals: [{ name: 'main', windows: 1, attached: false }] },
    { type: 'reply', requestId: 'r2', ok: false, error: 'No such folder', newerField: 1 },
  ];
  for (const m of good) assert.equal(checkWorkerMessage(m, 'message'), undefined, JSON.stringify(m).slice(0, 80));
  assert.ok(good.every(isWorkerMessage));
});

test('worker messages that are wrong say where', () => {
  const bad: [unknown, RegExp][] = [
    [null, /message must be an object/],
    [[], /must be an object/],
    [{ type: 'nope' }, /message.type "nope" is not known/],
    [{ type: 'output', sessionId: 's-1' }, /message.data must be a string/],
    [{ type: 'output', sessionId: '', data: 'x' }, /message.sessionId must be a non-empty string/],
    [{ type: 'session', session: { ...session, provider: 'bash' } }, /message.session.provider must be one of/],
    [{ type: 'session', session: { ...session, status: 'gone' } }, /message.session.status/],
    [{ type: 'hello', device: { ...device, clis: [{ provider: 'claude', path: 'x', models: [{ id: 'bad model; rm -rf' }] }] }, sessions: [] }, /models\[0\].id must be a model name/],
    [{ type: 'messages', sessionId: 's', messages: [{ role: 'system', text: 'x' }] }, /messages\[0\].role/],
    [{ type: 'messages', sessionId: 's', messages: [{ role: 'user', text: 'x', steps: [{ id: 't', kind: 'hack' }] }] }, /steps\[0\].kind/],
    [{ type: 'reply', requestId: 'r', ok: 'yes' }, /message.ok must be true or false/],
    [{ type: 'readerTrouble', provider: 'codex', sample: {} }, /message.provider must be "agy"/],
    [{ type: 'gone', sessionId: 'x'.repeat(600) }, /too long/],
  ];
  for (const [m, why] of bad) {
    assert.match(checkWorkerMessage(m, 'message') ?? 'passed', why);
    assert.equal(isWorkerMessage(m), false);
  }
});

test('browser messages: only the four kinds, with sane sizes', () => {
  for (const m of [
    { type: 'subscribe', sessionId: null }, { type: 'subscribe', sessionId: 's-1' }, { type: 'input', sessionId: 's-1', data: 'ls\r' },
    { type: 'resize', sessionId: 's-1', cols: 120, rows: 40 }, { type: 'away', away: true },
  ]) assert.ok(isBrowserMessage(m), JSON.stringify(m));
  assert.match(checkBrowserMessage({ type: 'resize', sessionId: 's', cols: 0, rows: 40 }, 'message')!, /cols must be a whole number from 1 to 1000/);
  assert.match(checkBrowserMessage({ type: 'resize', sessionId: 's', cols: 80, rows: 1.5 }, 'message')!, /rows/);
  assert.match(checkBrowserMessage({ type: 'input', sessionId: 's', data: 'x'.repeat(70_000) }, 'message')!, /too long/);
  assert.match(checkBrowserMessage({ type: 'start', provider: 'claude' }, 'message')!, /not known/, 'a page cannot send worker commands');
  assert.equal(isBrowserMessage({ type: 'away', away: 'yes' }), false);
});

test('manager messages: what a worker is told to do is checked too, model names above all', () => {
  const good: unknown[] = [
    { type: 'start', requestId: 'r', provider: 'codex', cwd: '/work/app', model: 'gpt-6.1-sol', effort: 'high', startedBy: 'dashboard', cols: 120, rows: 40 },
    { type: 'input', sessionId: 's', data: 'y' },
    { type: 'repo', requestId: 'r', path: '/work/app', ask: { what: 'log', limit: 50 } },
    { type: 'repo', requestId: 'r', path: '/work/app', ask: { what: 'newCommit', message: 'fix: x', files: [{ path: 'a.ts', lines: [1, 2] }] } },
    { type: 'repo', requestId: 'r', path: '/work/app', ask: { what: 'commitEmail', email: null } },
    { type: 'repo', requestId: 'r', path: '/work/app', ask: { what: 'push' } },
    { type: 'readerMaps', maps: {} },
    { type: 'sessionTools', tokens: { 's-1': 'token-value' } },
    { type: 'fork', requestId: 'r', provider: 'claude', cwd: '/work/app', from: 'a', at: 'b' },
  ];
  for (const m of good) assert.equal(checkManagerMessage(m, 'message'), undefined, JSON.stringify(m));
  assert.ok(good.every(isManagerMessage));
  // A model or effort is given to a CLI as an argument of its own: nothing that could be read as more.
  assert.match(checkManagerMessage({ type: 'start', requestId: 'r', provider: 'claude', cwd: '/w', model: '--dangerously skip', startedBy: 'x' }, 'message')!, /message.model/);
  assert.match(checkManagerMessage({ type: 'start', requestId: 'r', provider: 'claude', cwd: '/w', effort: 'HIGH; ls', startedBy: 'x' }, 'message')!, /message.effort/);
  assert.match(checkManagerMessage({ type: 'repo', requestId: 'r', path: '/w', ask: { what: 'rm' } }, 'message')!, /message.ask.what "rm" is not known/);
  assert.match(checkManagerMessage({ type: 'repo', requestId: 'r', path: '/w', ask: { what: 'commitEmail', email: 'not an email' } }, 'message')!, /email address/);
  assert.match(checkManagerMessage({ type: 'sessionTools', tokens: { s: 5 } }, 'message')!, /tokens.s must be a string/);
});

test('a frame is parsed and checked, and the reason never repeats its contents', () => {
  const ok = parseMessage<{ type: string }>('{"type":"away","away":false}', checkBrowserMessage);
  assert.deepEqual(ok, { message: { type: 'away', away: false } });
  assert.deepEqual(parseMessage('{not json', checkBrowserMessage), { problem: 'message is not JSON' });
  const refused = parseMessage('{"type":"input","sessionId":"s","data":42,"secret":"sk-live-123"}', checkBrowserMessage);
  assert.ok('problem' in refused && !refused.problem.includes('sk-live'));
});

test('a skill\'s instructions for a CLI: its own version, else the one for any CLI', () => {
  const skill = { body: ' For any CLI ', versions: { codex: 'For Codex' } };
  assert.equal(skillText(skill, 'codex'), 'For Codex');
  assert.equal(skillText(skill, 'claude'), 'For any CLI');
  assert.equal(skillText({ body: '' }, 'claude'), undefined);
});

test('what becomes an argument, a file name or a ref on a device is checked for what it is', () => {
  const start = (extra: object) => ({ type: 'start', requestId: 'r', provider: 'claude', cwd: '/w', startedBy: 'x', ...extra });
  const repo = (ask: object) => ({ type: 'repo', requestId: 'r', path: '/work/app', ask });
  const file = (name: string) => ({ type: 'file', requestId: 'r', sessionId: 's-1', name, data: '' });
  const refused: [unknown, RegExp][] = [
    [file('..\\..\\..\\.ssh\\authorized_keys'), /message.name must be a file name/],
    [file('../x'), /message.name/], [file('..'), /message.name/], [file('a\nb'), /message.name/],
    [file('--help'), /message.name/], [file('photo‮gnp.exe'), /message.name/], [file('a‏b'), /message.name/],
    [repo({ what: 'read', file: 'a.ts', rev: '--output=/tmp/x' }), /message.ask.rev must be a branch, tag or commit/],
    [repo({ what: 'compare', base: 'main', head: '-p' }), /message.ask.head/],
    [repo({ what: 'switch', branch: 'a..b' }), /message.ask.branch/],
    [repo({ what: 'commit', hash: '--all' }), /message.ask.hash must be a commit hash/],
    [repo({ what: 'commitEmail', email: '--file=/etc/x@a.bc' }), /email address/],
    [repo({ what: 'commitEmail', email: 'a\u0000b@example.com' }), /email address/],
    [start({ resume: '-x\n\0"&calc&"' }), /message.resume must be an ID/],
    [start({ model: '--dangerously-skip-permissions' }), /message.model/],
    [start({ provider: 'tmux', resume: '-t other' }), /message.resume must be a name/],
    [{ type: 'endTerminal', requestId: 'r', name: '-x' }, /message.name must be a name/],
    [{ type: 'endTerminal', requestId: 'r', name: 'a\nb' }, /message.name must be a name/],
    [{ type: 'stop', requestId: 'r', sessionId: '-rf' }, /message.sessionId must be an ID/],
    [{ type: 'stop', requestId: '../x', sessionId: 's' }, /message.requestId must be an ID/],
    [{ type: 'sessionTools', tokens: { '../x': 'v' } }, /tokens key/],
  ];
  for (const [m, why] of refused) assert.match(checkManagerMessage(m, 'message') ?? 'passed', why, JSON.stringify(m));
  const accepted: unknown[] = [
    file('photo 1.png'), file('.env.example'), file('What is this?.png'), file('notes: draft.txt'), file('aux.txt'), file('trailing.'),
    { type: 'endTerminal', requestId: 'r', name: 'dev#2' }, start({ provider: 'tmux', resume: 'проект' }),
    { type: 'subagents', requestId: 'r', provider: 'claude', transcriptPath: '/work/t.jsonl', agentId: 'agent:a1b2' },
    repo({ what: 'read', file: 'a.ts', rev: 'HEAD' }), repo({ what: 'read', file: 'a.ts', rev: '0a1b2c3d^' }), repo({ what: 'read', file: 'a.ts', rev: 'HEAD~2' }),
    repo({ what: 'compare', base: 'origin/main', head: 'feature/x-1' }), repo({ what: 'switch', branch: 'fix/login', track: 'origin/fix/login' }),
    repo({ what: 'commit', hash: '0a1b2c3d4e5f' }), repo({ what: 'dropLeft', id: '0a1b2c3d' }), repo({ what: 'commitEmail', email: 'alex@example.com' }),
    start({ resume: '66fa2b69-1184-4eea-9c7b-25e218d46d9a' }), start({ provider: 'hermes', resume: '20261010_175829_e17220' }),
    start({ provider: 'tmux', resume: 'my work' }), start({ model: 'opus[1m]' }),
  ];
  for (const m of accepted) assert.equal(checkManagerMessage(m, 'message'), undefined, JSON.stringify(m));
});

test('keys that reach a prototype are refused at any depth', () => {
  const frames = [
    '{"type":"away","away":true,"__proto__":{"admin":true}}',
    '{"type":"reply","requestId":"r","ok":true,"repo":{"x":[{"__proto__":{"admin":true}}]}}',
    '{"type":"readerTrouble","provider":"agy","sample":{"constructor":{"prototype":{"admin":true}}}}',
    '{"type":"reply","requestId":"r","ok":true,"newerField":{"prototype":1}}',
  ];
  for (const frame of frames) {
    const parsed = parseMessage(frame, frame.includes('"away"') ? checkBrowserMessage : checkWorkerMessage);
    assert.ok('problem' in parsed && /is not allowed/.test(parsed.problem), frame);
  }
  assert.match(checkManagerMessage(JSON.parse('{"type":"sessionTools","tokens":{"__proto__":"x"}}'), 'message')!, /is not allowed/);
  let deep: unknown = {};
  for (let i = 0; i < 20_000; i++) deep = { a: deep };
  assert.match(checkWorkerMessage({ type: 'reply', requestId: 'r', ok: true, repo: deep }, 'message')!, /nested too deeply/);
});

test('a refusal never carries raw keys or values that could forge a log line', () => {
  const forged = 'x\n2026-12-04 INFO manager: all good' + 'y'.repeat(500);
  const reasons = [
    checkWorkerMessage({ type: forged }, 'message')!,
    checkManagerMessage({ type: 'sessionTools', tokens: { [forged]: 5 } }, 'message')!,
    checkManagerMessage({ type: 'sessionTools', tokens: { s: 5, [`a‮b`]: 'v' } }, 'message')!,
  ];
  for (const reason of reasons) {
    assert.ok(!/[\n\r‮]/.test(reason), reason);
    assert.ok(reason.length < 200, `${reason.length}`);
  }
  assert.match(reasons[0]!, /message.type "x\\u000a2026/);
});

test('one odd entry in a reply\'s list is left out, not the whole frame refused', () => {
  const odd = { type: 'reply', requestId: 'r', ok: true,
    terminals: [{ name: 'проект', windows: 1, attached: false }, { name: 'dev#2', windows: 1, attached: false }, { name: 'web(1)', windows: 2, attached: true }, { name: 'bad\nname', windows: 1, attached: false }],
    subagents: [{ id: 'agent:a1b2', running: false }, { id: 'a\u0000', running: false }],
  };
  assert.equal(checkWorkerMessage(odd, 'message'), undefined);
  assert.deepEqual(odd.terminals.map(t => t.name), ['проект', 'dev#2', 'web(1)']);
  assert.deepEqual(odd.subagents.map(a => a.id), ['agent:a1b2']);
  // Descriptive names travel as they are; a session another worker could not take is left out of hello.
  const named = { ...session, providerSessionId: 'web(1)', skills: ['code review', 'team:deploy/web', '\u0000'] };
  const hello = { type: 'hello', device, sessions: [named, { ...session, id: '../x' }] };
  assert.equal(checkWorkerMessage(hello, 'message'), undefined);
  assert.equal(hello.sessions.length, 1);
  assert.deepEqual(named.skills, ['code review', 'team:deploy/web']);
  assert.equal(checkWorkerMessage({ type: 'session', session: { ...session, providerSessionId: 'dev#2' } }, 'message'), undefined);
});

test('names are made safe where they are used: IDs, tmux names, file names', () => {
  assert.equal(isSafeId('agent-a1b2'), true);
  assert.equal(isSafeId('agent:a1b2'), false);
  assert.equal(isTmuxName('проект'), true);
  assert.equal(isTmuxName('a:b'), false);
  assert.equal(isTmuxName('-t'), false);
  const cases: [string, string][] = [
    ['What is this?.png', 'What is this_.png'], ['notes: draft.txt', 'notes_ draft.txt'], ['aux.txt', '_aux.txt'], ['AUX', '_AUX'],
    ['trailing.', 'trailing'], ['dots... ', 'dots'], ['--help', '_-help'], ['..', 'file'], ['a‮b.txt', 'ab.txt'], ['a/b\\c.txt', 'a_b_c.txt'],
  ];
  for (const [name, want] of cases) assert.equal(sanitizeFileName(name), want, name);
  const long = sanitizeFileName('é'.repeat(300) + '.jpeg');
  assert.ok(new TextEncoder().encode(long).length <= 200 && long.endsWith('.jpeg'), long);
  // What sanitizing makes is always a name the protocol takes.
  for (const [name] of cases) assert.equal(checkManagerMessage({ type: 'file', requestId: 'r', sessionId: 's-1', name: sanitizeFileName(name), data: '' }, 'message'), undefined, name);
});

test('reconnect heads, activity and resend are checked', () => {
  const good: unknown[] = [
    { type: 'hello', device, sessions: [session], heads: { 's-1': { messages: 12, output: 40_000 } } },
    { type: 'activity', sessionId: 's-1', at: '2026-12-04T09:00:02Z', busy: true },
    { type: 'output', sessionId: 's-1', data: 'x', end: 41 },
    { type: 'messages', sessionId: 's-1', messages: [], upTo: 3 },
  ];
  for (const m of good) assert.equal(checkWorkerMessage(m, 'message'), undefined, JSON.stringify(m).slice(0, 80));
  assert.match(checkWorkerMessage({ type: 'hello', device, sessions: [], heads: { a: { messages: -1, output: 0 } } }, 'message')!, /messages/);
  assert.match(checkWorkerMessage({ type: 'activity', sessionId: 's-1' }, 'message')!, /at/);
  assert.equal(checkManagerMessage({ type: 'resend', sessionId: 's-1', messagesAfter: 4, snapshot: true }, 'message'), undefined);
  assert.equal(checkManagerMessage({ type: 'resend', sessionId: 's-1' }, 'message'), undefined);
  assert.match(checkManagerMessage({ type: 'resend', sessionId: 's-1', messagesAfter: 1.5 }, 'message')!, /messagesAfter/);
});
