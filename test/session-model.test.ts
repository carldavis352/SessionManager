// A session goes on with the model and effort it last ran with (changed in its terminal with /model
// or /effort), and the owner can choose others for it from its page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionInfo } from '../src/shared/protocol/index.ts';
import { parseClaude } from '../src/shared/transcripts/index.ts';
import { chooseModel, runningChoice } from '../src/worker/sessions/launch.ts';
import { device, session, sid, until } from './manager-helpers.ts';
import { DASHBOARD_TOKEN, socketWorker, startServer } from './manager-server-helpers.ts';

test('a session resumes with what its conversation last ran with, else what it was started with', () => {
  assert.deepEqual(runningChoice({ model: 'opus', effort: 'xhigh' }), { model: 'opus', effort: 'xhigh' });
  assert.deepEqual(runningChoice({ model: 'opus', effort: 'xhigh', ran: { model: 'claude-fable-5-2', effort: 'medium' } }), { model: 'claude-fable-5-2', effort: 'medium' });
  // Only the effort changed (as /effort does): the model is still the one it was started with.
  assert.deepEqual(runningChoice({ model: 'opus', effort: 'xhigh', ran: { effort: 'low' } }), { model: 'opus', effort: 'low' });
  // Started with the CLI's own default: what it ran with is kept from then on.
  assert.deepEqual(runningChoice({ ran: { model: 'gpt-5-codex', effort: 'high' } }), { model: 'gpt-5-codex', effort: 'high' });
  // A name from the conversation that is no single word the CLI takes is not passed on.
  assert.deepEqual(runningChoice({ model: 'opus', ran: { model: '--dangerously-skip-permissions' } }), { model: 'opus' });
  assert.deepEqual(runningChoice({ model: 'opus', ran: { model: 'two words' } }), { model: 'opus' });
  assert.deepEqual(runningChoice({}), {});
});

test('the owner\'s choice replaces what it was started and last ran with', () => {
  const info = { model: 'opus', effort: 'xhigh', ran: { model: 'claude-opus-5-5', effort: 'xhigh' } } as SessionInfo;
  chooseModel(info, { model: 'sonnet', effort: 'medium' });
  assert.deepEqual([info.model, info.effort, info.ran], ['sonnet', 'medium', undefined]);
  assert.deepEqual(runningChoice(info), { model: 'sonnet', effort: 'medium' });
  // Nothing chosen: its CLI's own default.
  chooseModel(info, {});
  assert.deepEqual(runningChoice(info), {});
  assert.throws(() => chooseModel(info, { model: '-x' }), /not a model name/);
  assert.throws(() => chooseModel(info, { effort: 'very much' }), /not an effort level/);
});

test('/effort typed in Claude Code\'s terminal is read from its conversation', () => {
  const record = { type: 'user', message: { role: 'user', content: '<local-command-stdout>Set effort level to xhigh (saved as your default for new sessions): Deeper reasoning</local-command-stdout>' } };
  assert.deepEqual(parseClaude(record)?.ran, { effort: 'xhigh' });
  assert.equal(parseClaude(record)?.text, '');
  // Not from what someone typed.
  const typed = { type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: '<local-command-stdout>Set effort level to low' }] } };
  assert.deepEqual(parseClaude(typed)?.ran, { model: 'claude-opus-5-5' });
});

test('restarting or resuming with a model and effort: the owner\'s, checked, and only where the app can', async () => {
  const s = await startServer();
  try {
    const running = session({ id: sid(1) });
    const stopped = session({ id: sid(2), status: 'exited', providerSessionId: 'p-2', transcriptPath: '/t.jsonl' });
    const w = await socketWorker(s.port, device({ switchModel: true, chooseModel: true }), [running, stopped],
      m => (m.type === 'resume' ? { session: { ...(m.session as SessionInfo), status: 'running' } } : m.type === 'stop' ? {} : undefined));
    await until(() => s.hub.ctx.online('dev-1'));
    const resumes = () => w.received.filter((m: any) => m.type === 'resume') as any[];

    // From a stopped session: resumed with the choice.
    let res = await s.api('POST', `/api/sessions/${sid(2)}/resume`, { model: 'sonnet', effort: 'medium' });
    assert.equal(res.status, 200, res.text);
    await until(() => resumes().length === 1);
    assert.deepEqual(resumes()[0].choice, { model: 'sonnet', effort: 'medium' });
    // Without one: none sent, so it goes on with what it ran with.
    res = await s.api('POST', `/api/sessions/${sid(2)}/resume`, {});
    assert.equal(res.status, 200, res.text);
    await until(() => resumes().length === 2);
    assert.equal(resumes()[1].choice, undefined);

    // Not a model name: refused before anything stops.
    res = await s.api('POST', `/api/sessions/${sid(1)}/restart`, { model: '--bad' });
    assert.equal(res.status, 400);
    assert.equal(w.received.filter((m: any) => m.type === 'stop').length, 0);

    // An AI app may restart a session, but not choose its model.
    const ai = s.hub.ctx.tokens.issue('ai', 'Claude Desktop on laptop').token;
    res = await s.api('POST', `/api/sessions/${sid(1)}/restart`, { model: 'opus' }, ai);
    assert.equal(res.status, 403);

    // A computer whose app cannot: said so.
    const old = await socketWorker(s.port, device({ id: 'dev-2', name: 'laptop' }), [session({ id: sid(3), deviceId: 'dev-2', status: 'exited' })]);
    await until(() => s.hub.ctx.online('dev-2'));
    res = await s.api('POST', `/api/sessions/${sid(3)}/resume`, { model: 'opus' }, DASHBOARD_TOKEN);
    assert.equal(res.status, 409);
    assert.match(res.json.error, /needs an update/);
    old.close();
    w.close();
  } finally {
    await s.close();
  }
});
