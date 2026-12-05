// What Models says about how agy's conversations are read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readerText } from '../web/src/logic/readers.ts';

test('nothing is said while the app\'s own way still reads them', () => {
  assert.equal(readerText(undefined), '');
  assert.equal(readerText({}), '');
});

test('it says when the way is being worked out, cannot be found, or was found', () => {
  assert.match(readerText({ working: true }), /working out how to read them/);
  const problem = readerText({ problem: 'Its files changed shape.', problemAt: '2026-12-04T09:00:00Z' });
  assert.match(problem, /^Its conversations cannot be read since .+: Its files changed shape\. Its terminal works as usual\.$/);
  assert.match(readerText({ problem: 'No map fits.' }), /^Its conversations cannot be read: No map fits\./);
  const learned = readerText({ learnedAt: '2026-12-01T10:00:00Z', by: 'claude', cliVersion: '1.4.2' });
  assert.match(learned, /^Its conversations are read the way Claude worked out on .+, for agy 1\.4\.2, after Antigravity changed how it keeps them\.$/);
  assert.match(readerText({ learnedAt: '2026-12-01T10:00:00Z', by: 'search' }), /the way the manager worked out/);
});
