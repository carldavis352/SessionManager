// How each AI CLI on each computer stands: its version (and a newer one where there is one) and
// whether it is signed in, as each computer's app last asked it; and GitHub there: whether git has a
// login it can use without asking (so sessions can pull and push), and the GitHub CLI (gh). The
// count on the CLIs button is of what needs doing on computers that are online: a CLI signed out,
// behind, or whose update check failed, and git or gh without a working login (gh being behind is
// shown but not counted). Pure.
import type { CliHealth, DeviceView, GithubHealth, ProviderName, PublishedVersions } from '../../../src/shared/protocol/index.ts';

/** The AI CLIs the CLIs dialog shows, in its order. */
export const CLI_ORDER: readonly ProviderName[] = ['claude', 'codex', 'grok', 'agy', 'hermes'];

/** What to type on the computer (in a terminal there) to sign in, or to update. */
export const SIGN_IN: Partial<Record<ProviderName, string>> = { claude: 'claude auth login', codex: 'codex login', grok: 'grok login --device-code', agy: 'agy' };
export const UPDATE: Partial<Record<ProviderName, string>> = { claude: 'claude update', codex: 'codex update', grok: 'grok update', agy: 'agy update' };

/** How to update gh where it was installed the usual way. */
export const ghUpdate = (platform: string): string => (platform === 'win32' ? 'winget upgrade GitHub.cli' : 'sudo apt update && sudo apt install gh');

/** Whether version a is newer than b, by their numbers (1.2.10 after 1.2.9); what follows them is left out. */
export function newer(a: string, b: string): boolean {
  const nums = (v: string) => (v.match(/^\d+(?:\.\d+)*/)?.[0] ?? '').split('.').map(Number);
  const x = nums(a);
  const y = nums(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] || 0;
    const q = y[i] || 0;
    if (p !== q) return p > q;
  }
  return false;
}

export type CliStatus = { unknown: true } | (CliHealth & {
  unknown?: false;
  /** The newest version known: its own update check's, or the one published for its channel. */
  latest?: string;
  behind: boolean;
  signedOut: boolean;
  needs: boolean;
});

/** How a CLI on a device stands: its version, the newest known for it, and what needs doing. */
export function cliStatus(provider: ProviderName, health: CliHealth | undefined, published?: PublishedVersions): CliStatus {
  if (!health) return { unknown: true };
  const tags = published?.versions?.[provider] ?? {};
  const known = [health.latest, tags[health.channel || 'latest'] ?? tags.latest].filter((v): v is string => !!v);
  const latest = known.reduce<string | undefined>((best, v) => (!best || newer(v, best) ? v : best), undefined);
  const behind = !!(latest && health.version && newer(latest, health.version));
  const signedOut = health.signedIn === false;
  return { ...health, latest, behind, signedOut, needs: behind || signedOut || !!health.updateNote };
}

type GitLogin = NonNullable<GithubHealth['git']>;
type GhState = NonNullable<GithubHealth['gh']>;

export interface GitStatus extends GitLogin {
  /** Its login reaches private repositories (GitHub did not say what it may do, or it says repo). */
  privateRepos: boolean;
  /** It may push changes to GitHub Actions workflows. */
  workflows: boolean;
  needs: boolean;
}

export interface GhStatus extends GhState {
  latest?: string;
  behind: boolean;
  needs: boolean;
}

export type GithubStatus = { unknown: true } | { unknown?: false; git?: GitStatus; gh?: GhStatus };

/**
 * How a computer stands with GitHub: git's login (it can pull and push, or not), and gh. `needs` per
 * part: no working login, or one that cannot reach private repositories.
 */
export function githubStatus(github: GithubHealth | undefined, published?: PublishedVersions): GithubStatus {
  if (!github) return { unknown: true };
  const { git, gh } = github;
  const latest = published?.versions?.gh?.latest;
  return {
    git: git && {
      ...git,
      privateRepos: !git.scopes || git.scopes.includes('repo'),
      workflows: !git.scopes || git.scopes.includes('workflow'),
      needs: git.signedIn === false || (git.signedIn === true && !!git.scopes && !git.scopes.includes('repo')),
    },
    gh: gh && {
      ...gh,
      latest,
      behind: !!(latest && gh.version && newer(latest, gh.version)),
      needs: gh.signedIn === false,
    },
  };
}

/** Something needs doing about it (a CLI not checked yet does not count). */
export const needsDoing = (s: CliStatus): boolean => !s.unknown && s.needs;

/** How many CLIs (and GitHub logins) on connected computers need something done. */
export function clisNeedingAttention(devices: readonly DeviceView[], published?: PublishedVersions): number {
  return devices.filter(d => d.connected).reduce((n, d) => {
    const g = githubStatus(d.github, published);
    const github = g.unknown ? 0 : Number(!!g.git?.needs) + Number(!!g.gh?.needs);
    return n + d.clis.filter(c => CLI_ORDER.includes(c.provider) && needsDoing(cliStatus(c.provider, c.health, published))).length + github;
  }, 0);
}

/** The CLIs button's title: what the count is of, or what the dialog shows. */
export const clisButtonTitle = (count: number): string => (count
  ? `${count} CLI${count === 1 ? '' : 's'} or GitHub login${count === 1 ? '' : 's'} signed out or behind`
  : 'Each AI CLI\'s version and sign-in, and GitHub, on each computer');

/** The computers the dialog lists (those with an AI CLI or a GitHub check), online first, then by name. */
export const clisDevices = (devices: readonly DeviceView[]): DeviceView[] =>
  devices.filter(d => d.clis.some(c => CLI_ORDER.includes(c.provider)) || d.github)
    .sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));

/** When a computer's CLIs and GitHub were last asked: the newest of their times. */
export function lastChecked(d: DeviceView): string | undefined {
  return [...d.clis.filter(c => CLI_ORDER.includes(c.provider)).map(c => c.health?.checkedAt), d.github?.checkedAt]
    .filter((t): t is string => !!t).sort().at(-1);
}

/** "Not checked: laptop (offline)." from Check now's answer, or '' when every computer was asked. */
export const notCheckedText = (notChecked: readonly { device: string; why: string }[]): string =>
  notChecked.length ? `Not checked: ${notChecked.map(n => `${n.device} (${n.why})`).join(', ')}.` : '';
