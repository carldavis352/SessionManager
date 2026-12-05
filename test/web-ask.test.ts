// What the page says about the manager's AI: which one is behind summaries and questions, and the
// line under a summary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assistantText, summaryMeta } from '../web/src/logic/ask.ts';

test('the page names the AI behind summaries, or says why there is none', () => {
  assert.equal(assistantText({ available: true, backend: 'api', model: 'claude-opus-5-5' }), 'the Anthropic API, model claude-opus-5-5');
  assert.equal(assistantText({ available: true, backend: 'claude-cli', model: 'claude-opus-5-5' }), 'Claude Code signed in on the manager, model claude-opus-5-5');
  assert.equal(assistantText({ available: false, reason: 'The manager\'s AI is turned off in manager.json.' }), 'The manager\'s AI is turned off in manager.json');
  assert.equal(assistantText({ available: false }), 'The manager has no AI set up');
  assert.match(assistantText(undefined), /not known yet/);
});

test('a summary says when it was made, by what, and what it stands in for', () => {
  const now = Date.parse('2026-10-02T12:00:00Z');
  const s = { sessionId: 'x', text: 'Goal', coveredMessages: 12, updatedAt: '2026-10-02T11:30:00Z', model: 'claude-opus-5-5', olderMessagesRemoved: false };
  assert.equal(summaryMeta(s, now), 'Updated 30m ago by claude-opus-5-5; covers 12 messages');
  assert.match(summaryMeta({ ...s, coveredMessages: 1, olderMessagesRemoved: true, model: undefined }, now), /^Updated 30m ago; covers 1 message; older messages were replaced/);
});
