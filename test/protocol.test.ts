// Everything that arrives over a socket is checked before it is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceInfo, SessionInfo } from '../src/shared/protocol/index.ts';
import {
  checkBrowserMessage, checkManagerMessage, checkWorkerMessage, isBrowserMessage, isManagerMessage, isWorkerMessage, parseMessage, skillText,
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
