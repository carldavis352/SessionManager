// The CLIs dialog's sums: which CLI is behind or signed out, and how many need doing (the number on
// the CLIs button).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CliInfo, DeviceView, PublishedVersions } from '../src/shared/protocol/index.ts';
import {
  cliStatus, clisButtonTitle, clisDevices, clisNeedingAttention, githubStatus, lastChecked, needsDoing, newer, notCheckedText,
} from '../web/src/logic/clis.ts';

const at = '2026-12-04T09:00:00Z';

function device(name: string, clis: CliInfo[], more: Partial<DeviceView> = {}): DeviceView {
  return { id: `dev-${name}`, name, hostname: name, platform: 'linux', arch: 'x64', clis, roots: [], connected: true, cliHealth: true, ...more };
}

const claude = (health?: CliInfo['health']): CliInfo => ({ provider: 'claude', path: '/usr/bin/claude', health });

test('newer compares version numbers, not text', () => {
  assert.equal(newer('1.2.10', '1.2.9'), true);
  assert.equal(newer('1.2.9', '1.2.10'), false);
  assert.equal(newer('2.0', '2.0.0'), false);
  assert.equal(newer('2.0.1-beta', '2.0.0'), true);
  assert.equal(newer('1.0.0', '1.0.0'), false);
});

test('a CLI is behind the newest of its own check and the published version for its channel', () => {
  const published: PublishedVersions = { at, versions: { claude: { latest: '2.1.0', stable: '2.0.5' } } };
  const latest = cliStatus('claude', { checkedAt: at, version: '2.0.5', signedIn: true }, published);
  assert.ok(!latest.unknown);
  assert.equal(latest.latest, '2.1.0');
  assert.equal(latest.behind, true);
  assert.equal(needsDoing(latest), true);
  const stable = cliStatus('claude', { checkedAt: at, version: '2.0.5', channel: 'stable', signedIn: true }, published);
  assert.ok(!stable.unknown);
  assert.equal(stable.behind, false);
  assert.equal(needsDoing(stable), false);
  const own = cliStatus('codex', { checkedAt: at, version: '0.9.0', latest: '0.10.0', signedIn: true });
  assert.ok(!own.unknown && own.behind);
});

test('signed out or a failed update check needs doing; not checked yet does not', () => {
  assert.equal(needsDoing(cliStatus('grok', { checkedAt: at, signedIn: false })), true);
  assert.equal(needsDoing(cliStatus('grok', { checkedAt: at, signedIn: true, updateNote: 'no network' })), true);
  assert.equal(needsDoing(cliStatus('hermes', { checkedAt: at })), false);
  assert.deepEqual(cliStatus('claude', undefined), { unknown: true });
});

test('GitHub: git without a login, or one that reaches public repositories only, needs doing', () => {
  const none = githubStatus({ checkedAt: at, git: { signedIn: false, why: 'no login' } });
  assert.ok(!none.unknown && none.git?.needs);
  const publicOnly = githubStatus({ checkedAt: at, git: { signedIn: true, scopes: ['public_repo'] } });
  assert.ok(!publicOnly.unknown && publicOnly.git?.needs && !publicOnly.git.privateRepos && !publicOnly.git.workflows);
  const fine = githubStatus({ checkedAt: at, git: { signedIn: true, scopes: ['repo', 'workflow'] } });
  assert.ok(!fine.unknown && !fine.git?.needs && fine.git?.workflows);
  const unsaid = githubStatus({ checkedAt: at, git: { signedIn: true } });
  assert.ok(!unsaid.unknown && !unsaid.git?.needs && unsaid.git?.privateRepos);
  assert.deepEqual(githubStatus(undefined), { unknown: true });
});

test('GitHub CLI: signed out needs doing, behind is shown but not counted', () => {
  const published: PublishedVersions = { at, versions: { gh: { latest: '2.70.0' } } };
  const behind = githubStatus({ checkedAt: at, gh: { version: '2.60.1', signedIn: true } }, published);
  assert.ok(!behind.unknown && behind.gh?.behind && !behind.gh.needs);
  const out = githubStatus({ checkedAt: at, gh: { version: '2.70.0', signedIn: false } }, published);
  assert.ok(!out.unknown && out.gh?.needs && !out.gh.behind);
});

test('the count is of what needs doing on online computers only', () => {
  const published: PublishedVersions = { at, versions: { claude: { latest: '2.1.0' } } };
  const devices = [
    device('workstation', [
      claude({ checkedAt: at, version: '2.0.0', signedIn: true }),
      { provider: 'codex', path: '/usr/bin/codex', health: { checkedAt: at, signedIn: false } },
      { provider: 'tmux', path: '/usr/bin/tmux', health: { checkedAt: at, signedIn: false } },
    ], { github: { checkedAt: at, git: { signedIn: false }, gh: { signedIn: false } } }),
    device('laptop', [claude({ checkedAt: at, version: '2.1.0', signedIn: true })]),
    device('pi-kitchen', [claude({ checkedAt: at, signedIn: false })], { connected: false }),
  ];
  // Claude behind, Codex signed out, git and gh without a login; tmux is not an AI CLI; pi-kitchen is offline.
  assert.equal(clisNeedingAttention(devices, published), 4);
  assert.equal(clisNeedingAttention([]), 0);
});

test('the button title, the order of computers, when last checked, and what was not checked', () => {
  assert.match(clisButtonTitle(1), /^1 CLI or GitHub login signed out/);
  assert.match(clisButtonTitle(3), /^3 CLIs or GitHub logins/);
  assert.match(clisButtonTitle(0), /version and sign-in/);
  const list = clisDevices([
    device('workstation', [claude()], { connected: false }),
    device('laptop', [claude()]),
    device('pi-kitchen', [{ provider: 'tmux', path: '/usr/bin/tmux' }]),
    device('build-box', [claude()]),
  ]);
  assert.deepEqual(list.map(d => d.name), ['build-box', 'laptop', 'workstation']);
  const d = device('laptop', [claude({ checkedAt: '2026-12-04T08:00:00Z' })], { github: { checkedAt: '2026-12-04T08:30:00Z' } });
  assert.equal(lastChecked(d), '2026-12-04T08:30:00Z');
  assert.equal(lastChecked(device('laptop', [claude()])), undefined);
  assert.equal(notCheckedText([]), '');
  assert.equal(notCheckedText([{ device: 'laptop', why: 'offline' }, { device: 'pi-kitchen', why: 'its app is too old to say' }]),
    'Not checked: laptop (offline), pi-kitchen (its app is too old to say).');
});
