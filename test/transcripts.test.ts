import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  JsonlTail, confined, edgeRecords, insideOrEqual, inside, noteRan, normPath, parseClaude, parseCodex, parseGrok, promptTitle, redact,
} from '../src/shared/transcripts/index.ts';

async function tempDir(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), 'sm-transcripts-')));
}
const lines = (...records: object[]) => records.map(r => JSON.stringify(r) + '\n').join('');

test('tail reads only complete appended lines, including split UTF-8', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 't.jsonl');
    const line = (text: string, uuid: string) => lines({ type: 'user', uuid, message: { role: 'user', content: text } });
    await writeFile(file, line('first', '1'));
    const tail = new JsonlTail(file, parseClaude);
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['first']);
    const next = Buffer.from(line('héllo 🌍', '2'));
    await appendFile(file, next.subarray(0, 20));
    assert.deepEqual((await tail.poll()).messages, []);
    await appendFile(file, next.subarray(20));
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['héllo 🌍']);
    // Replaced file: no replay of messages already delivered.
    await writeFile(file, line('first', '1') + line('héllo 🌍', '2') + line('third', '3'));
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['third']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('identical messages without IDs are kept, but not replayed after a replace', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 'g.jsonl');
    const ok = { type: 'assistant', content: 'ok' };
    await writeFile(file, lines(ok, ok));
    const tail = new JsonlTail(file, parseGrok);
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['ok', 'ok']);
    await writeFile(file, lines(ok, ok, ok));
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['ok'], 'only the third is new');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('each parser keeps only user and assistant text', () => {
  assert.equal(parseClaude({ type: 'user', isMeta: true, message: { role: 'user', content: 'x' } }), null);
  assert.equal(parseClaude({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use' }] } }), null);
  assert.equal(parseClaude({ type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>b1</task-id>' } }), null,
    'automatic notices are not something the user typed');
  assert.equal(parseClaude({ type: 'user', message: { role: 'user', content: 'Why does <system-reminder> appear?' } })!.role, 'user');
  assert.equal(parseCodex({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] } })!.text, 'ok');
  assert.equal(parseCodex({ type: 'event_msg', payload: { type: 'agent_message', message: 'dup' } }), null);
  assert.equal(parseGrok({ type: 'assistant', content: 'hi' })!.text, 'hi');
  assert.equal(parseGrok({ type: 'user', synthetic_reason: 'ctx', content: 'x' }), null);
  assert.equal(parseClaude(null), null);
});

test('titles and redaction', () => {
  assert.equal(promptTitle('Could you please get a full understanding of this repo?'), 'Understand this repository');
  assert.equal(promptTitle('<environment_context>x</environment_context>'), undefined);
  assert.equal(promptTitle('<user_query>Add tests for login.</user_query>'), 'Add tests for login');
  assert.equal(promptTitle('hello!'), undefined);
  assert.equal(promptTitle(`Fix ${'very '.repeat(20)}long title`)!.length <= 60, true);
  assert.equal(redact('key sk-abc123def and password: hunter22'), 'key [REDACTED] and password: [REDACTED]');
});

test('redaction also covers assignments, more token kinds and private keys', () => {
  assert.equal(redact('password=hunter22 next'), 'password=[REDACTED] next');
  assert.equal(redact('{"api_key": "abc12345", "x": 1}'), '{"api_key": "[REDACTED]", "x": 1}');
  assert.equal(redact('token ghp_abcdefABCDEF1234 and xoxb-123-456-abc'), 'token [REDACTED] and [REDACTED]');
  assert.equal(redact('AKIA' + 'ABCDEFGHIJKLMNOP'), '[REDACTED]');
  assert.equal(redact('a\n-----BEGIN RSA PRIVATE ' + 'KEY-----\nMIIB\n-----END RSA PRIVATE ' + 'KEY-----\nb'), 'a\n[REDACTED]\nb');
  assert.equal(redact('bell\x07 tab\tkept'), 'bell tab\tkept');
});

test('each CLI\'s conversation says what model and effort it ran with, handed over when it changes', async () => {
  const dir = await tempDir();
  try {
    const claude = join(dir, 'claude.jsonl');
    await appendFile(claude, lines(
      { type: 'user', message: { role: 'user', content: 'hi' }, uuid: 'u1' },
      { type: 'api-request', params: { model: 'claude-opus-5-5', output_config: { effort: 'xhigh' } } },
      { type: 'api-request', isSidechain: true, params: { model: 'claude-haiku-5-5', output_config: { effort: 'low' } } },
      { type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'hello' }] }, uuid: 'a1' },
    ));
    const tail = new JsonlTail(claude, parseClaude);
    const first = await tail.poll();
    assert.deepEqual(first.ran, { model: 'claude-opus-5-5', effort: 'xhigh' });
    assert.deepEqual(first.messages.map(m => m.text), ['hi', 'hello']);
    await appendFile(claude, lines({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'again' }] }, uuid: 'a2' }));
    assert.equal((await tail.poll()).ran, undefined, 'unchanged: not handed over again');
    await appendFile(claude, lines({ type: 'api-request', params: { model: 'claude-sonnet-5-5', output_config: { effort: 'medium' } } }));
    assert.deepEqual((await tail.poll()).ran, { model: 'claude-sonnet-5-5', effort: 'medium' });
    // A synthetic reply names no real model.
    await appendFile(claude, lines({ type: 'assistant', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] }, uuid: 'a3' }));
    assert.equal((await tail.poll()).ran, undefined);

    const codex = join(dir, 'codex.jsonl');
    await appendFile(codex, lines({ type: 'turn_context', payload: { model: 'gpt-6.1-sol', effort: 'high', collaboration_mode: { settings: { reasoning_effort: 'high' } } } }));
    assert.deepEqual((await new JsonlTail(codex, parseCodex).poll()).ran, { model: 'gpt-6.1-sol', effort: 'high' });

    const grok = join(dir, 'grok.jsonl');
    await appendFile(grok, lines({ type: 'assistant', content: 'done', model_id: 'grok-4.7-build', reasoning_effort: 'high', id: 'g1' }));
    const g = await new JsonlTail(grok, parseGrok).poll();
    assert.deepEqual(g.ran, { model: 'grok-4.7-build', effort: 'high' });
    assert.deepEqual(g.messages.map(m => m.text), ['done']);

    const info: { ran?: { model?: string } } = {};
    assert.equal(noteRan(info, { model: 'opus' }), true);
    assert.equal(noteRan(info, { model: 'opus' }), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('edge records read only the first and last complete lines of a large file', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 'rollout.jsonl');
    const filler = lines(...Array.from({ length: 3000 }, (_, i) => ({ type: 'filler', i, pad: 'x'.repeat(100) })));
    await writeFile(file, lines({ type: 'session_meta', payload: { cwd: '/work/example-project' } }) + filler + lines({ type: 'last' }));
    const records = await edgeRecords(file);
    assert.equal(records[0].type, 'session_meta');
    assert.equal(records.at(-1).type, 'last');
    assert.ok(records.length < 3000);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('paths: inside, insideOrEqual and confined', async () => {
  assert.equal(inside('/work', '/work/app'), true);
  assert.equal(inside('/work', '/work'), false);
  assert.equal(inside('/work', '/work/../etc'), false);
  assert.equal(inside('/work', '/work/..hidden'), true, 'a name starting with two dots is still inside');
  assert.equal(insideOrEqual('/work', '/work/'), true);
  assert.equal(insideOrEqual('/work', '/elsewhere'), false);
  assert.equal(normPath('C:\\Work\\App\\'), 'c:/work/app');
  if (process.platform !== 'win32') assert.equal(insideOrEqual('/work/Alex', '/work/alex'), false, 'case matters where the file system says so');

  const dir = await tempDir();
  try {
    await mkdir(join(dir, 'root'));
    await mkdir(join(dir, 'outside'));
    await writeFile(join(dir, 'root', 'a.jsonl'), '');
    await writeFile(join(dir, 'outside', 'b.jsonl'), '');
    assert.equal(await confined(join(dir, 'root'), join(dir, 'root', 'a.jsonl')), join(dir, 'root', 'a.jsonl'));
    await assert.rejects(confined(join(dir, 'root'), join(dir, 'outside', 'b.jsonl')), /outside/);
    const link = join(dir, 'root', 'link.jsonl');
    const linked = await symlink(join(dir, 'outside', 'b.jsonl'), link).then(() => true, () => false); // Windows may not allow links
    if (linked) await assert.rejects(confined(join(dir, 'root'), link), /outside/, 'a link out of the folder is refused');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
