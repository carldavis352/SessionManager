// The web app's pure parts: patches to the state, keys for a question's choices, replies not seen
// yet, the top bar's folding, the keyed list updates (on tiny fake nodes), and the chat's pieces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage, DashboardState, SessionInfo, StepLine } from '../src/shared/protocol/index.ts';
import { applyPatch, emptyState } from '../web/src/logic/patch.ts';
import { chooseKeys, keyData, yesNoKeys } from '../web/src/logic/keys.ts';
import { isUnread, markSeen, readRecord } from '../web/src/logic/unread.ts';
import { foldTopbar } from '../web/src/logic/fold.ts';
import type { ListNode } from '../web/src/lib/keyed.ts';
import { arrange } from '../web/src/lib/keyed.ts';
import { foldSummary, messageParts, placeSteps } from '../web/src/logic/chatparts.ts';
import { tmuxNotOpen } from '../web/src/logic/sessions.ts';
import { isOverseerSession, runBy, runsText } from '../web/src/logic/runs.ts';
import { nextStatusChange, statusOf } from '../web/src/logic/sessions.ts';

const session = (id: string, more: Partial<SessionInfo> = {}): SessionInfo => ({
  id, deviceId: 'laptop', provider: 'claude', cwd: '/home/alex/example-project', status: 'running', createdAt: '2026-01-01T00:00:00Z', startedBy: 'dashboard', ...more,
});

test('a patch replaces changed sessions, adds new ones, drops gone ones and sets or unsets parts', () => {
  const state: DashboardState = { ...emptyState(), sessions: [session('a'), session('b'), session('c')], pinned: ['a'], artifacts: 3 };
  const { state: next, changed } = applyPatch(state, {
    type: 'patch', sessions: [session('b', { name: 'renamed' }), session('d')], removed: ['c'], set: { pinned: ['b'] }, unset: ['artifacts'],
  });
  assert.deepEqual(next.sessions.map(s => s.id), ['a', 'b', 'd']);
  assert.equal(next.sessions[1]!.name, 'renamed');
  assert.deepEqual(next.pinned, ['b']);
  assert.equal('artifacts' in next, false);
  assert.deepEqual([...changed.sessions], ['b', 'd']);
  assert.deepEqual([...changed.removed], ['c']);
  assert.deepEqual([...changed.parts].sort(), ['artifacts', 'pinned']);
  // The state it was given is left as it was.
  assert.deepEqual(state.sessions.map(s => s.id), ['a', 'b', 'c']);
  assert.equal(state.artifacts, 3);
});

test('a session both changed and removed in one patch is gone', () => {
  const { state, changed } = applyPatch({ ...emptyState(), sessions: [session('a')] }, { type: 'patch', sessions: [session('a'), session('x')], removed: ['a', 'x'], set: {}, unset: [] });
  assert.deepEqual(state.sessions, []);
  assert.equal(changed.sessions.size, 0);
});

test('a numbered choice is made with the arrows from the one marked, then Enter', () => {
  const options = [{ n: 1, label: 'Yes', chosen: true }, { n: 2, label: 'Yes, and allow', chosen: false }, { n: 3, label: 'No', chosen: false }];
  assert.deepEqual(chooseKeys(options[0]!, options, false), ['\r']);
  assert.deepEqual(chooseKeys(options[2]!, options, false), ['\x1b[B', '\x1b[B', '\r']);
  // A full-screen program that switched the arrows to their application form.
  assert.deepEqual(chooseKeys(options[1]!, options, true), ['\x1bOB', '\r']);
  const fromLast = options.map(o => ({ ...o, chosen: o.n === 3 }));
  assert.deepEqual(chooseKeys(fromLast[0]!, fromLast, false), ['\x1b[A', '\x1b[A', '\r']);
  // None marked: its number.
  const unmarked = options.map(o => ({ ...o, chosen: false }));
  assert.deepEqual(chooseKeys(unmarked[1]!, unmarked, false), ['2']);
  assert.deepEqual(yesNoKeys(true), ['y', '\r']);
  assert.deepEqual([keyData('esc', false), keyData('enter', false), keyData('shift-tab', false), keyData('up', false)], ['\x1b', '\r', '\x1b[Z', '\x1b[A']);
});

