// The sub-agents Claude and Grok sessions run, listed and read from the files the CLIs keep for them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { providers } from '../src/worker/cli/index.ts';
import { listSubagents, subagentChat } from '../src/worker/subagents.ts';

const lines = (...records: object[]) => records.map(r => JSON.stringify(r)).join('\n') + '\n';

function claudeHome() {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-subagents-')));
  const project = join(home, '.claude', 'projects', 'C--work-example-project');
  const conversation = join(project, 'sess-1.jsonl');
  const folder = join(project, 'sess-1', 'subagents');
  mkdirSync(folder, { recursive: true });
  writeFileSync(conversation, lines({ type: 'user', message: { role: 'user', content: 'Check the build' }, uuid: 'u1', timestamp: '2026-12-04T09:00:00Z' }));
  const side = { isSidechain: true, agentId: 'a1', sessionId: 'sess-1' };
  writeFileSync(join(folder, 'agent-a1.jsonl'), lines(
    { ...side, type: 'user', message: { role: 'user', content: 'Run the unit tests and say what fails.' }, uuid: 's1', timestamp: '2026-12-04T09:01:00Z' },
    { ...side, type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-5-5', content: [
      { type: 'text', text: 'Running them now.' },
      { type: 'tool_use', id: 'toolu_run', name: 'Bash', input: { command: 'npm test -- --reporter dot' } },
    ] }, uuid: 's2', timestamp: '2026-12-04T09:01:05Z' },
    { ...side, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_run', content: '2 failed, 40 passed' }] }, uuid: 's3', timestamp: '2026-12-04T09:02:00Z' },
    { ...side, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Two tests fail: test_drop and test_preview.' }] }, uuid: 's4', timestamp: '2026-12-04T09:02:10Z' },
    { ...side, type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_back', name: 'SubagentHandback', input: { message: 'Report: 2 of 42 fail.' } }] }, uuid: 's5', timestamp: '2026-12-04T09:02:20Z' },
    { ...side, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_back', content: '' }] }, uuid: 's6', timestamp: '2026-12-04T09:02:21Z' },
  ));
  writeFileSync(join(folder, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Running affected test files', toolUseId: 'toolu_agent1', pickedEffortModel: 'claude-sonnet-5-5', finished: true }));
  writeFileSync(join(folder, 'agent-b2.jsonl'), lines({ ...side, agentId: 'b2', type: 'user', message: { role: 'user', content: 'Build the project.' }, uuid: 't1' }));
  writeFileSync(join(folder, 'agent-b2.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Building', finished: false }));
  writeFileSync(join(folder, 'agent-c3.jsonl'), lines({ ...side, agentId: 'c3', type: 'user', message: { role: 'user', content: 'Old one' }, uuid: 'v1' }));
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(join(folder, 'agent-c3.jsonl'), old, old);
  return { home, conversation };
}

test('a Claude session\'s sub-agents are listed from beside its conversation, running or finished', async () => {
  const { home, conversation } = claudeHome();
  try {
    const agents = await listSubagents({ provider: providers.claude, home, transcriptPath: conversation });
    const byId = Object.fromEntries(agents.map(a => [a.id, a]));
    assert.deepEqual(Object.keys(byId).sort(), ['a1', 'b2', 'c3']);
    assert.equal(byId.a1!.description, 'Running affected test files');
    assert.equal(byId.a1!.type, 'general-purpose');
    assert.equal(byId.a1!.model, 'claude-sonnet-5-5');
    assert.equal(byId.a1!.toolUseId, 'toolu_agent1');
    assert.equal(byId.a1!.running, false);
    assert.ok(byId.a1!.endedAt);
    assert.equal(byId.b2!.running, true);
    assert.equal(byId.b2!.endedAt, undefined);
    assert.equal(byId.c3!.running, false);
    await assert.rejects(listSubagents({ provider: providers.claude, home: join(home, 'other'), transcriptPath: conversation }));
    await assert.rejects(listSubagents({ provider: providers.codex, home, transcriptPath: conversation }), /no sub-agents/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a Claude sub-agent\'s conversation is read whole, each step with what it was given and what came back', async () => {
  const { home, conversation } = claudeHome();
  try {
    const source = { provider: providers.claude, home, transcriptPath: conversation };
    const { messages, cut } = await subagentChat(source, 'a1');
    assert.equal(cut, false);
    assert.deepEqual(messages.filter(m => m.text).map(m => [m.role, m.text]), [
      ['user', 'Run the unit tests and say what fails.'],
      ['assistant', 'Running them now.'],
      ['assistant', 'Two tests fail: test_drop and test_preview.'],
      ['assistant', 'Report: 2 of 42 fail.'],
    ]);
    const step = messages.flatMap(m => m.steps ?? [])[0]!;
    assert.equal(step.id, 'toolu_run');
    assert.match(step.input ?? step.title ?? '', /npm test/);
    assert.match(step.output ?? '', /2 failed, 40 passed/);
    assert.equal(step.done, true);
    assert.equal(messages.flatMap(m => m.steps ?? []).length, 1, 'the call and its result are one step');
    await assert.rejects(subagentChat(source, '../sess-1'), /not a sub-agent/);
    await assert.rejects(subagentChat(source, '-rf'), /not a sub-agent/);
    await assert.rejects(subagentChat(source, 'zz'), /not on this device/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a Grok session\'s sub-agents are read from its subagents folder, each a session of its own beside it', async () => {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-subagents-grok-')));
  try {
    const project = join(home, '.grok', 'sessions', 'C%3A%5Cwork%5Cexample-project');
    const parent = join(project, 'parent-1');
    mkdirSync(join(parent, 'subagents', 'child-1'), { recursive: true });
    mkdirSync(join(project, 'child-1'), { recursive: true });
    writeFileSync(join(parent, 'chat_history.jsonl'), lines({ type: 'user', content: 'Review it', id: 'p1' }));
    writeFileSync(join(parent, 'subagents', 'child-1', 'meta.json'), JSON.stringify({
      subagent_id: 'child-1', child_session_id: 'child-1', subagent_type: 'general-purpose', description: 'Read scanner coverage',
      status: 'completed', started_at: '2026-11-03T17:20:10.521184400Z', completed_at: '2026-11-03T17:26:36.599917Z', effective_model_id: 'grok-4.7',
    }));
    writeFileSync(join(project, 'child-1', 'chat_history.jsonl'), lines(
      { type: 'user', content: 'Research what the scanner covers.', id: 'c1', timestamp: '2026-11-03T17:20:11Z' },
      { type: 'assistant', content: 'It covers one chain per run.', id: 'c2', model_id: 'grok-4.7', timestamp: '2026-11-03T17:26:30Z' },
    ));
    const source = { provider: providers.grok, home, transcriptPath: join(parent, 'chat_history.jsonl') };
    assert.deepEqual(await listSubagents(source), [{
      id: 'child-1', type: 'general-purpose', description: 'Read scanner coverage', model: 'grok-4.7', running: false,
      startedAt: '2026-11-03T17:20:10.521Z', endedAt: '2026-11-03T17:26:36.599Z',
    }]);
    assert.deepEqual((await subagentChat(source, 'child-1')).messages.map(m => [m.role, m.text]), [
      ['user', 'Research what the scanner covers.'],
      ['assistant', 'It covers one chain per run.'],
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
