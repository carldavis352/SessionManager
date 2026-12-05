// The transcript tail must never read a whole large file in one go: it starts near the end and
// reads a bounded amount per poll, so one long conversation cannot freeze every terminal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonlTail, parseClaude } from '../src/shared/transcripts/index.ts';
import type { Batch } from '../src/shared/transcripts/index.ts';

const record = (i: number, pad = 200) => JSON.stringify({ type: 'user', uuid: `u${i}`, message: { role: 'user', content: `message ${i} ${'x'.repeat(pad)}` } }) + '\n';

async function withFile(body: (file: string) => Promise<void>): Promise<void> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sm-tail-')));
  try { await body(join(dir, 't.jsonl')); } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Polls until the tail has caught up, as a worker would (again at once while `more`). */
async function drain(tail: JsonlTail): Promise<{ batches: Batch[]; texts: string[] }> {
  const batches: Batch[] = [];
  do batches.push(await tail.poll()); while (batches.at(-1)!.more && batches.length < 1000);
  return { batches, texts: batches.flatMap(b => b.messages.map(m => m.text.split(' ').slice(0, 2).join(' '))) };
}

test('a large transcript is opened near its end, at a whole line', async () => {
  await withFile(async file => {
    const count = 20_000;
    await writeFile(file, Array.from({ length: count }, (_, i) => record(i)).join(''));
    const tail = new JsonlTail(file, parseClaude, { catchUpBytes: 64 * 1024, maxBytesPerPoll: 1024 * 1024 });
    const first = await tail.poll();
    assert.ok(tail.skipped > 3_000_000, `skipped ${tail.skipped} bytes`);
    assert.ok(first.bytes! <= 64 * 1024, `read ${first.bytes} bytes`);
    assert.equal(first.more, false);
    assert.equal(tail.malformed, 0, 'the cut line was dropped, not parsed');
    const texts = first.messages.map(m => m.text.split(' ')[1]);
    assert.equal(texts.at(-1), String(count - 1), 'up to the last message');
    assert.ok(texts.length > 100 && texts.length < 400, `${texts.length} messages`);
    // Consecutive, with no message cut in half.
    texts.forEach((t, i) => assert.equal(Number(t), Number(texts[0]) + i));
    // Then only what is appended.
    await appendFile(file, record(count));
    assert.deepEqual((await tail.poll()).messages.map(m => m.text.split(' ')[1]), [String(count)]);
  });
});

test('a start that falls exactly on a line boundary keeps that line', async () => {
  await withFile(async file => {
    const one = record(0, 10);
    await writeFile(file, one.repeat(1) + record(1, 10) + record(2, 10));
    const size = one.length + record(1, 10).length + record(2, 10).length;
    // Start just after the first line's newline.
    const tail = new JsonlTail(file, parseClaude, { catchUpBytes: size - one.length });
    assert.deepEqual((await tail.poll()).messages.map(m => m.id), ['u1', 'u2']);
  });
});

test('each poll reads at most maxBytesPerPoll, and says there is more', async () => {
  await withFile(async file => {
    const count = 2_000;
    await writeFile(file, Array.from({ length: count }, (_, i) => record(i)).join(''));
    const budget = 32 * 1024;
    const tail = new JsonlTail(file, parseClaude, { catchUpBytes: 10 * 1024 * 1024, maxBytesPerPoll: budget });
    const { batches, texts } = await drain(tail);
    assert.ok(batches.length > 10, `${batches.length} polls`);
    for (const b of batches) assert.ok(b.bytes! <= budget, `a poll read ${b.bytes} bytes`);
    assert.ok(batches.slice(0, -1).every(b => b.more), 'more until the last');
    assert.equal(batches.at(-1)!.more, false);
    assert.equal(texts.length, count, 'every message once, split lines joined across polls');
    assert.deepEqual(texts.slice(0, 2), ['message 0', 'message 1']);
    assert.equal(tail.malformed, 0);
  });
});

test('a line too long to keep is dropped and the lines after it still read', async () => {
  await withFile(async file => {
    const huge = JSON.stringify({ type: 'user', uuid: 'big', message: { role: 'user', content: 'y'.repeat(300_000) } }) + '\n';
    await writeFile(file, record(1) + huge + record(2));
    const tail = new JsonlTail(file, parseClaude, { maxLineLength: 100_000, maxBytesPerPoll: 64 * 1024 });
    const { texts } = await drain(tail);
    assert.deepEqual(texts, ['message 1', 'message 2']);
    assert.equal(tail.malformed, 1);
  });
});

test('a replaced large file is read again from near its end, without replays', async () => {
  await withFile(async file => {
    await writeFile(file, Array.from({ length: 1000 }, (_, i) => record(i)).join(''));
    const tail = new JsonlTail(file, parseClaude, { catchUpBytes: 16 * 1024 });
    await drain(tail);
    // Rewritten whole and renamed over it (an atomic replace), with one more at the end.
    await writeFile(`${file}.new`, Array.from({ length: 1001 }, (_, i) => record(i)).join(''));
    await rename(`${file}.new`, file);
    const again = await tail.poll();
    assert.equal(again.reset, true);
    assert.ok(again.bytes! <= 16 * 1024);
    assert.deepEqual(again.messages.map(m => m.id), ['u1000']);
  });
});

test('validate runs before every read and can refuse it', async () => {
  await withFile(async file => {
    await writeFile(file, record(1));
    let allowed = true;
    const tail = new JsonlTail(file, parseClaude, { validate: async () => { if (!allowed) throw new Error('moved outside'); } });
    assert.equal((await tail.poll()).messages.length, 1);
    allowed = false;
    await assert.rejects(tail.poll(), /moved outside/);
  });
});

test('limit keeps only the latest messages of a poll', async () => {
  await withFile(async file => {
    await writeFile(file, Array.from({ length: 10 }, (_, i) => record(i, 5)).join(''));
    const batch = await new JsonlTail(file, parseClaude).poll(3);
    assert.deepEqual(batch.messages.map(m => m.id), ['u7', 'u8', 'u9']);
  });
});
