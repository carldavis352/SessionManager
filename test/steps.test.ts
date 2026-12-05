import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatMessage } from '../src/shared/protocol/index.ts';
import { JsonlTail, addBatch, describeCall, parseClaude, parseCodex, parseGrok, shorten } from '../src/shared/transcripts/index.ts';

const lines = (...records: unknown[]) => records.map(r => JSON.stringify(r)).join('\n') + '\n';

test('Claude: the tools it called come with the words before them, and their results fill them in', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sm-steps-')));
  try {
    const file = join(dir, 't.jsonl');
    await writeFile(file, lines(
      { type: 'user', uuid: 'u1', timestamp: '2026-11-03T10:00:00Z', message: { role: 'user', content: 'Fix the README' } },
      { type: 'assistant', uuid: 'a1', timestamp: '2026-11-03T10:00:01Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Looking first.' }] } },
      { type: 'assistant', uuid: 'a2', timestamp: '2026-11-03T10:00:02Z', message: { role: 'assistant', content: [
        { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'git status --short', description: 'Show what changed' } },
        { type: 'tool_use', id: 'toolu_2', name: 'Read', input: { file_path: '/repo/README.md' } },
      ] } },
      { type: 'user', uuid: 'r1', timestamp: '2026-11-03T10:00:03Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'fatal: not a git repository', is_error: true }] } },
    ));
    const tail = new JsonlTail(file, parseClaude);
    const first = await tail.poll();
    assert.deepEqual(first.messages.map(m => [m.role, m.text, m.id]), [['user', 'Fix the README', 'u1'], ['assistant', 'Looking first.', 'a1']]);
    assert.equal(first.steps, undefined);
    const steps = first.messages[1]!.steps!;
    assert.deepEqual(steps.map(s => [s.id, s.kind, s.title, !!s.done, !!s.failed]), [
      ['toolu_1', 'command', 'Show what changed', false, false],
      ['toolu_2', 'read', '/repo/README.md', false, false],
      ['toolu_1', undefined, undefined, true, true],
    ]);
    assert.equal(steps[0]!.input, 'git status --short');
    assert.equal(steps[2]!.output, 'fatal: not a git repository');

    // A later result, with no message before it in that read: it goes before the next message.
    await appendFile(file, lines(
      { type: 'user', uuid: 'r2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: '# Title' }] }] },
        toolUseResult: { type: 'text' } },
      { type: 'assistant', uuid: 'a3', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_3', name: 'Edit', input: { file_path: '/repo/README.md', old_string: 'a\nb', new_string: 'c' } }] } },
      { type: 'user', uuid: 'r3', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_3', content: 'done' }] },
        toolUseResult: { structuredPatch: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 2, lines: [' top', '-a', '-b', '+c'] }] } },
    ));
    const second = await tail.poll();
    assert.deepEqual(second.messages, []);
    assert.deepEqual(second.steps!.map(s => [s.id, !!s.done]), [['toolu_2', true], ['toolu_3', false], ['toolu_3', true]]);
    const edit = second.steps![1]!;
    assert.deepEqual([edit.kind, edit.title, edit.added, edit.removed, edit.input], ['edit', '/repo/README.md', 1, 2, '-a\n-b\n+c']);
    const edited = second.steps![2]!;
    assert.deepEqual([edited.added, edited.removed], [1, 2]);
    assert.equal(edited.output, '@@ -1,3 +1,2 @@\n top\n-a\n-b\n+c', 'the change as Claude Code worked it out, with the lines around it');

    // Read again from the start (the file cut short): nothing is handed over twice.
    await writeFile(file, lines({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'Fix the README' } }));
    const again = await tail.poll();
    assert.deepEqual([again.messages.length, again.steps, again.reset], [0, undefined, true]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a notice Claude Code put in a user turn is not shown, but a result beside it is', () => {
  const parsed = parseClaude({ type: 'user', uuid: 'x', message: { role: 'user', content: [
    { type: 'text', text: '<system-reminder>hello</system-reminder>' }, { type: 'tool_result', tool_use_id: 't9', content: 'ok' },
  ] } });
  assert.equal(parsed!.text, '');
  assert.deepEqual(parsed!.steps!.map(s => s.id), ['t9']);
});

