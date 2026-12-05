// How each CLI is started and resumed, and what the worker accepts as arguments for them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { providers } from '../src/worker/cli/index.ts';
import { checkConversationId, modelChoice, validConversationId } from '../src/worker/sessions/launch.ts';
import { CODEX_EDITS, CODEX_NO_UPDATE } from './helpers.ts';

test('each CLI is given the model and effort its own way, when starting and resuming', () => {
  const choice = { model: 'm-1', effort: 'high' };
  const claude = providers.claude.launch('go', ['/b'], choice);
  assert.deepEqual(claude.args, ['--add-dir', '/b', '--model', 'm-1', '--effort', 'high', '--session-id', claude.providerSessionId, 'go']);
  assert.deepEqual(providers.claude.resume('abc', undefined, [], choice), ['--model', 'm-1', '--effort', 'high', '--resume', 'abc']);
  assert.deepEqual(providers.codex.launch('go', ['/b'], choice).args, [...CODEX_NO_UPDATE, '-m', 'm-1', '-c', 'model_reasoning_effort=high', '--add-dir', '/b', 'go']);
  assert.deepEqual(providers.codex.resume('abc', 'go', [], choice), ['resume', ...CODEX_NO_UPDATE, '-m', 'm-1', '-c', 'model_reasoning_effort=high', 'abc', 'go']);
  // Grok would keep arguments as its default for later runs, so they go in its config overlay instead.
  const grok = providers.grok.launch(undefined, [], { effort: 'low' });
  assert.deepEqual(grok.args, ['--session-id', grok.providerSessionId]);
  assert.deepEqual(providers.grok.resume('abc', undefined, [], { model: 'grok-4.7' }), ['--resume', 'abc']);
  assert.deepEqual(JSON.parse(providers.grok.env!({ model: 'grok-4.7', effort: 'low' }).GROK_CONFIG!), { models: { default: 'grok-4.7', default_reasoning_effort: 'low' } });
  assert.deepEqual(providers.grok.env!({}), {});
  assert.equal(providers.claude.env, undefined);
  assert.deepEqual(providers.hermes.launch('go', [], choice).args, ['chat', '-m', 'm-1', '--reasoning', 'high', '--query=go']);
  assert.deepEqual(providers.hermes.resume('abc', undefined, [], choice), ['chat', '-m', 'm-1', '--reasoning', 'high', '--resume', 'abc', '--no-restore-cwd']);
  // Without a choice, as before; a prompt that starts with '-' is not read as an option.
  assert.deepEqual(providers.codex.launch('go').args, [...CODEX_NO_UPDATE, 'go']);
  assert.deepEqual(providers.claude.resume('abc', '--help me'), ['--resume', 'abc', ' --help me']);
});

