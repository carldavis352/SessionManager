// The models and efforts each AI CLI offers, read from its own files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { hermesHome } from '../src/shared/transcripts/index.ts';
import { cliModels, tomlSettings } from '../src/worker/models.ts';

const write = async (path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};

async function tempHome() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'sm-models-')));
  return { home: join(base, 'home'), data: join(base, 'data'), cleanup: () => rm(base, { recursive: true, force: true }) };
}

test('each CLI lists its models and efforts from its own files, and nothing else from them', async () => {
  const { home, data, cleanup } = await tempHome();
  try {
    // Nothing to read yet: Claude still has its names, Hermes its efforts.
    assert.deepEqual(await cliModels('codex', home, data), {});
    assert.deepEqual(await cliModels('grok', home, data), {});
    assert.deepEqual((await cliModels('claude', home, data)).models!.map(m => m.id), ['fable', 'opus', 'sonnet', 'haiku']);
    assert.deepEqual((await cliModels('claude', home, data)).efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
    assert.deepEqual(await cliModels('tmux', home, data), {});
    assert.deepEqual(await cliModels('agy', home, data), {});

    await write(join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus' }));
    assert.equal((await cliModels('claude', home, data)).defaultModel, 'opus');

    await write(join(home, '.codex', 'models_cache.json'), JSON.stringify({ models: [
      { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }, { effort: 'ultra' }] },
      { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide', supported_reasoning_levels: [{ effort: 'low' }] },
      { slug: 'gpt-6-luna', display_name: 'gpt-6-luna', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'bad value!' }] },
      { slug: 'has space', visibility: 'list' },
    ] }));
    await write(join(home, '.codex', 'config.toml'), 'model = "gpt-6-luna"\napproval_policy = "on-request"\n\n[profiles.x]\nmodel = "other"\n');
    assert.deepEqual(await cliModels('codex', home, data), {
      models: [
        { id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', efforts: ['low', 'high', 'ultra'] },
        { id: 'gpt-6-luna', efforts: ['low', 'medium'] },
      ],
      efforts: ['low', 'high', 'ultra', 'medium'],
      defaultModel: 'gpt-6-luna',
    });

    await write(join(home, '.grok', 'models_cache.json'), JSON.stringify({ models: {
      'grok-4.7': { api_key: 'secret-key', info: { id: 'grok-4.7', name: 'Grok 4.7', hidden: false, reasoning_efforts: [{ value: 'xhigh' }, { value: 'high' }, { value: 'low' }] } },
      'grok-old': { info: { id: 'grok-old', name: 'Old', hidden: true, reasoning_efforts: [] } },
    } }));
    const grok = await cliModels('grok', home, data);
    assert.deepEqual(grok, { models: [{ id: 'grok-4.7', name: 'Grok 4.7', efforts: ['low', 'high', 'xhigh'] }], efforts: ['low', 'high', 'xhigh'] });
    assert.ok(!JSON.stringify(grok).includes('secret'));

    const hermes = hermesHome(home);
    await write(join(hermes, 'config.yaml'), 'model:\n  default: gpt-6.1-sol\n  provider: openai-codex\n  base_url: https://example.invalid\nfallback_providers: []\n');
    await write(join(hermes, 'provider_models_cache.json'), JSON.stringify({
      'openai-codex': { fp: 'x', models: ['gpt-6.1-sol', { id: 'gpt-6-luna' }] },
      anthropic: { models: ['claude-opus-5-5'] },
    }));
    const h = await cliModels('hermes', home, data);
    assert.deepEqual(h.models, [{ id: 'gpt-6.1-sol' }, { id: 'gpt-6-luna' }]);
    assert.equal(h.defaultModel, 'gpt-6.1-sol');
    assert.ok(h.efforts!.includes('none') && h.efforts!.includes('ultra'));
  } finally {
    await cleanup();
  }
});

test('each CLI\'s own effort setting is read where it holds for all its models', async () => {
  const { home, data, cleanup } = await tempHome();
  try {
    await write(join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', effortLevel: 'xhigh' }));
    assert.equal((await cliModels('claude', home, data)).defaultEffort, 'xhigh');
    // Set per model as well: which applies depends on the model "opus" stands for, so none is claimed.
    // (A different size, so the change is noticed even within the file system's time resolution.)
    await write(join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', effortLevel: 'xhigh', modelSettings: { 'claude-opus-5-5': { effortLevel: 'medium' } } }));
    assert.equal((await cliModels('claude', home, data)).defaultEffort, undefined);

    await write(join(home, '.codex', 'config.toml'), 'model = "gpt-6.1-sol"\nmodel_reasoning_effort = "high"\n\n[profiles.x]\nmodel_reasoning_effort = "low"\n');
    assert.equal((await cliModels('codex', home, data)).defaultEffort, 'high');

    await write(join(hermesHome(home), 'config.yaml'), 'model:\n  default: gpt-6.1-sol\n  provider: openai-codex\nagent:\n  max_turns: 90\n  reasoning_effort: medium\nother:\n  reasoning_effort: \'\'\n');
    assert.equal((await cliModels('hermes', home, data)).defaultEffort, 'medium');
  } finally {
    await cleanup();
  }
});

test('a broken file is no list at all, never an error', async () => {
  const { home, data, cleanup } = await tempHome();
  try {
    await write(join(home, '.codex', 'models_cache.json'), '{ not json');
    await write(join(home, '.grok', 'models_cache.json'), '[1, 2]');
    assert.deepEqual(await cliModels('codex', home, data), {});
    assert.deepEqual(await cliModels('grok', home, data), {});
  } finally {
    await cleanup();
  }
});

test('TOML settings are read from the top or from a named table', async () => {
  const { home, cleanup } = await tempHome();
  try {
    const file = join(home, 'config.toml');
    await write(file, 'sandbox_mode = "read-only"\nprofile = \'work\'\n\n[profiles.work]\napproval_policy = never # comment\n[ui]\npermission_mode = "ask"\n');
    assert.deepEqual(await tomlSettings(file), { sandbox_mode: 'read-only', profile: 'work' });
    assert.deepEqual(await tomlSettings(file, 'profiles.work'), { approval_policy: 'never' });
    assert.deepEqual(await tomlSettings(file, 'ui'), { permission_mode: 'ask' });
    assert.deepEqual(await tomlSettings(join(home, 'missing.toml')), {});
  } finally {
    await cleanup();
  }
});
