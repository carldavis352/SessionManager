// What a transcript holds is not trusted: a record the parsers cannot make sense of, IDs and times
// of the wrong kind, a file rewritten in place or swapped under the reader. None of these may cost
// the rest of a poll, get a worker's frame refused, or grow memory without bound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, open, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkWorkerMessage } from '../src/shared/protocol/index.ts';
import { JsonlTail, boundedJson, claudeSteps, codexStep, describeCall, parseClaude, parseCodex, parseGrok } from '../src/shared/transcripts/index.ts';

const lines = (...records: unknown[]) => records.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
const user = (uuid: unknown, text: string, extra: object = {}) => ({ type: 'user', uuid, message: { role: 'user', content: text }, ...extra });

async function withFile(body: (file: string) => Promise<void>): Promise<void> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sm-tail-safety-')));
  try { await body(join(dir, 't.jsonl')); } finally { await rm(dir, { recursive: true, force: true }); }
}

/** A JSON text nested `depth` deep, built as text (JSON.stringify itself would overflow). */
const deeplyNested = (depth: number) => '['.repeat(depth) + ']'.repeat(depth);

test('a record the parser chokes on is counted and skipped; the rest of the poll is read', async () => {
  await withFile(async file => {
    const nullHunks = { type: 'user', uuid: 'r1', toolUseResult: { structuredPatch: [null, { oldStart: [[1]], lines: [null, '+x'] }] },
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] } };
    const deepInput = `{"type":"assistant","uuid":"a1","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_2","name":"Mystery","input":{"x":${deeplyNested(20_000)}}}]}}`;
    await writeFile(file, lines(user('u1', 'before'), nullHunks, deepInput, '{"type":"user","message":null}', user('u2', 'after')));
    const tail = new JsonlTail(file, parseClaude);
    const batch = await tail.poll();
    assert.deepEqual(batch.messages.map(m => m.text), ['before', 'after']);
    const steps = batch.messages[0]!.steps!;
    assert.deepEqual(steps.map(s => s.id), ['toolu_1', 'toolu_2']);
    assert.equal(steps[0]!.output!.split('\n')[0], '@@ -0,0 +0,0 @@', 'null hunks and numbers that are not numbers are left out');
    assert.ok(steps[1]!.input!.includes('…'), 'nesting beyond the bound is shown as …');
  });
  // Bounded JSON never throws, however deep.
  assert.ok(boundedJson(JSON.parse(deeplyNested(20_000))).length < 1000);
  assert.equal(boundedJson({ a: [1, 'two', null] }), '{\n  "a": [\n    1,\n    "two",\n    null\n  ]\n}');
});

test('IDs and times that are not short text are dropped, so the worker\'s frame is never refused', () => {
  const long = 'x'.repeat(600);
  const fromClaude = parseClaude(user({ id: 1 }, 'hi', { timestamp: 1_791_000_000 }))!;
  assert.equal(fromClaude.id, undefined);
  assert.equal(fromClaude.timestamp, undefined);
  assert.equal(parseClaude(user(long, 'hi'))!.id, undefined);
  assert.equal(parseClaude(user('-rf', 'hi'))!.id, undefined);
  assert.equal(parseCodex({ type: 'response_item', timestamp: { at: 1 }, payload: { type: 'message', role: 'user', id: ['m'], content: 'hi' } })!.id, undefined);
  assert.equal(parseGrok({ type: 'assistant', id: 7, content: 'hi', timestamp: 't'.repeat(100) })!.timestamp, undefined);
  // A step's ID that does not fit is hashed, the same way for the call and its result.
  const call = claudeSteps({ message: { content: [{ type: 'tool_use', id: long, name: 'Bash', input: { command: 'ls' } }] } })[0]!;
  const done = codexStep({ type: 'response_item', payload: { type: 'function_call_output', call_id: long, output: 'ok' } })!;
  assert.match(call.id, /^h[0-9a-f]{40}$/);
  assert.equal(done.id, call.id);
  assert.deepEqual(claudeSteps({ message: { content: [{ type: 'tool_use', id: { o: 1 }, name: 'Bash', input: {} }] } }), []);
  // What the parsers make passes the protocol's checks whole.
  const messages = [fromClaude, parseClaude(user(long, 'hi'))!].map(({ ran: _ran, ...m }) => ({ ...m, steps: [call, done] }));
  assert.equal(checkWorkerMessage({ type: 'messages', sessionId: 's-1', messages }, 'message'), undefined);
});