test('Codex and Grok may edit where they work, unless the account\'s own settings choose for them', async () => {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-edits-')));
  const { codex, grok } = providers;
  const folders = ['C:\\work\\example-project', '/home/alex/work/api/', 'C:\\data\\docs\\s-1'];
  try {
    // No settings: Codex works in its folders without asking (the options go after `resume`).
    assert.deepEqual(await codex.canEdit!(home, ['go'], folders), [...CODEX_EDITS, 'go']);
    assert.deepEqual(await codex.canEdit!(home, ['resume', 'abc'], folders), ['resume', ...CODEX_EDITS, 'abc']);
    // Grok edits without asking under each of its folders, and nowhere else.
    assert.deepEqual(await grok.canEdit!(home, ['--resume', 'abc'], folders),
      ['--allow', 'Edit(C:/work/example-project/**)', '--allow', 'Edit(/home/alex/work/api/**)', '--allow', 'Edit(C:/data/docs/s-1/**)', '--resume', 'abc']);
    // A folder that would read as more than one rule gets none.
    assert.deepEqual(await grok.canEdit!(home, [], ['/srv/a,b', '/srv/x) Bash(*', '/srv/ok']), ['--allow', 'Edit(/srv/ok/**)']);
    // Nor one that would read as a wider pattern than the folder itself.
    assert.deepEqual(await grok.canEdit!(home, [], ['/srv/*', '/srv/a?', '/srv/[ab]', '/srv/{a,b}', '/srv/x]', '/srv/ok']), ['--allow', 'Edit(/srv/ok/**)']);
    // Codex's own: at the top of its config.toml, or in the profile named there.
    mkdirSync(join(home, '.codex'));
    writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt-6"\nsandbox_mode = \'danger-full-access\' # mine\nprofile = "work"\n\n[profiles.work]\napproval_policy = "never"\n');
    assert.deepEqual(await codex.canEdit!(home, ['go'], folders), ['go']);
    // Not in another table, or a profile it does not use.
    writeFileSync(join(home, '.codex', 'config.toml'), '[projects."/x"]\nsandbox_mode = "read-only"\n[profiles.other]\napproval_policy = "never"\n');
    assert.deepEqual(await codex.canEdit!(home, ['go'], folders), [...CODEX_EDITS, 'go']);
    // Grok's "ask" is its default; a mode chosen for it stays.
    mkdirSync(join(home, '.grok'));
    writeFileSync(join(home, '.grok', 'config.toml'), '[ui]\npermission_mode = "ask"\nyolo = false\n');
    assert.deepEqual(await grok.canEdit!(home, [], ['/srv/ok']), ['--allow', 'Edit(/srv/ok/**)']);
    writeFileSync(join(home, '.grok', 'config.toml'), '[cli]\npermission_mode = "always-approve"\n');
    assert.deepEqual(await grok.canEdit!(home, [], ['/srv/ok']), ['--allow', 'Edit(/srv/ok/**)']);
    writeFileSync(join(home, '.grok', 'config.toml'), '[ui]\npermission_mode = "always-approve"\n');
    assert.deepEqual(await grok.canEdit!(home, [], ['/srv/ok']), []);
    writeFileSync(join(home, '.grok', 'config.toml'), '[ui]\nyolo = true\n');
    assert.deepEqual(await grok.canEdit!(home, [], ['/srv/ok']), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('Codex quitting over its extra folders is started again without them; anything else is not', () => {
  const said = 'Error adding directories: Ignoring --add-dir (/x) because the effective permissions do not allow additional writable roots.';
  assert.deepEqual(providers.codex.withoutDirs!(said, ['-c', 'a', '--add-dir', '/x', '--add-dir', '/y', 'go']), ['-c', 'a', 'go']);
  assert.equal(providers.codex.withoutDirs!('Error: something else', ['--add-dir', '/x']), undefined);
  assert.equal(providers.codex.withoutDirs!(said, ['go']), undefined);
});

test('only single words a CLI can be given as they are are taken as a model or effort', () => {
  assert.deepEqual(modelChoice({ model: 'claude-opus-5-5', effort: 'xhigh' }), { model: 'claude-opus-5-5', effort: 'xhigh' });
  assert.deepEqual(modelChoice({ model: '', effort: null }), {});
  for (const model of ['gpt "x" & calc', '--dangerously-skip-permissions', 'a b', '%PATH%', 'x'.repeat(200), 5]) {
    assert.throws(() => modelChoice({ model }), /not a model name/, String(model));
  }
  for (const effort of ['High', 'high!', '-x', 'a'.repeat(17)]) assert.throws(() => modelChoice({ effort }), /not an effort level/, effort);
});

test('conversation IDs and tmux names are checked before they become arguments', () => {
  assert.ok(validConversationId('claude', '11111111-1111-4111-8111-111111111111'));
  assert.ok(validConversationId('hermes', '20261010_175829_e17220'));
  assert.ok(validConversationId('tmux', 'RocketSim'));
  for (const bad of ['--help', '-x', '../../etc', 'a b', 'a&b', '%TEMP%', '']) {
    assert.equal(validConversationId('claude', bad), false, bad);
    assert.equal(validConversationId('codex', bad), false, bad);
  }
  assert.throws(() => checkConversationId('tmux', 'work:1'), /may not hold/);
  assert.throws(() => checkConversationId('tmux', '-t'), /may not hold/);
  assert.throws(() => checkConversationId('claude', '--resume'), /not a conversation/);
});

test('transcripts are only looked for under IDs that are safe as file names', async () => {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-find-')));
  try {
    for (const p of ['claude', 'grok', 'codex', 'agy'] as const) {
      const found = await providers[p].findTranscript({ home, cwd: home, providerSessionId: '../../outside', since: 0, claimed: new Set(), claimedIds: new Set() });
      assert.equal(found, undefined, p);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});
