// What each AI CLI says about itself: version, updates and sign-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CliInfo } from '../src/shared/protocol/index.ts';
import { checkClis, cliHealth } from '../src/worker/health.ts';
import type { Run } from '../src/worker/health.ts';

const clis: CliInfo[] = ['claude', 'codex', 'grok', 'agy', 'hermes', 'tmux'].map(provider => ({ provider, path: `/usr/bin/${provider}` }) as CliInfo);

/** A home with each CLI's own files, as they keep them; `signedIn` false leaves them as when signed out. */
async function home(signedIn: boolean) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'sm-health-')));
  const write = async (path: string, value: unknown) => {
    await mkdir(dirname(join(base, path)), { recursive: true });
    await writeFile(join(base, path), JSON.stringify(value));
  };
  await write('.claude/settings.json', { autoUpdatesChannel: 'stable' });
  await write('.codex/version.json', { latest_version: '0.169.0', last_checked_at: '2026-11-14T10:00:00Z' });
  if (signedIn) await write('.grok/auth.json', { 'https://auth.example.com::abc': { email: 'alex@example.com', refresh_token: 'secret', expires_at: '2026-11-14T21:00:00Z' } });
  await write('.gemini/antigravity-cli/updater/update_status.json', signedIn ? { success: true, message: 'Already on the latest version.' } : { success: false, message: 'download failed' });
  await write('data/agy-models.json', { at: '2026-11-14T10:00:00Z', version: '1.5.9', signedIn });
  return { base, data: join(base, 'data'), cleanup: () => rm(base, { recursive: true, force: true }) };
}

/** Each CLI's answers, as their versions print them. */
const answers = (signedIn: boolean): Run => async (path, args) => {
  const cli = path.split('/').pop();
  const key = `${cli} ${args.join(' ')}`;
  const said: Record<string, string> = {
    'claude --version': '2.1.311 (Claude Code)\n',
    'claude auth status --json': JSON.stringify(signedIn
      ? { loggedIn: true, email: 'alex@example.com', subscriptionType: 'max', loginExpiresAt: '2026-12-12T13:41:15.593Z' }
      : { loggedIn: false }),
    'codex --version': 'codex-cli 0.167.2\n',
    'codex login status': signedIn ? 'Logged in using ChatGPT\n' : 'Not logged in\n',
    'grok --version': 'grok 1.0.77 (50ca579fa996) [stable]\n',
    'grok update --check --json': '{"currentVersion":"1.0.77","latestVersion":"1.0.78","updateAvailable":true,"error":null}',
    'agy --version': '1.5.9\n',
    'hermes --version': 'Hermes Agent v0.21.5+7011.g4393341 (2026.9.24) · upstream 43933412\n',
  };
  if (!(key in said)) throw new Error(`not asked for: ${key}`);
  return said[key]!;
};

test('each CLI says its version, the newest it knows of, and whether it is signed in', async () => {
  const h = await home(true);
  const claudeDir = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
  try {
    await checkClis(clis, h.base, h.data, answers(true));
    const of = (p: CliInfo['provider']) => { const { checkedAt, ...rest } = cliHealth(p)!; assert.ok(Date.parse(checkedAt)); return rest; };
    assert.deepEqual(of('claude'), { version: '2.1.311', channel: 'stable', signedIn: true, account: 'alex@example.com · Max', signedInUntil: '2026-12-12T13:41:15.593Z' });
    assert.deepEqual(of('codex'), { version: '0.167.2', latest: '0.169.0', signedIn: true, account: 'ChatGPT' });
    assert.deepEqual(of('grok'), { version: '1.0.77', latest: '1.0.78', signedIn: true, account: 'alex@example.com' });
    assert.deepEqual(of('agy'), { version: '1.5.9', latest: '1.5.9', signedIn: true });
    assert.deepEqual(of('hermes'), { version: '0.21.5+7011.g4393341' });
    assert.equal(cliHealth('tmux'), undefined, 'a terminal is not an AI CLI');
  } finally {
    if (claudeDir !== undefined) process.env.CLAUDE_CONFIG_DIR = claudeDir;
    await h.cleanup();
  }
});

test('signed out, a failed update check, and a CLI that cannot be asked are said so; a CLI gone is forgotten', async () => {
  const h = await home(false);
  try {
    const run = answers(false);
    await checkClis(clis, h.base, h.data, async (path, args, ms) => (path.endsWith('hermes') ? Promise.reject(new Error('hermes is broken')) : run(path, args, ms)));
    assert.equal(cliHealth('claude')!.signedIn, false);
    assert.equal(cliHealth('claude')!.account, undefined);
    assert.equal(cliHealth('codex')!.signedIn, false);
    assert.equal(cliHealth('grok')!.signedIn, false);
    assert.deepEqual([cliHealth('agy')!.signedIn, cliHealth('agy')!.updateNote, cliHealth('agy')!.latest], [false, 'download failed', undefined]);
    assert.equal(cliHealth('hermes')!.error, 'hermes is broken');
    await checkClis(clis.filter(c => c.provider !== 'grok'), h.base, h.data, run);
    assert.equal(cliHealth('grok'), undefined);
  } finally {
    await h.cleanup();
  }
});
