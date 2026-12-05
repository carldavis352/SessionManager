// A session's whole conversation, read again from its CLI's own files for Copy chat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wholeChat } from '../src/worker/chat.ts';
import { providers } from '../src/worker/cli/index.ts';

const claudeId = '44444444-4444-4444-8444-444444444444';

/** A Claude conversation of `pairs` prompts and replies, the first reply running a command. */
function claudeHome(pairs: number, padding = '') {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-chat-')));
  const home = join(base, 'home');
  const dir = join(home, '.claude', 'projects', 'C--work-example-project');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${claudeId}.jsonl`);
  const lines: object[] = [];
  for (let i = 1; i <= pairs; i++) {
    const at = new Date(Date.UTC(2026, 10, 12, 14, 0, i % 60)).toISOString();
    lines.push({ type: 'user', uuid: `u${i}`, timestamp: at, message: { role: 'user', content: [{ type: 'text', text: `Prompt ${i}${padding}` }] } });
    lines.push({ type: 'assistant', uuid: `a${i}`, timestamp: at, message: { role: 'assistant', content: [
      { type: 'text', text: `Reply ${i}` },
      ...(i === 1 ? [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'npm test' } }] : []),
    ] } });
    if (i === 1) lines.push({ type: 'user', uuid: 'r1', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'all passed' }] } });
  }
  writeFileSync(path, lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  return { base, home, path, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test('a whole conversation is read again from its CLI\'s file: all of it, steps as lines only', async () => {
  // More than the 500 messages a worker keeps of a conversation it follows.
  const h = claudeHome(400);
  try {
    const chat = await wholeChat(providers.claude, h.home, { provider: 'claude', path: h.path, providerSessionId: claudeId }, true);
    assert.equal(chat.length, 800);
    assert.deepEqual([chat[0]!.text, chat.at(-1)!.text], ['Prompt 1', 'Reply 400']);
    assert.deepEqual(chat[1]!.steps!.map(s => [s.id, s.kind, s.title, s.done]), [['toolu_1', 'command', 'npm test', true]]);
    assert.ok(chat.every(m => (m.steps ?? []).every(s => !('input' in s) && !('output' in s))));
    assert.equal(chat.filter(m => m.steps).length, 1);
    // A place the manager gives must be inside the CLI's own folder for conversations.
    const outside = join(h.base, 'elsewhere.jsonl');
    writeFileSync(outside, '');
    await assert.rejects(wholeChat(providers.claude, h.home, { provider: 'claude', path: outside }, true), /outside/);
  } finally { h.cleanup(); }
});

test('a conversation larger than one read is read in pieces, all of it from the start', async () => {
  // About 3 MB: more than the tail reads at once and more than it would catch up on when following.
  const h = claudeHome(1500, ` ${'x'.repeat(2000)}`);
  try {
    const chat = await wholeChat(providers.claude, h.home, { provider: 'claude', path: h.path }, false);
    assert.equal(chat.length, 3000);
    assert.match(chat[0]!.text, /^Prompt 1 /);
    assert.equal(chat.at(-1)!.text, 'Reply 1500');
  } finally { h.cleanup(); }
});

test('a terminal has no conversation to read', async () => {
  await assert.rejects(wholeChat(providers.tmux, tmpdir(), { provider: 'tmux', path: join(tmpdir(), 'x') }, true), /terminal/);
});
