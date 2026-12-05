// The backends behind the manager's AI, with no real Claude CLI or API: which one is chosen, the
// command a headless run gets (an argument array, the prompt on standard input, no tools, a clean
// environment), the model fallback, and the API call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import {
  DEFAULT_MODEL, anthropicApi, assistantInfo, claudeCli, cliArgs, cliEnv, createAssistant, effortFor, runCli,
} from '../src/manager/ai/assistant.ts';
import type { RunCli } from '../src/manager/ai/assistant.ts';
import { assistantSettings } from '../src/manager/ai/settings.ts';
import { ConfigError } from '../src/shared/config.ts';
import { fakeSecret } from './ai-helpers.ts';

const cwd = realpathSync.native(tmpdir());
const launch = (command: string) => ({ command, args: [] as string[] });
const deps = (env: NodeJS.ProcessEnv, claude?: string) => ({ env, cwd, findClaude: async () => (claude ? launch(claude) : undefined) });

test('the backend is chosen by the setting, the keys that are set and the CLI that is installed', async () => {
  const key = { ANTHROPIC_API_KEY: fakeSecret() };
  const auto = await createAssistant({}, cwd, deps(key, '/usr/bin/claude'));
  assert.ok(auto.available && auto.backend.name === 'api' && auto.backend.model === DEFAULT_MODEL);
  const cli = await createAssistant({}, cwd, deps({}, '/usr/bin/claude'));
  assert.ok(cli.available && cli.backend.name === 'claude-cli');
  const forced = await createAssistant({ backend: 'claude-cli', model: 'claude-sonnet-5-5' }, cwd, deps(key, '/usr/bin/claude'));
  assert.ok(forced.available && forced.backend.name === 'claude-cli' && forced.backend.model === 'claude-sonnet-5-5');
  const none = await createAssistant({}, cwd, deps({}));
  assert.ok(!none.available && /Install Claude Code/.test(none.reason));
  const off = await createAssistant({ backend: 'off' }, cwd, deps(key, '/usr/bin/claude'));
  assert.ok(!off.available && /turned off/.test(off.reason));
  const noKey = await createAssistant({ backend: 'api' }, cwd, deps({}, '/usr/bin/claude'));
  assert.ok(!noKey.available && /ANTHROPIC_API_KEY/.test(noKey.reason));
  assert.deepEqual(assistantInfo(cli), { available: true, backend: 'claude-cli', model: DEFAULT_MODEL });
  assert.deepEqual(assistantInfo(none), { available: false, reason: none.available ? '' : none.reason });
});

test('a headless run has no tools, no set-up of the account and nothing kept; the prompt is not an argument', () => {
  const args = cliArgs('claude-opus-5-5', { system: 'You summarize.', prompt: 'SECRET PROMPT', effort: 'low' });
  assert.deepEqual(args, ['-p', '--model', 'claude-opus-5-5', '--effort', 'low', '--tools', '', '--safe-mode', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--disable-slash-commands', '--no-session-persistence',
    '--output-format', 'text', '--system-prompt', 'You summarize.']);
  assert.ok(!args.join(' ').includes('SECRET PROMPT'));
  assert.equal(cliArgs('claude-haiku-5', { system: 's', prompt: 'p', effort: 'high' }).includes('--effort'), false);
});

test('effort is mapped to what a model takes', () => {
  assert.equal(effortFor('claude-opus-5-5', 'max'), 'max');
  assert.equal(effortFor('claude-sonnet-5-5', 'xhigh'), 'high');
  assert.equal(effortFor('claude-sonnet-5-5', 'medium'), 'medium');
  assert.equal(effortFor('claude-haiku-5', 'high'), undefined);
});

test('the run\'s environment has no Session Manager settings, tokens or keys, except the Claude sign-in', () => {
  const env = cliEnv({
    PATH: '/usr/bin', HOME: '/home/alex', SM_DASHBOARD_TOKEN: 'a', SM_WORKER_TOKEN: 'b', SM_DATA_DIR: '/x', CLAUDECODE: '1',
    ANTHROPIC_API_KEY: fakeSecret(), ANTHROPIC_AUTH_TOKEN: fakeSecret(), GITHUB_TOKEN: fakeSecret(), AWS_SECRET_ACCESS_KEY: fakeSecret(),
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
  });
  assert.deepEqual(env, { PATH: '/usr/bin', HOME: '/home/alex', CLAUDE_CODE_OAUTH_TOKEN: 'oauth' });
});

test('the CLI is started with an argument array and the prompt on standard input', async () => {
  const seen: { file: string; args: string[]; input: string; env: Record<string, string>; cwd: string }[] = [];
  const run: RunCli = async (l, args, input, _timeout, dir, env) => { seen.push({ file: l.command, args, input, env, cwd: dir }); return 'summary'; };
  const backend = claudeCli(launch('/usr/bin/claude'), DEFAULT_MODEL, 1000, cwd, run, { PATH: '/bin', SM_WORKER_TOKEN: 'x', ANTHROPIC_API_KEY: fakeSecret() });
  assert.equal(await backend.complete({ system: 'sys', prompt: 'the prompt; rm -rf /', effort: 'medium' }), 'summary');
  assert.equal(seen[0]!.file, '/usr/bin/claude');
  assert.equal(seen[0]!.input, 'the prompt; rm -rf /');
  assert.ok(!seen[0]!.args.some(a => a.includes('rm -rf')));
  assert.deepEqual(seen[0]!.env, { PATH: '/bin' });
  assert.equal(seen[0]!.cwd, cwd);
});