test('a reply is new until its session is opened here; terminals and older replies never are', () => {
  const record = readRecord(null, '2026-03-01T00:00:00Z');
  const before = session('a', { lastMessageAt: '2026-02-01T00:00:00Z' });
  const after = session('b', { lastMessageAt: '2026-03-02T00:00:00Z' });
  assert.equal(isUnread(before, record, null), false);
  assert.equal(isUnread(after, record, null), true);
  assert.equal(isUnread(after, record, 'b'), false, 'the one open');
  assert.equal(isUnread(session('t', { provider: 'tmux', lastMessageAt: '2026-03-02T00:00:00Z' }), record, null), false);
  const seen = markSeen(record, after, ['a', 'b']);
  assert.equal(isUnread(after, seen, null), false);
  assert.equal(markSeen(seen, after, ['a', 'b']), seen, 'nothing to save');
  const later = { ...after, lastMessageAt: '2026-03-03T00:00:00Z' };
  assert.equal(isUnread(later, seen, null), true);
  // Sessions no longer listed are forgotten.
  const pruned = markSeen({ since: record.since, seen: { gone: '2026-03-01T00:00:00Z' } }, after, ['b']);
  assert.deepEqual(Object.keys(pruned.seen), ['b']);
  assert.deepEqual(readRecord(JSON.stringify(pruned), 'now'), pruned);
  assert.equal(readRecord('{"since": 5}', 'now').since, 'now');
});

test('the top bar folds the least used buttons first, then the name', () => {
  const buttons = [
    { id: 'models', width: 70, order: 4 }, { id: 'ask', width: 50, order: 0 }, { id: 'access', width: 70, order: 2 }, { id: 'skills', width: 60, order: 1 },
  ];
  const base = { fixed: 500, brand: 140, more: 50, buttons };
  assert.deepEqual(foldTopbar({ ...base, available: 900 }), { folded: [], hideBrand: false });
  // 890 wanted: folding Ask (50) adds ⋯ (50), so Skills goes too.
  assert.deepEqual(foldTopbar({ ...base, available: 860 }), { folded: ['ask', 'skills'], hideBrand: false });
  assert.deepEqual(foldTopbar({ ...base, available: 600 }), { folded: ['ask', 'skills', 'access', 'models'], hideBrand: true });
});

class FakeNode implements ListNode {
  name: string;
  parent?: FakeNode;
  kids: FakeNode[] = [];
  constructor(name: string) { this.name = name; }
  get firstChild(): FakeNode | null { return this.kids[0] ?? null; }
  get nextSibling(): FakeNode | null {
    const at = this.parent ? this.parent.kids.indexOf(this) : -1;
    return at >= 0 ? this.parent!.kids[at + 1] ?? null : null;
  }
  insertBefore(node: ListNode, before: ListNode | null) {
    const n = node as FakeNode;
    if (n.parent) n.parent.kids.splice(n.parent.kids.indexOf(n), 1);
    n.parent = this;
    const at = before ? this.kids.indexOf(before as FakeNode) : this.kids.length;
    this.kids.splice(at, 0, n);
  }
  removeChild(node: ListNode) {
    const n = node as FakeNode;
    this.kids.splice(this.kids.indexOf(n), 1);
    n.parent = undefined;
  }
}

test('keyed updates move only what is out of place and keep the rest', () => {
  const list = new FakeNode('list');
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(n => new FakeNode(n)) as [FakeNode, FakeNode, FakeNode, FakeNode];
  assert.equal(arrange(list, [a, b, c]), 3);
  assert.equal(arrange(list, [a, b, c]), 0, 'nothing changed, nothing touched');
  assert.equal(arrange(list, [a, b, c, d]), 1, 'appending moves nothing else');
  assert.equal(arrange(list, [a, c, d]), 0, 'removing one moves nothing');
  assert.deepEqual(list.kids.map(k => k.name), ['a', 'c', 'd']);
  arrange(list, [d, a, c]);
  assert.deepEqual(list.kids.map(k => k.name), ['d', 'a', 'c']);
  arrange(list, []);
  assert.deepEqual(list.kids, []);
});

test('a message is cut into its words and code blocks', () => {
  assert.deepEqual(messageParts('Here:\n```ts\nconst a = 1;\n```\nand ~~~\nopen block'), [
    { text: 'Here:' }, { code: 'const a = 1;', lang: 'ts' }, { text: 'and ~~~\nopen block' },
  ]);
  assert.deepEqual(messageParts('~~~\nleft open'), [{ code: 'left open', lang: '' }]);
});

