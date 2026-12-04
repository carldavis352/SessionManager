import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findHits, loadDenylist, parseDenylist } from '../scripts/check-private.ts';
import { checkCommitMessage } from '../scripts/check-commit-msg.ts';

const md = `# notes
<!-- denylist:start -->
my-laptop
# a comment
 10.1.2.3
<!-- denylist:end -->
not-listed`;

test('parseDenylist reads only the marked block, skipping comments and blanks', () => {
  assert.deepEqual(parseDenylist(md), ['my-laptop', '10.1.2.3']);
  assert.deepEqual(parseDenylist('no markers here'), []);
});

test('loadDenylist merges the local file and the environment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-check-'));
  writeFileSync(join(dir, 'CLAUDE.local.md'), md);
  const list = loadDenylist({ SM_PRIVATE_DENYLIST: 'other-host\nmy-laptop\n' }, dir);
  assert.deepEqual(list.sort(), ['10.1.2.3', 'my-laptop', 'other-host']);
  assert.deepEqual(loadDenylist({}, mkdtempSync(join(tmpdir(), 'sm-empty-'))), []);
});

test('findHits is case-insensitive and reports line numbers', () => {
  const hits = findHits('ok\nssh MY-LAPTOP now\nfine', ['my-laptop'], 'file.md');
  assert.deepEqual(hits, [{ where: 'file.md', line: 2, entry: 'my-laptop' }]);
  assert.deepEqual(findHits('nothing', ['my-laptop'], 'x'), []);
});

test('commit messages must be conventional', () => {
  assert.deepEqual(checkCommitMessage('feat(worker): start sessions in a PTY\n\nBody.'), []);
  assert.deepEqual(checkCommitMessage('fix!: drop the old token format'), []);
  assert.deepEqual(checkCommitMessage('Merge branch \'x\' into main'), []);
  assert.equal(checkCommitMessage('Added stuff').length, 1);
  assert.equal(checkCommitMessage('feature: wrong type').length, 1);
});

test('commit messages may not link to AI conversations', () => {
  const msg = 'chore: setup\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nClaude-Session: https://claude.ai/code/session_abc';
  assert.equal(checkCommitMessage(msg).length, 1);
  assert.deepEqual(checkCommitMessage('chore: setup\n\nCo-Authored-By: Claude <noreply@anthropic.com>'), []);
});
