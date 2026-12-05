// Who may spend the manager's AI: every model call is counted against the token that made it (or
// the owner, or the manager's own work), a token has a small budget and one call at a time, and
// the owner always has room left. Fake backends only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LIMITS, LimitError, Limiter, OWNER, SYSTEM } from '../src/manager/ai/limits.ts';
import type { Who } from '../src/manager/ai/limits.ts';
import { assistantSettings } from '../src/manager/ai/settings.ts';
import { ConfigError } from '../src/shared/config.ts';
import type { ChatMessage } from '../src/shared/protocol/index.ts';
import { device, makeHub, session, sid, wait, worker } from './manager-helpers.ts';
import { signIn, socketWorker, startServer } from './manager-server-helpers.ts';
import { until } from './manager-helpers.ts';
import { fakeAi } from './ai-helpers.ts';

const token = (id: string): Who => ({ key: `ai:${id}` });
const S1 = sid(1);

test('a token has an hourly and a daily budget of its own, and the owner has another', () => {
  let now = 1_000_000;
  const limiter = new Limiter({ ...DEFAULT_LIMITS, token: { perHour: 3, perDay: 5 } }, () => now);
  const a = token('a');
  for (let i = 0; i < 3; i++) limiter.enter(a)();
  assert.throws(() => limiter.enter(a), (e: unknown) => e instanceof LimitError && e.status === 429 && /last hour/.test(e.message));
  // Another token, the owner and the manager are not held back by it.
  limiter.enter(token('b'))();
  limiter.enter(OWNER)();
  limiter.enter(SYSTEM)();
  now += 3_600_001;
  limiter.enter(a)();
  limiter.enter(a)();
  assert.throws(() => limiter.enter(a), /last day/);
  now += 24 * 3_600_000;
  limiter.enter(a)();
  assert.deepEqual(limiter.used(a), { hour: 1, day: 1 });
});

test('a token has one call at a time, tokens together never take the owner\'s last place, and a finished call frees its place', () => {
  const limiter = new Limiter({ ...DEFAULT_LIMITS, token: { perHour: 100, perDay: 100 }, concurrent: 3 });
  const first = limiter.enter(token('a'));
  assert.throws(() => limiter.enter(token('a')), /busy/);
  const second = limiter.enter(token('b'));
  assert.throws(() => limiter.enter(token('c')), /busy/, 'two of three places are the most tokens take');
  const owner = limiter.enter(OWNER);
  assert.throws(() => limiter.enter(OWNER), /busy/);
  owner();
  owner();
  limiter.enter(OWNER)();
  first();
  limiter.enter(token('a'))();
  second();
});

test('every call to the model counts: each chunk of a long summary is charged to who asked', async () => {
  const hub = makeHub();
  const w = worker(hub);
  w.hello(device(), [session()]);
  const ai = fakeAi('chunk summary');
  hub.ai.use(ai.assistant, { maxChunkChars: 300, maxMessageChars: 100, minGapMs: 0 }, { ...DEFAULT_LIMITS, token: { perHour: 2, perDay: 50 } });
  const messages: ChatMessage[] = Array.from({ length: 12 }, (_, i) => ({ role: 'user', text: `${i} ${'x'.repeat(150)}` }));
  hub.workerMessage(w.link, { type: 'messages', sessionId: S1, messages });
  await assert.rejects(hub.ai.updateSummary(token('t1'), S1), (e: { status: number }) => e.status === 429);
  assert.equal(ai.calls.length, 2, 'two chunks, then the budget was used up');
  assert.ok(hub.ai.summary(S1)!.coveredMessages > 0, 'what was done is kept');
  assert.equal(hub.ai.limiter.used(token('t1')).hour, 2);
  // The owner is not held back, and goes on from where it stopped.
  await hub.ai.updateSummary(OWNER, S1);
  assert.equal(hub.ai.summary(S1)!.coveredMessages, 12);
  hub.close();
});

test('questions, drafts and the like are counted, and one token cannot starve the owner or another token', async () => {
  const hub = makeHub();
  const w = worker(hub);
  w.hello(device(), [session()]);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ai = fakeAi(async () => { await gate; return 'ok'; });
  hub.ai.use(ai.assistant, {}, { ...DEFAULT_LIMITS, token: { perHour: 3, perDay: 50 } });
  const held = hub.ai.askAll(token('a'), { question: 'one' });
  await assert.rejects(hub.ai.askAll(token('a'), { question: 'two' }), (e: { status: number }) => e.status === 429, 'one at a time');
  const owner = hub.ai.askAll(OWNER, { question: 'owner' });
  release();
  await Promise.all([held, owner]);
  await hub.ai.askAll(token('a'), { question: 'three' });
  await hub.ai.askAll(token('a'), { question: 'four' });
  await assert.rejects(hub.ai.askAll(token('a'), { question: 'five' }), /last hour/);
  await hub.ai.askAll(token('b'), { question: 'another token' });
  await hub.ai.askAll(OWNER, { question: 'the owner' });
  hub.close();
});

test('over HTTP an AI app\'s token runs out while the owner goes on', async () => {
  const s = await startServer();
  try {
    const w = await socketWorker(s.port, device(), [session()]);
    await until(() => s.hub.state().sessions.length === 1);
    const cookie = await signIn(s.base);
    const owner = { cookie, origin: s.base };
    const helper = (await s.api('POST', '/api/access/tokens', { name: 'Helper app' }, false, owner)).json.token as string;
    s.hub.ai.use(fakeAi('fine').assistant, {}, { ...DEFAULT_LIMITS, token: { perHour: 2, perDay: 50 } });
    for (let i = 0; i < 2; i++) assert.equal((await s.api('POST', '/api/ask', { question: 'q' }, helper)).status, 200);
    const refused = await s.api('POST', '/api/ask', { question: 'q' }, helper);
    assert.equal(refused.status, 429);
    assert.match(refused.json.error, /last hour/);
    assert.equal((await s.api('POST', '/api/ask', { question: 'q' }, false, owner)).status, 200);
    w.close();
  } finally { await s.close(); }
});

test('the manager\'s own background work is counted too', async () => {
  const hub = makeHub();
  const ai = fakeAi('x');
  hub.ai.use(ai.assistant, {}, { ...DEFAULT_LIMITS, system: { perHour: 1, perDay: 5 } });
  const background = hub.ai.background()!;
  await background.complete({ system: 's', prompt: 'p', effort: 'low' });
  await assert.rejects(background.complete({ system: 's', prompt: 'p', effort: 'low' }), LimitError);
  assert.equal(ai.calls.length, 1);
  hub.close();
  await wait(1);
});

test('the limits are set in manager.json, checked, and always leave the owner a place', () => {
  const l = assistantSettings({ limits: { tokenPerHour: 5, tokenPerDay: 20, ownerPerDay: 1000, concurrent: 6 } }).limits;
  assert.deepEqual(l.token, { perHour: 5, perDay: 20 });
  assert.equal(l.owner.perDay, 1000);
  assert.equal(l.owner.perHour, DEFAULT_LIMITS.owner.perHour);
  assert.equal(l.concurrent, 6);
  assert.deepEqual(assistantSettings({}).limits, DEFAULT_LIMITS);
  for (const bad of [{ limits: [] }, { limits: { tokenPerHour: -1 } }, { limits: { concurrent: 1 } }, { limits: { nope: 1 } }, { limits: { tokenPerDay: 'many' } }]) {
    assert.throws(() => assistantSettings(bad), ConfigError, JSON.stringify(bad));
  }
});
