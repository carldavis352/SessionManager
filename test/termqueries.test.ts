// Terminal queries in replayed output: snapshots go without them (from the worker and from the
// manager), so a page drawing one again types no answers into the session; and a page knows an
// answer from a key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isQueryReply, withoutQueries } from '../src/shared/termqueries.ts';
import { screenTail } from '../src/worker/sessions/output.ts';
import { SLACK, fastest } from './helpers.ts';
import { TerminalBuffer, replayTail } from '../src/manager/hub/terminal.ts';

const QUERIES = [
  '\x1b[c', '\x1b[0c', '\x1b[>c', '\x1b[>0c', '\x1b[=c', '\x1b[5n', '\x1b[6n', '\x1b[?6n', '\x1b[?2004$p', '\x1b[4$p', '\x1b[>0q', '\x1b[?u',
  '\x1b[14t', '\x1b[18t', '\x1b[21t', '\x1b[x', '\x1b[1x', '\x9b6n', '\x1bP$qm\x1b\x5c', '\x1bP$q"p\x07', '\x1bP+q544e\x1b\x5c', '\x90$qr\x9c',
  '\x1b]10;?\x07', '\x1b]11;?\x1b\x5c', '\x1b]12;?\x07', '\x1b]4;1;?\x07', '\x1b]52;c;?\x07', '\x9d11;?\x9c',
];
/** What draws the screen stays: colours, cursor moves, modes, titles, clearing, a window title push. */
const DRAWING = ['\x1b[1;31m', '\x1b[0m', '\x1b[10;5H', '\x1b[2J', '\x1b[?1049h', '\x1b[?25l', '\x1b]0;title\x07', '\x1b[22;0t', '\x1b[?2004h', '\x1b[3 q', '\x1b]8;;https://example.com\x1b\x5c'];

test('queries are taken out of replayed output; what draws the screen stays', () => {
  for (const q of QUERIES) assert.equal(withoutQueries(`a${q}b`), 'ab', JSON.stringify(q));
  const drawing = DRAWING.join('x');
  assert.equal(withoutQueries(drawing), drawing);
});

test('worker and manager snapshots carry no queries', () => {
  const output = `\x1b[2J\x1b[Hready\x1b[c\x1b[6n\x1bP$qm\x1b\x5c\x1b]11;?\x07 > `;
  assert.equal(screenTail(output), '\x1b[2J\x1b[Hready > ');
  const buffer = new TerminalBuffer();
  buffer.append(output);
  assert.equal(replayTail(buffer), '\x1b[2J\x1b[Hready > ');
});

test('answers to queries are told from keys', () => {
  const replies = ['\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[0n', '\x1b[12;5R', '\x1b[?12;5;1R', '\x1bP1$r0m\x1b\x5c', '\x1bP1+r544e=787465726d\x1b\x5c',
    '\x1b]11;rgb:1616/1818/1d1d\x1b\x5c', '\x1b]4;1;rgb:cd00/0000/0000\x07', '\x1b[?2004;2$y', '\x1b[8;24;80t', '\x1b[?0u', '\x1b[?1;2c\x1b]11;rgb:0/0/0\x07'];
  for (const r of replies) assert.equal(isQueryReply(r), true, JSON.stringify(r));
  const keys = ['a', '\r', '\x1b', '\x1b[A', '\x1bOB', '\x1b[1;5D', '\x1b[15~', '\x1b[Z', '\x03', '\x1b[<0;10;5M', '\x1b[I', 'hello\x1b[c'];
  for (const k of keys) assert.equal(isQueryReply(k), false, JSON.stringify(k));
});

test('the patterns stay fast on output made to defeat them', () => {
  const nasty = `${'\x1b['.repeat(50_000)}${'\x1bP$q'.repeat(20_000)}${'\x1b]4;'.repeat(20_000)}${';'.repeat(100_000)}`;
  assert.ok(fastest(() => {
    withoutQueries(nasty);
    isQueryReply(`\x1b[${';'.repeat(60_000)}`);
  }) < 200 * SLACK);
});