test('Codex: the commands in its scripts, patches as changes to files, and outputs', () => {
  const call = parseCodex({ type: 'response_item', timestamp: 't', payload: {
    type: 'custom_tool_call', call_id: 'call_1', name: 'exec',
    input: 'const r = await tools.exec_command({cmd:"git fetch origin","workdir":"C:\\\\x"});\ntext(await tools.exec_command({ cmd: \'npm test\' }));',
  } })!;
  assert.deepEqual([call.text, call.steps![0]!.kind, call.steps![0]!.title], ['', 'command', 'git fetch origin (and 1 more)']);
  const out = parseCodex({ type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'call_1', output: [{ type: 'input_text', text: 'Script completed\nOutput: ok' }] } })!;
  assert.deepEqual([out.steps![0]!.id, out.steps![0]!.done, out.steps![0]!.failed, out.steps![0]!.output], ['call_1', true, undefined, 'Script completed\nOutput: ok']);
  const older = parseCodex({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'c2', output: JSON.stringify({ output: 'boom', metadata: { exit_code: 2 } }) } })!;
  assert.deepEqual([older.steps![0]!.failed, older.steps![0]!.output], [true, 'boom']);
  const shell = parseCodex({ type: 'response_item', payload: { type: 'function_call', call_id: 'c2', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'ls'] }) } })!;
  assert.deepEqual([shell.steps![0]!.kind, shell.steps![0]!.title], ['command', 'bash -lc ls']);
  const patch = parseCodex({ type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'c3', name: 'apply_patch',
    input: '*** Begin Patch\n*** Update File: src/app.ts\n@@\n-old\n+new\n+more\n*** End Patch' } })!;
  assert.deepEqual([patch.steps![0]!.kind, patch.steps![0]!.title, patch.steps![0]!.added, patch.steps![0]!.removed], ['edit', 'src/app.ts', 2, 1]);
  const search = parseCodex({ type: 'response_item', payload: { type: 'web_search_call', id: 'ws1', action: { query: 'node 24 sqlite' } } })!;
  assert.deepEqual([search.steps![0]!.kind, search.steps![0]!.done], ['web', true]);
  assert.equal(parseCodex({ type: 'response_item', payload: { type: 'reasoning', id: 'rs_1', summary: [] } }), null);
});

test('Grok: its tool calls go with its words, and a tool_result record fills one in', () => {
  const said = parseGrok({ type: 'assistant', content: 'Reading it.', tool_calls: [
    { id: 'call-a-0', name: 'read_file', arguments: JSON.stringify({ target_file: '/x/notes.md' }) },
    { id: 'call-a-1', name: 'run_terminal_cmd', arguments: JSON.stringify({ command: 'npm test' }) },
  ] })!;
  assert.equal(said.text, 'Reading it.');
  assert.deepEqual(said.steps!.map(s => [s.kind, s.title]), [['read', '/x/notes.md'], ['command', 'npm test']]);
  const result = parseGrok({ type: 'tool_result', tool_call_id: 'call-a-1', content: 'Error: 3 tests failed' })!;
  assert.deepEqual([result.role, result.text, result.steps![0]!.failed], ['assistant', '', true]);
});

test('each tool gets a line of its own', () => {
  assert.deepEqual(describeCall('Grep', { pattern: 'TODO', path: 'src' }).title, 'TODO in src');
  assert.deepEqual([describeCall('WebSearch', { query: 'node 24' }).kind, describeCall('WebFetch', { url: 'https://example.com/c' }).title], ['web', 'https://example.com/c']);
  assert.deepEqual(describeCall('mcp__claude-in-chrome__navigate', { url: 'http://x', tabId: 1 }).title, 'claude-in-chrome: navigate (http://x)');
  assert.equal(describeCall('Task', { description: 'Find the tests' }).kind, 'agent');
  assert.equal(describeCall('Write', { file_path: '/a/b.txt', content: 'one\ntwo' }).added, 2);
  assert.equal(describeCall('ToolSearch', { query: 'select:Read' }).title, 'Loaded tools');
  assert.match(describeCall('Bash', { command: 'curl -H "Authorization: Bearer ' + 'sk-abcdef123456"' }).input!, /\[REDACTED\]/);
  assert.doesNotMatch(describeCall('Bash', { command: 'curl -H "Authorization: Bearer ' + 'sk-abcdef123456"' }).input!, /sk-abcdef/);
  assert.match(shorten('x'.repeat(5000), 1000), /^x{600}\n… 4,000 characters left out …\nx{400}$/);
});

test('what a worker keeps to resend: a batch\'s first steps join the message before, older messages lose theirs', () => {
  const history: ChatMessage[] = [{ role: 'user', text: 'a' }];
  addBatch(history, { messages: [{ role: 'assistant', text: 'b', steps: [{ id: 's2' }] }], reset: false, steps: [{ id: 's1' }] }, 10, 1);
  assert.deepEqual(history.map(m => [m.text, m.steps?.map(s => s.id)]), [['a', undefined], ['b', ['s2']]]);
  addBatch(history, { messages: [], reset: false, steps: [{ id: 's3' }] }, 10, 1);
  assert.deepEqual(history.at(-1)!.steps!.map(s => s.id), ['s2', 's3']);
  const long: ChatMessage[] = [];
  addBatch(long, { messages: Array.from({ length: 8 }, (_, i) => ({ role: 'assistant' as const, text: `m${i}`, ...(i % 3 ? { steps: [{ id: `t${i}` }] } : {}) })), reset: false }, 10, 2);
  assert.deepEqual(long.map(m => m.steps?.[0]?.id ?? '-'), ['-', '-', '-', '-', '-', '-', '-', 't7']);
});
