// Moving work to another device: the matching folder there, and the prompt the new session starts
// with (the summary, the last messages and the note).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionInfo } from '../src/shared/protocol/index.ts';
import { promptTitle } from '../src/shared/transcripts/text.ts';
import { handoffPrompt, matchingFolder } from '../src/manager/text/handoff.ts';
import { sid } from './manager-helpers.ts';

test('the matching folder is the same path under the other device\'s approved folder', () => {
  // Windows to Linux and back, whatever the slashes and letter case.
  assert.equal(matchingFolder('C:\\projects\\app\\api', ['C:/projects'], ['/home/alex/projects']), '/home/alex/projects/app/api');
  assert.equal(matchingFolder('c:/Projects/app', ['C:/projects'], ['/home/alex/projects']), '/home/alex/projects/app');
  assert.equal(matchingFolder('/home/alex/projects/app', ['/home/alex/projects'], ['C:/projects']), 'C:/projects/app');
  assert.equal(matchingFolder('/home/alex/projects', ['/home/alex/projects/'], ['C:\\projects\\']), 'C:\\projects');
  // Several approved folders: the one with the same name wins; the deepest source folder is the one it is under.
  assert.equal(matchingFolder('/srv/work/projects/app', ['/srv/work', '/srv/work/projects'], ['/data/notes', '/data/projects']), '/data/projects/app');
  // A sole approved folder is the obvious place even under another name.
  assert.equal(matchingFolder('/home/alex/code/app', ['/home/alex/code'], ['C:/projects']), 'C:/projects/app');
});

test('no folder is guessed when there is no obvious match', () => {
  assert.equal(matchingFolder('/tmp/elsewhere', ['/home/alex/projects'], ['C:/projects']), undefined);
  assert.equal(matchingFolder('/home/alex/code/app', ['/home/alex/code'], ['C:/projects', 'D:/work']), undefined);
  // Linux paths differ by case.
  assert.equal(matchingFolder('/home/alex/Projects/app', ['/home/alex/projects'], ['C:/projects']), undefined);
  assert.equal(matchingFolder('/home/alex/projects-old/app', ['/home/alex/projects'], ['C:/projects']), undefined);
});

const session: SessionInfo = {
  id: sid(1), deviceId: 'dev-1', provider: 'claude', cwd: 'C:/projects/app', title: 'Fix the login bug',
  status: 'running', createdAt: '2026-10-04T10:00:00Z', startedBy: 'dashboard',
};

test('the handoff prompt carries the summary, the last messages and the note, and titles the new session', () => {
  const messages = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, text: `message ${i}` }));
  const prompt = handoffPrompt({ session, from: 'laptop', sameDevice: false, summary: 'Goal\nFix login.', messages, note: 'Tests first.' });
  assert.equal(promptTitle(prompt), 'Continue from laptop: Fix the login bug');
  assert.match(prompt, /on laptop, in C:\/projects\/app/);
  assert.match(prompt, /Note from whoever moved it:\nTests first\./);
  assert.match(prompt, /Summary of that session:\nGoal\nFix login\./);
  // With a summary only the last few messages are quoted, oldest first.
  assert.doesNotMatch(prompt, /message 3\b/);
  assert.ok(prompt.indexOf('[user] message 8') < prompt.indexOf('[assistant] message 9'));
  assert.match(prompt, /did not commit and push is not on this machine/);
});

test('without a summary the recent conversation stands in, shortened to fit', () => {
  const messages = [{ role: 'user' as const, text: 'start' }, { role: 'assistant' as const, text: 'x'.repeat(10_000) }];
  const prompt = handoffPrompt({ session: { ...session, title: undefined }, from: 'laptop', sameDevice: true, messages });
  assert.match(prompt, /^Continue from laptop: app\n/);
  assert.doesNotMatch(prompt, /Summary of that session/);
  assert.match(prompt, /\[user\] start/);
  assert.match(prompt, /… shortened\]/);
  assert.ok(prompt.length < 6_000);
  // Same machine: its files are all here.
  assert.doesNotMatch(prompt, /not on this machine/);
});