test('steps go after the message they followed, and fold into one line', () => {
  const messages: ChatMessage[] = [{ role: 'user', text: 'go', seq: 1 }, { role: 'assistant', text: 'done', seq: 4 }];
  const step = (id: string, afterSeq: number, more: Partial<StepLine> = {}): StepLine => ({ id, afterSeq, ...more });
  const folds = placeSteps(messages, [step('s0', 0), step('s1', 1), step('s2', 3), step('s3', 9)]);
  assert.deepEqual([...folds.entries()].map(([at, s]) => [at, s.map(x => x.id)]), [[-1, ['s0']], [0, ['s1', 's2']], [1, ['s3']]]);
  const line = foldSummary([
    step('a', 1, { kind: 'command' }), step('b', 1, { kind: 'command' }), step('c', 1, { kind: 'read', title: 'src/app.ts' }),
    step('d', 1, { kind: 'edit', title: 'a.ts', added: 3, removed: 1 }), step('e', 1, { kind: 'edit', title: 'b.ts', added: 2, failed: true }),
  ]);
  assert.deepEqual(line, ['Ran 2 commands', ', ', 'read ', { file: 'app.ts' }, ', ', 'edited 2 files', { added: 5 }, { removed: 1 }, { failed: 1 }]);
});

test('a session is Working while its output is recent, then Idle at a time the page can wait for', () => {
  const now = Date.parse('2026-01-01T00:10:00Z');
  const busy = session('a', { lastActivityAt: '2026-01-01T00:09:58Z' });
  assert.deepEqual(statusOf(busy, true, now), ['working', 'Working']);
  assert.deepEqual(statusOf(busy, true, now + 7_000), ['idle', 'Idle']);
  assert.deepEqual(statusOf({ ...busy, asking: 'an approval' }, true, now), ['asking', 'Needs you']);
  assert.deepEqual(statusOf(busy, false, now), ['offline', 'Device offline']);
  assert.equal(nextStatusChange([busy, session('b')], now), Date.parse('2026-01-01T00:10:06Z'));
  assert.equal(nextStatusChange([busy], now + 7_000), undefined);
});

test('a device\'s tmux sessions are listed under it until they are open in the app there', () => {
  const list = [{ name: 'build', windows: 2, attached: false }, { name: 'logs', windows: 1, attached: true }];
  const sessions = [
    { deviceId: 'pi-kitchen', provider: 'tmux' as const, providerSessionId: 'logs' },
    { deviceId: 'laptop', provider: 'tmux' as const, providerSessionId: 'build' },
    { deviceId: 'pi-kitchen', provider: 'claude' as const, providerSessionId: 'build' },
  ];
  assert.deepEqual(tmuxNotOpen(list, sessions, 'pi-kitchen').map(t => t.name), ['build']);
});

test('what a session runs: the sessions it started or runs tasks through, and its tasks, open ones first', () => {
  const s = (id: string) => ({ id, deviceId: 'd', provider: 'claude', cwd: '/w', status: 'running', createdAt: '', startedBy: 'x' }) as SessionInfo;
  const t = (id: number, over: Record<string, unknown>) => ({ id, sessionIds: [] as string[], status: 'todo', updatedAt: '2026-12-01T00:00:00Z', ...over }) as never;
  const runs = runBy('ov', { a: { from: 'ov' }, b: { from: 'other' } }, [s('ov'), s('a'), s('b'), s('c')],
    [t(1, { status: 'done', overseer: 'ov', updatedAt: '2026-12-03T00:00:00Z' }), t(2, { sessionIds: ['c'], overseer: 'ov' }), t(3, { sessionIds: ['b'] })]);
  assert.deepEqual(runs.sessions.map(x => x.id), ['a', 'c']);
  assert.deepEqual(runs.tasks.map(x => (x as { id: number }).id), [2, 1]);
  assert.equal(runsText(2, 1), '2 tasks and 1 session');
  assert.equal(runsText(0, 3), '3 sessions');
  assert.equal(isOverseerSession({ deviceId: 'd', cwd: '/w' }, { deviceId: 'd', folder: '/w' } as never), true);
  assert.equal(isOverseerSession({ deviceId: 'd', cwd: '/w' }, undefined), false);
});
