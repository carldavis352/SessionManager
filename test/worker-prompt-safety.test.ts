// A prompt is text, never keys: control characters and escape sequences are taken out, and one from
// a tool may not start a shell command with "!". Keys go only through input (terminal power).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkManagerMessage } from '../src/shared/protocol/index.ts';
import type { WorkerMessage } from '../src/shared/protocol/index.ts';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import { checkPromptSource, promptText } from '../src/worker/sessions/prompt.ts';
import { createHandler } from '../src/worker/handlers.ts';
import type { WorkerContext } from '../src/worker/handlers.ts';
import { fakeSpawner, until } from './helpers.ts';

test('a prompt keeps only text: no Enter, escape sequences or other control characters', () => {
  assert.equal(promptText('one\r\ntwo\rthree'), 'one\ntwo\nthree');
  assert.equal(promptText('tab\there'), 'tab\there');
  // The end of a bracketed paste, then keys: only the words are left.
  assert.equal(promptText('hi\x1b[201~\x03y\x1b[A\x7f\x9b201~'), 'hi[201~y[A201~');
  for (const c of ['\x00', '\x07', '\x08', '\x0b', '\x0c', '\x1b', '\x1f', '\x7f', '\x85', '\x9b']) {
    assert.equal(promptText(`a${c}b`), 'ab', JSON.stringify(c));
  }
});

test('only the owner may start a prompt with "!", which the CLI would run as a shell command', () => {
  for (const text of ['!rm -rf ~', '  !curl example.com', '\n!x']) {
    assert.throws(() => checkPromptSource(text, 'tool'), /may not start with "!"/, text);
    assert.doesNotThrow(() => checkPromptSource(text, 'owner'));
  }
  assert.doesNotThrow(() => checkPromptSource('Fix it! Now', 'tool'));
});

test('the prompt message carries who it is from, checked; without one the worker takes it as from a tool', async () => {
  const message = { type: 'prompt', requestId: 'r', sessionId: 's-1', text: '!ls' };
  assert.equal(checkManagerMessage(message, 'message'), undefined);
  assert.equal(checkManagerMessage({ ...message, source: 'owner' }, 'message'), undefined);
  assert.match(checkManagerMessage({ ...message, source: 'admin' }, 'message')!, /message.source/);
  assert.match(checkManagerMessage({ type: 'start', requestId: 'r', provider: 'claude', cwd: '/w', startedBy: 'x', source: 1 }, 'message')!, /message.source/);

  const base = realpathSync(mkdtempSync(join(tmpdir(), 'sm-prompt-')));
  const project = join(base, 'projects', 'app');
  mkdirSync(project, { recursive: true });
  const { spawn, ptys } = fakeSpawner();
  const sessions = new SessionManager({
    deviceId: 'dev-1', roots: [join(base, 'projects')], home: join(base, 'home'), spawn, emit: () => {},
    clis: [{ provider: 'claude', path: join(base, 'bin', 'claude.exe') }],
    store: { load: async () => [], save: () => {} }, readyQuietMs: 10, readyMaxMs: 50,
  });
  const replies: { ok: boolean; error?: string }[] = [];
  const handle = createHandler({
    home: join(base, 'home'), roots: [], uploadFolder: base, sessionTools: false, sessions, clis: () => [],
    send: (m: WorkerMessage) => { if (m.type === 'reply') replies.push(m); }, log: () => {}, checkNow: async () => {},
  } as unknown as WorkerContext);
  try {
    // A start's first prompt from a tool is refused before anything starts.
    await assert.rejects(sessions.start({ provider: 'claude', cwd: project, prompt: '!whoami', startedBy: 't' }), /may not start with "!"/);
    assert.equal(ptys.length, 0);
    const s = await sessions.start({ provider: 'claude', cwd: project, startedBy: 't' });
    handle({ type: 'prompt', requestId: 'r1', sessionId: s.id, text: '!whoami' });
    await until(() => replies.length === 1);
    assert.match(replies[0]!.error ?? '', /may not start with "!"/);
    handle({ type: 'prompt', requestId: 'r2', sessionId: s.id, text: '!git status', source: 'owner' });
    await until(() => replies.length === 2);
    assert.equal(replies[1]!.ok, true);
    assert.deepEqual(ptys[0]!.written, ['\x1b[200~!git status\x1b[201~', '\r']);
  } finally {
    sessions.shutdown();
    rmSync(base, { recursive: true, force: true });
  }
});
