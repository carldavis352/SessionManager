// The invented computers of the demo world and the sessions on them. Everything is made up: the
// devices (laptop, pi-kitchen, cloud-vm, mini-pc), their folders, accounts and conversations.
import type { CliInfo, DeviceInfo, ModelOption, ProviderName, SessionInfo } from '../../src/shared/protocol/index.ts';
import { agyChat, checkoutChat, hermesChat, overseerChat, releaseNotesChat, slowQueryChat } from './chats.ts';
import type { FakeSession } from './fake.ts';
import { approvalScreen, idleScreen, piScreen, workingScreen } from './screens.ts';

export const sid = (n: number): string => `5eed0000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const OPUS: ModelOption = { id: 'opus', name: 'Opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] };
const SONNET: ModelOption = { id: 'sonnet', name: 'Sonnet', efforts: ['low', 'medium', 'high'] };
const HAIKU: ModelOption = { id: 'haiku', name: 'Haiku' };

/** What each CLI says about itself on a computer: its path, models and, as last checked, its version and sign-in. */
export function clis(os: 'posix' | 'win', at: string, state: Partial<Record<ProviderName, { version: string; latest?: string; signedIn?: boolean }>>): CliInfo[] {
  const bin = (name: string) => (os === 'win' ? `C:\\Users\\alex\\AppData\\Local\\${name}\\${name}.exe` : `/usr/local/bin/${name}`);
  const models: Partial<Record<ProviderName, Partial<CliInfo>>> = {
    claude: { models: [OPUS, SONNET, HAIKU], defaultModel: 'sonnet' },
    codex: { models: [{ id: 'gpt-5-codex', efforts: ['low', 'medium', 'high'] }, { id: 'gpt-5-codex-mini' }], efforts: ['low', 'medium', 'high'] },
    grok: { models: [{ id: 'grok-4' }, { id: 'grok-code-fast-1' }] },
    agy: { models: [{ id: 'gemini-pro' }, { id: 'gemini-flash' }] },
  };
  return (Object.keys(state) as ProviderName[]).map(provider => {
    const s = state[provider]!;
    return {
      provider, path: bin(provider), ...(models[provider] ?? {}),
      health: {
        checkedAt: at, version: s.version, ...(s.latest ? { latest: s.latest } : {}),
        ...(provider === 'hermes' ? {} : { signedIn: s.signedIn ?? true }),
        ...(provider !== 'hermes' && s.signedIn !== false ? { account: 'alex@acme.example' } : {}),
        ...(provider === 'claude' ? { channel: 'latest' } : {}),
      },
    };
  });
}

const capabilities: Partial<DeviceInfo> = {
  browse: true, browseFiles: true, uploads: true, attachFiles: true, uploadFolders: true, addDirs: true, chooseModel: true, toolSteps: true,
  fullChat: true, docs: true, forks: true, cliHealth: true, githubHealth: true, sessionTools: true, subagents: true,
  repos: true, commits: true, sync: true, findFiles: true, createFiles: true, discardChanges: true, switchBranches: true, discardLeft: true,
  compareBranches: true, commitEmail: true,
};

const github = (at: string): DeviceInfo['github'] => ({
  checkedAt: at, git: { helper: 'Git Credential Manager', signedIn: true, account: 'alex-demo', scopes: ['repo', 'workflow'] },
  gh: { version: '2.80.0', signedIn: true, account: 'alex-demo', scopes: ['repo', 'read:org'] },
});

export interface Cast {
  laptop: { device: DeviceInfo; sessions: FakeSession[] };
  pi: { device: DeviceInfo; sessions: FakeSession[] };
  cloud: { device: DeviceInfo; sessions: FakeSession[] };
  mini: { device: DeviceInfo; sessions: FakeSession[] };
  /** The id of each, for tasks and groups. */
  ids: { checkout: string; releaseNotes: string; invoice: string; slowQuery: string; agy: string; hermes: string; overseer: string; nightly: string };
}

/** Everything fake, with times counted back from `now`. */
export function buildCast(now: number): Cast {
  const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  const at = (m: number) => iso(m);
  const checked = iso(3);
  const ids = { checkout: sid(1), releaseNotes: sid(2), invoice: sid(3), slowQuery: sid(4), agy: sid(5), hermes: sid(6), overseer: sid(7), nightly: sid(8) };
  const base = (id: string, deviceId: string, provider: ProviderName, cwd: string, createdMin: number, over: Partial<SessionInfo> = {}): SessionInfo => ({
    id, deviceId, provider, providerSessionId: `${id.slice(-4)}-conv`, cwd, status: 'running', createdAt: iso(createdMin), startedBy: 'dashboard', ...over,
  });

  const laptop: DeviceInfo = {
    id: 'laptop', name: 'laptop', hostname: 'laptop', platform: 'darwin', arch: 'arm64', tailscaleIp: '100.64.0.21',
    roots: ['/Users/alex/code'], uploadFolder: '/Users/alex/Downloads', ...capabilities, github: github(checked),
    clis: clis('posix', checked, { claude: { version: '2.4.1', latest: '2.4.1' }, codex: { version: '1.8.0', latest: '1.9.2' }, grok: { version: '0.9.4' }, agy: { version: '0.6.0' } }),
  };
  const laptopSessions: FakeSession[] = [
    {
      info: base(ids.checkout, 'laptop', 'claude', '/Users/alex/code/acme-web', 50, {
        title: 'Refactor the checkout form so every field is checked when the customer leaves it', name: 'Checkout validation',
        lastActivityAt: iso(18), ran: { model: 'opus', effort: 'high' }, model: 'opus', effort: 'high', tools: true,
      }),
      screen: approvalScreen('/Users/alex/code/acme-web'), messages: checkoutChat(at),
    },
    {
      info: base(ids.releaseNotes, 'laptop', 'codex', '/Users/alex/code/acme-web', 14, {
        title: 'Draft the release notes for v2.3', lastActivityAt: iso(0), ran: { model: 'gpt-5-codex', effort: 'medium' },
        docs: [{ path: 'release-notes-v2.3.md', size: 612, at: iso(1) }],
      }),
      screen: workingScreen('Codex', 'gpt-5-codex · medium', '/Users/alex/code/acme-web', 'Draft the release notes for v2.3 from the merged pull requests.'),
      messages: releaseNotesChat(at),
      docs: { 'release-notes-v2.3.md': '# Release notes v2.3\n\n## Features\n\n- Dark mode for the settings page (#219)\n- Invoices can be exported as PDF (#212)\n\n## Fixes\n\n- The cart total no longer double-counts a coupon (#214)\n\n## Chores\n\n- Upgraded the date library (#223)\n' },
    },
    {
      info: base(ids.invoice, 'laptop', 'claude', '/Users/alex/code/acme-billing', 140, {
        title: 'Migrate invoice PDF export to the new renderer', lastActivityAt: iso(75), status: 'exited', exitCode: 0, ran: { model: 'sonnet', effort: 'medium' },
      }),
      screen: idleScreen('Claude Code', 'sonnet · medium', '/Users/alex/code/acme-billing', 'Migrate the invoice PDF export to the new renderer.', ['The export now uses the new renderer and all 31 tests pass.']),
      messages: [],
    },
    {
      info: base(ids.agy, 'laptop', 'agy', '/Users/alex/code/acme-web', 170, { title: 'Summarise the open pull requests', lastActivityAt: iso(158), ran: { model: 'gemini-pro' } }),
      screen: idleScreen('Antigravity', 'gemini-pro', '/Users/alex/code/acme-web', 'Summarise the open pull requests and say which are ready to merge.', ['There are 5 open pull requests; 2 are ready to merge.']),
      messages: agyChat(at),
    },
  ];

  const pi: DeviceInfo = {
    id: 'pi-kitchen', name: 'pi-kitchen', hostname: 'pi-kitchen', platform: 'linux', arch: 'arm64', tailscaleIp: '100.64.0.34',
    roots: ['/home/alex/projects'], uploadFolder: '/home/alex/uploads', ...capabilities, github: github(checked),
    clis: clis('posix', checked, { codex: { version: '1.9.2', latest: '1.9.2', signedIn: false }, grok: { version: '0.9.4' }, hermes: { version: '0.12.0' } }),
  };
  const piSessions: FakeSession[] = [
    {
      info: base(ids.hermes, 'pi-kitchen', 'hermes', '/home/alex/projects/kitchen-display', 260, { title: 'Add a weather widget to the kitchen display', lastActivityAt: iso(205) }),
      screen: piScreen('/home/alex/projects/kitchen-display'), messages: hermesChat(at),
    },
    {
      info: base(ids.slowQuery, 'pi-kitchen', 'grok', '/home/alex/projects/sensor-logger', 400, {
        title: 'Investigate slow dashboard query', lastActivityAt: iso(88), ran: { model: 'grok-4' },
      }),
      screen: idleScreen('Grok', 'grok-4', '/home/alex/projects/sensor-logger', 'The dashboard takes four seconds to load for big accounts. Find out why.', ['Found it: the usage query scans the whole events table. An index on account_id fixes it.']),
      messages: slowQueryChat(at),
    },
  ];

  const cloud: DeviceInfo = {
    id: 'cloud-vm', name: 'cloud-vm', hostname: 'cloud-vm', platform: 'linux', arch: 'x64', tailscaleIp: '100.64.0.10',
    roots: ['/home/alex/work'], uploadFolder: '/home/alex/uploads', ...capabilities, github: github(checked),
    clis: clis('posix', checked, { claude: { version: '2.4.1', latest: '2.4.1' }, codex: { version: '1.9.2', latest: '1.9.2' } }),
  };
  const cloudSessions: FakeSession[] = [{
    info: base(ids.overseer, 'cloud-vm', 'claude', '/home/alex/work/session-overseer', 600, { title: 'Overseer', name: 'Overseer', lastActivityAt: iso(5), ran: { model: 'sonnet', effort: 'medium' }, tools: true }),
    screen: idleScreen('Claude Code', 'sonnet · medium', '/home/alex/work/session-overseer', 'Start the invoice PDF task on the laptop and tell me when it is done.', ['It is running. I will check on it again in a few minutes.']),
    messages: overseerChat(at),
  }];

  const mini: DeviceInfo = {
    id: 'mini-pc', name: 'mini-pc', hostname: 'mini-pc', platform: 'win32', arch: 'x64',
    roots: ['C:\\work'], ...capabilities, clis: clis('win', iso(2000), { claude: { version: '2.3.9' } }),
  };
  const miniSessions: FakeSession[] = [{
    info: base(ids.nightly, 'mini-pc', 'claude', 'C:\\work\\acme-api', 1500, { title: 'Update the nightly dependencies', status: 'interrupted', lastActivityAt: iso(1440) }),
    screen: idleScreen('Claude Code', 'sonnet', 'C:\\work\\acme-api', 'Update the nightly dependencies and run the tests.', ['Updated 6 packages; tests pass.']),
    messages: [],
  }];

  return {
    laptop: { device: laptop, sessions: laptopSessions }, pi: { device: pi, sessions: piSessions },
    cloud: { device: cloud, sessions: cloudSessions }, mini: { device: mini, sessions: miniSessions }, ids,
  };
}
