// GitHub on a device, for the CLIs view: git's own login (can sessions pull and push?) and the GitHub CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Run } from '../src/worker/health.ts';
import { git, tempDir } from './git-helpers.ts';

// Token-like strings, put together here so no scanner takes them for real ones.
const SECRET = ['gho', 'secret'].join('_');
const SAVED = ['gho', 'saved'].join('_');
const MASKED = `${['gho', ''].join('_')}${'*'.repeat(36)}`;
import { checkGithub, fillCredential, ghSignIn, githubHealth, helperName } from '../src/worker/git/github.ts';

const ghSays = {
  ok: `github.com\n  ✓ Logged in to github.com account octo-dev (/home/u/.config/gh/hosts.yml)\n  - Active account: true\n  - Git operations protocol: https\n  - Token: ${MASKED}\n  - Token scopes: 'gist', 'read:org', 'repo'\n`,
  old: 'github.com\n  ✓ Logged in to github.com as octo-dev (/home/u/.config/gh/hosts.yml)\n  ✓ Git operations for github.com configured to use https protocol.\n  ✓ Token: *******************\n',
  invalid: 'github.com\n  X Failed to log in to github.com account octo-dev (keyring)\n  - Active account: true\n  - The token in keyring is invalid.\n  - To re-authenticate, run: gh auth login -h github.com\n',
  out: 'You are not logged into any GitHub hosts. To log in, run: gh auth login\n',
};

test('gh says whether it is signed in, as whom and with what, in the words of old and new versions', () => {
  assert.deepEqual(ghSignIn(ghSays.ok), { signedIn: true, account: 'octo-dev', scopes: ['gist', 'read:org', 'repo'] });
  assert.deepEqual(ghSignIn(ghSays.old), { signedIn: true, account: 'octo-dev' });
  assert.deepEqual(ghSignIn(ghSays.invalid), { signedIn: false, account: 'octo-dev', why: 'The token in keyring is invalid.' });
  assert.deepEqual(ghSignIn(ghSays.out), { signedIn: false, why: 'Not signed in' });
  assert.deepEqual(ghSignIn('github.com\n  X Timeout trying to log in to github.com account octo-dev (keyring)\n'), { why: 'Could not reach GitHub to check its login' });
});

test('git\'s credential helper for github.com is named for people', () => {
  const helpers = ['!/usr/bin/gh auth git-credential', '\n!/usr/bin/gh auth git-credential\n', '!"C:\\Program Files\\GitHub CLI\\gh.exe" auth git-credential',
    'manager', 'manager-core', 'store --file=/x', 'cache --timeout=900', 'osxkeychain', '', 'my-helper --flag'];
  assert.deepEqual(helpers.map(helperName), ['gh', 'gh', 'gh', 'Git Credential Manager', 'Git Credential Manager', 'a saved file (git-credentials)',
    'git\'s memory cache', 'the system keychain', undefined, 'my-helper']);
});

/** gh and git as they answer here, and GitHub as it answers for a login. */
function github(opts: { helper?: string; login?: { username: string; password: string }; said?: string; status?: number; scopes?: string | null; gh?: string; offline?: boolean }) {
  const shown: { url: string; auth?: string }[] = [];
  const run: Run = async (path, args) => {
    const key = `${path.split('/').pop()} ${args.join(' ')}`;
    if (key === 'git config --get-urlmatch credential.helper https://github.com') return opts.helper ?? '';
    if (key === 'gh --version') return 'gh version 2.95.0 (2026-06-17)\nhttps://github.com/cli/cli/releases/tag/v2.95.0\n';
    if (key === 'gh auth status --hostname github.com') return opts.gh ?? ghSays.ok;
    throw new Error(`not asked for: ${key}`);
  };
  const fill = async () => (opts.login ? { ...opts.login, said: '' } : { said: opts.said ?? 'fatal: could not read Username for \'https://github.com\': terminal prompts disabled' });
  const fetcher = (async (url: string, init?: RequestInit) => {
    shown.push({ url, auth: (init?.headers as Record<string, string>)?.authorization });
    if (opts.offline) throw new Error('getaddrinfo ENOTFOUND api.github.com');
    const headers = new Headers(opts.scopes === null ? {} : { 'x-oauth-scopes': opts.scopes ?? 'gist, read:org, repo, workflow' });
    return new Response(JSON.stringify({ login: 'octo-dev' }), { status: opts.status ?? 200, headers });
  }) as unknown as typeof fetch;
  return { run, fill, fetcher, shown };
}