test('messages without usable IDs are still told apart by content, not as [object Object]', async () => {
  await withFile(async file => {
    await writeFile(file, lines(user({ a: 1 }, 'one'), user({ b: 2 }, 'two')));
    assert.deepEqual((await new JsonlTail(file, parseClaude).poll()).messages.map(m => m.text), ['one', 'two']);
  });
});

test('a tool call with a command list of anything but text, or a huge name, is shown safely', () => {
  const step = describeCall('Bash', { command: ['git', { x: 1 }, 'status', null] });
  assert.equal(step.title, 'git status');
  const odd = codexStep({ type: 'response_item', payload: { type: 'local_shell_call', call_id: 'c1', action: { command: [['nested'], 'ls'] } } })!;
  assert.equal(odd.title, 'ls');
});

test('a file rewritten in place, as long as before or longer, is read again from the start', async () => {
  await withFile(async file => {
    await writeFile(file, lines(user('u1', 'first'), user('u2', 'second')));
    const tail = new JsonlTail(file, parseClaude);
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['first', 'second']);
    // Same file (same identity), new contents, longer than before: the old offset means nothing now.
    const fh = await open(file, 'r+');
    try {
      const text = lines(user('n1', 'rewritten one'), user('n2', 'rewritten two'), user('n3', 'three'));
      await fh.truncate(0);
      await fh.write(text, 0);
    } finally { await fh.close(); }
    const again = await tail.poll();
    assert.equal(again.reset, true);
    assert.deepEqual(again.messages.map(m => m.text), ['rewritten one', 'rewritten two', 'three']);
    // Appending is not a rewrite.
    await appendFile(file, lines(user('n4', 'four')));
    const next = await tail.poll();
    assert.equal(next.reset, false);
    assert.deepEqual(next.messages.map(m => m.text), ['four']);
  });
});

test('the ledgers of what was handed over stay bounded', async () => {
  await withFile(async file => {
    await writeFile(file, lines(...Array.from({ length: 200 }, (_, i) => ({ type: 'assistant', uuid: `a${i}`, message: { role: 'assistant', content: [
      { type: 'text', text: `reply ${i}` }, { type: 'tool_use', id: `toolu_${i}`, name: 'Bash', input: { command: 'ls' } },
    ] } }))));
    const tail = new JsonlTail(file, parseClaude, { maxLedger: 50 });
    assert.equal((await tail.poll()).messages.length, 200);
    const ledgers = tail as unknown as { seen: Map<string, number>; occurrences: Map<string, number>; stepsSeen: Map<string, true> };
    assert.ok(ledgers.seen.size <= 50 && ledgers.occurrences.size <= 50 && ledgers.stepsSeen.size <= 50);
    assert.ok(ledgers.seen.has('id:assistant:a199'), 'the newest are kept');
  });
});

test('the file read is the file validated: one swapped in while it is checked is refused', {
  skip: process.platform === 'win32' ? 'Windows does not let a file be replaced while it is open' : false,
}, async () => {
  await withFile(async file => {
    await writeFile(file, lines(user('u1', 'mine')));
    await writeFile(`${file}.other`, lines(user('x1', 'from elsewhere')));
    let swap = false;
    const tail = new JsonlTail(file, parseClaude, { validate: async () => { if (swap) await rename(`${file}.other`, file); } });
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['mine']);
    swap = true;
    await assert.rejects(tail.poll(), /changed while it was being opened/);
  });
});

test('a transcript path that is a link is refused, even to a file the check allows', async () => {
  await withFile(async file => {
    await writeFile(`${file}.real`, lines(user('u1', 'behind a link')));
    const linked = await symlink(`${file}.real`, file).then(() => true, () => false); // Windows may not allow links
    if (!linked) return;
    await assert.rejects(new JsonlTail(file, parseClaude).poll(), /is a link/);
  });
});

test('lines over 4 MiB are dropped by default', async () => {
  await withFile(async file => {
    await writeFile(file, lines(user('u1', 'small'), user('u2', 'y'.repeat(5 * 1024 * 1024)), user('u3', 'next')));
    const tail = new JsonlTail(file, parseClaude, { catchUpBytes: 16 * 1024 * 1024, maxBytesPerPoll: 16 * 1024 * 1024 });
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['small', 'next']);
    assert.equal(tail.malformed, 1);
  });
});