test('a CLI that does not know the model is asked with its own alias from then on', async () => {
  const models: string[] = [];
  const run: RunCli = async (_f, args) => {
    const model = args[args.indexOf('--model') + 1]!;
    models.push(model);
    if (model !== 'opus') throw new Error('Claude CLI failed (exit 1): unrecognized_model: not in the model catalog');
    return 'ok';
  };
  const log = console.log;
  console.log = () => {};
  try {
    const backend = claudeCli(launch('/usr/bin/claude'), DEFAULT_MODEL, 1000, cwd, run, {});
    assert.equal(await backend.complete({ system: 's', prompt: 'p', effort: 'low' }), 'ok');
    assert.equal(await backend.complete({ system: 's', prompt: 'p', effort: 'low' }), 'ok');
    assert.deepEqual(models, [DEFAULT_MODEL, 'opus', 'opus']);
    assert.equal(backend.model, 'opus');
    // Any other failure is not hidden.
    const broken = claudeCli(launch('/usr/bin/claude'), DEFAULT_MODEL, 1000, cwd, async () => { throw new Error('Claude CLI failed (exit 2): not signed in'); }, {});
    await assert.rejects(broken.complete({ system: 's', prompt: 'p', effort: 'low' }), /not signed in/);
  } finally { console.log = log; }
});

test('runCli passes the prompt on standard input and the cleaned environment, and gives up after the time limit', async () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'sm-ai-'));
  try {
    // Node itself stands in for the CLI: it is not Claude, and nothing is called over the network.
    const echo = ['-e', 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(s+"|"+(process.env.SM_X??"none")+"|"+process.env.KEPT))'];
    assert.equal(await runCli({ command: process.execPath, args: [] }, echo, 'a prompt', 10_000, dir, { KEPT: 'yes', PATH: process.env.PATH ?? '' }), 'a prompt|none|yes');
    await assert.rejects(runCli({ command: process.execPath, args: [] }, ['-e', 'setTimeout(()=>{},20000)'], 'x', 300, dir, { PATH: process.env.PATH ?? '' }), /did not finish within/);
    await assert.rejects(runCli({ command: process.execPath, args: [] }, ['-e', 'console.error("boom");process.exit(3)'], 'x', 5_000, dir, { PATH: process.env.PATH ?? '' }), /exit 3\): boom/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the API backend asks with the effort the model takes, the refusal fallback where it is offered, and reads only text', async () => {
  const asked: Record<string, unknown>[] = [];
  const reply = { content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Hello' }, { type: 'text', text: 'there' }], stop_reason: 'end_turn' };
  const client = { beta: { messages: { create: async (p: Record<string, unknown>) => { asked.push(p); return reply; } } } } as unknown as Anthropic;
  const opus = anthropicApi('claude-opus-5-5', client);
  assert.equal(await opus.complete({ system: 'sys', prompt: 'hi', effort: 'max' }), 'Hello\nthere');
  assert.deepEqual(asked[0]!.output_config, { effort: 'max' });
  assert.equal(asked[0]!.fallbacks, 'default');
  assert.deepEqual(asked[0]!.messages, [{ role: 'user', content: 'hi' }]);
  const haiku = anthropicApi('claude-haiku-5', client);
  await haiku.complete({ system: 'sys', prompt: 'hi', effort: 'high' });
  assert.equal('output_config' in asked[1]!, false);
  assert.equal('fallbacks' in asked[1]!, false);
  const refusing = anthropicApi('claude-opus-5-5', { beta: { messages: { create: async () => ({ content: [], stop_reason: 'refusal', stop_details: { category: 'policy' } }) } } } as unknown as Anthropic);
  await assert.rejects(refusing.complete({ system: 's', prompt: 'p', effort: 'low' }), /declined this request \(policy\)/);
  const empty = anthropicApi('claude-opus-5-5', { beta: { messages: { create: async () => ({ content: [], stop_reason: 'end_turn' }) } } } as unknown as Anthropic);
  await assert.rejects(empty.complete({ system: 's', prompt: 'p', effort: 'low' }), /returned no text/);
});

test('the assistant settings in manager.json are checked', () => {
  const ok = assistantSettings({ backend: 'claude-cli', model: 'claude-opus-5-5', timeoutSeconds: 60, summarizeEvery: 10, quietSeconds: 5, keepRecentMessages: 20 });
  assert.deepEqual(ok.assistant, { backend: 'claude-cli', model: 'claude-opus-5-5', timeoutMs: 60_000 });
  assert.equal(ok.summaries.quietMs, 5_000);
  assert.equal(ok.summaries.keepRecent, 20);
  for (const bad of [{ backend: 'gpt' }, { model: '--dangerous' }, { summarizeEvery: -1 }, { quietSeconds: 'soon' }, { nope: 1 }]) {
    assert.throws(() => assistantSettings(bad), ConfigError);
  }
});