test('git\'s GitHub login is found as git would use it, and GitHub is asked whose it is; the login goes nowhere else', async () => {
  const login = { username: 'octo-dev', password: SECRET };
  const g = github({ helper: '\n!/usr/bin/gh auth git-credential\n', login });
  const found = await checkGithub('/usr/bin/git', '/usr/bin/gh', g);
  const { checkedAt, ...rest } = found;
  assert.ok(Date.parse(checkedAt));
  assert.deepEqual(rest, {
    git: { helper: 'gh', signedIn: true, account: 'octo-dev', scopes: ['gist', 'read:org', 'repo', 'workflow'] },
    gh: { version: '2.95.0', signedIn: true, account: 'octo-dev', scopes: ['gist', 'read:org', 'repo'] },
  });
  assert.deepEqual(g.shown, [{ url: 'https://api.github.com/user', auth: `Basic ${Buffer.from(`octo-dev:${SECRET}`).toString('base64')}` }]);
  assert.ok(!JSON.stringify(found).includes(SECRET), 'the login is not in what goes to the manager');
  assert.deepEqual(githubHealth(), found, 'kept for the device\'s details');
  // A token GitHub says no scopes for (fine-grained): none said, rather than none held.
  assert.equal((await checkGithub('/usr/bin/git', undefined, github({ helper: 'store', login, scopes: null }))).git?.scopes, undefined);
});

test('no GitHub login for git, one GitHub refuses, and GitHub out of reach are each said so', async () => {
  const manager = await checkGithub('/usr/bin/git', '/usr/bin/gh', github({ helper: 'manager', said: 'fatal: Cannot prompt because user interactivity has been disabled.', gh: ghSays.out }));
  assert.deepEqual(manager.git, { helper: 'Git Credential Manager', signedIn: false, why: 'Git Credential Manager has no GitHub login for it' });
  assert.deepEqual(manager.gh, { version: '2.95.0', signedIn: false, why: 'Not signed in' });
  const none = await checkGithub('/usr/bin/git', undefined, github({}));
  assert.deepEqual(none.git, { signedIn: false, why: 'No GitHub login saved for it' });
  assert.equal(none.gh, undefined, 'gh not installed');
  const refused = await checkGithub('/usr/bin/git', '/usr/bin/gh', github({ helper: '!gh auth git-credential', login: { username: 'x', password: 'old' }, status: 401, gh: ghSays.invalid }));
  assert.deepEqual(refused.git, { helper: 'gh', signedIn: false, why: 'GitHub refused its login (expired or revoked)' });
  assert.equal(refused.gh?.signedIn, false);
  const offline = await checkGithub('/usr/bin/git', undefined, github({ helper: 'store', login: { username: 'x', password: 'y' }, offline: true }));
  assert.equal(offline.git?.signedIn, undefined);
  assert.match(offline.git?.why ?? '', /^Could not reach GitHub: .*ENOTFOUND/);
  const slow = await checkGithub('/usr/bin/git', undefined, github({ said: 'git\'s login helper did not answer in time' }));
  assert.deepEqual(slow.git, { why: 'git\'s login helper did not answer in time' });
  assert.deepEqual(Object.keys(await checkGithub(undefined, undefined, github({}))), ['checkedAt'], 'neither git nor gh here');
});

test('git is asked for its GitHub login without any prompt: a saved one is given, and none is said at once', { skip: !git && 'git is not installed' }, async () => {
  const base = tempDir('sm-gitlogin-');
  const saved = join(base, 'credentials').replace(/\\/g, '/');
  const before = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = join(base, 'gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  try {
    writeFileSync(join(base, 'gitconfig'), `[credential]\n\thelper = store --file=${saved}\n`);
    writeFileSync(saved, `https://octo-dev:${SAVED}@github.com\n`);
    assert.deepEqual(await fillCredential(git!), { username: 'octo-dev', password: SAVED, said: '' });
    writeFileSync(saved, '');
    const started = Date.now();
    const none = await fillCredential(git!);
    assert.equal(none.password, undefined);
    assert.match(none.said, /terminal prompts disabled|could not read|unable to get password/i);
    // git's helper gives up after 20 s: anything under that did not wait for a prompt (SM_PERF_SLACK allows for a slow machine).
    assert.ok(Date.now() - started < Math.min(15_000 * Math.max(1, Number(process.env.SM_PERF_SLACK) || 1), 19_500), 'not left waiting for a prompt');
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(base, { recursive: true, force: true });
  }
});
