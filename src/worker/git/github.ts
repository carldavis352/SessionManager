// How this device reaches GitHub, for the CLIs view: whether git here has a GitHub login it can use
// without asking anyone (and whether GitHub takes it), so sessions can pull and push; and the
// GitHub CLI (gh): its version and sign-in. Asked with the AI CLIs: when the worker starts, every
// hour, and on Check now. It is asked as the worker, which is what its sessions get: on a Windows
// computer whose app starts at boot without the owner's password, Windows' saved logins may not
// be there for it. Nothing here changes git's or gh's settings. The login git would use is shown
// to GitHub only (to ask whose it is), and is never kept, logged or sent anywhere else.
import { spawn } from 'node:child_process';
import type { GithubHealth } from '../../shared/protocol/index.ts';
import { childEnv } from '../../shared/executables.ts';
import { runCli } from '../health.ts';
import type { Run } from '../health.ts';

/** What `git credential fill` gave for github.com: a login, or git's words for why there is none. */
export type Fill = (git: string) => Promise<{ username?: string; password?: string; said: string }>;

let last: GithubHealth | undefined;

/** What was found about GitHub here when last checked. */
export const githubHealth = (): GithubHealth | undefined => last;

/** git's credential helper for github.com, named for people. */
export function helperName(configured: string): string | undefined {
  const h = configured.trim().split('\n').filter(Boolean).at(-1)?.trim();
  if (!h) return undefined;
  if (/\bgh(\.exe)?["']?\s+auth\s+git-credential/i.test(h)) return 'gh';
  if (/manager/i.test(h)) return 'Git Credential Manager';
  if (/^store\b/.test(h)) return 'a saved file (git-credentials)';
  if (/^cache\b/.test(h)) return 'git\'s memory cache';
  if (/osxkeychain|libsecret|wincred|gnome-keyring/i.test(h)) return 'the system keychain';
  return h.split(/\s+/)[0]!.slice(0, 40);
}

/** What `gh auth status` says about github.com, in the words of gh 2.40 and later (and "as" before). */
export function ghSignIn(said: string): Pick<NonNullable<GithubHealth['gh']>, 'signedIn' | 'account' | 'scopes' | 'why'> {
  const ok = said.match(/✓\s*Logged in to github\.com (?:account|as) ([\w-]+)/);
  const failed = said.match(/X\s*Failed to log in to github\.com (?:account|as) ([\w-]+)/);
  const scopes = said.match(/Token scopes:\s*(.+)/)?.[1]?.trim();
  const scopeList = scopes && !/^none$/i.test(scopes) ? scopes.split(',').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean) : scopes ? [] : undefined;
  if (ok && (!failed || said.indexOf(ok[0]) < said.indexOf(failed[0]))) {
    return { signedIn: true, account: ok[1]!, ...(scopeList ? { scopes: scopeList } : {}) };
  }
  if (failed) {
    const why = said.slice(said.indexOf(failed[0])).split('\n').map(l => l.replace(/^\s*-\s*/, '').trim())
      .find(l => /token|expired|invalid|revoked/i.test(l) && !/^Token:/.test(l) && !/To re-authenticate/i.test(l));
    return { signedIn: false, account: failed[1]!, why: why?.slice(0, 160) ?? 'GitHub did not take its login' };
  }
  if (/not logged in/i.test(said)) return { signedIn: false, why: 'Not signed in' };
  if (/Timeout trying to log in/i.test(said)) return { why: 'Could not reach GitHub to check its login' };
  return {};
}

/** Asks git for the login it would use for github.com, with every prompt turned off. */
export const fillCredential: Fill = git => new Promise(resolve => {
  const env: Record<string, string> = { ...childEnv(), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  delete env.GIT_ASKPASS;
  delete env.SSH_ASKPASS;
  const child = spawn(git, ['-c', 'core.askPass=', '-c', 'credential.interactive=never', 'credential', 'fill'],
    { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  let err = '';
  const timer = setTimeout(() => { child.kill(); resolve({ said: 'git\'s login helper did not answer in time' }); }, 20_000);
  child.stdout.on('data', (d: Buffer) => { if (out.length < 20_000) out += d.toString('utf8'); });
  child.stderr.on('data', (d: Buffer) => { if (err.length < 20_000) err += d.toString('utf8'); });
  child.on('error', e => { clearTimeout(timer); resolve({ said: e.message }); });
  child.on('close', () => {
    clearTimeout(timer);
    const field = (k: string) => out.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1]?.trim();
    resolve({ username: field('username'), password: field('password'), said: err.trim().split('\n').at(-1)?.trim() ?? '' });
  });
  child.stdin.end('protocol=https\nhost=github.com\n\n');
});

/** git's login for github.com, as git would use it here, and whose GitHub says it is. */
async function gitLogin(git: string, run: Run, fill: Fill, fetcher: typeof fetch): Promise<NonNullable<GithubHealth['git']>> {
  const helper = helperName(await run(git, ['config', '--get-urlmatch', 'credential.helper', 'https://github.com'], 15_000).catch(() => ''));
  const named = helper ? { helper } : {};
  const login = await fill(git);
  if (!login.password) {
    if (/did not answer/.test(login.said)) return { ...named, why: login.said };
    return { ...named, signedIn: false, why: helper ? `${helper} has no GitHub login for it` : 'No GitHub login saved for it' };
  }
  try {
    const res = await fetcher('https://api.github.com/user', {
      headers: {
        authorization: `Basic ${Buffer.from(`${login.username ?? 'x-access-token'}:${login.password}`).toString('base64')}`,
        accept: 'application/vnd.github+json',
        'user-agent': 'git-access-check',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401) return { ...named, signedIn: false, why: 'GitHub refused its login (expired or revoked)' };
    if (!res.ok) return { ...named, why: `GitHub answered ${res.status}` };
    const user = await res.json() as { login?: unknown };
    const scopes = res.headers.get('x-oauth-scopes');
    return {
      ...named,
      signedIn: true,
      ...(typeof user.login === 'string' ? { account: user.login } : {}),
      // Fine-grained tokens and apps' tokens have no scopes to say; only classic and OAuth ones do.
      ...(scopes === null ? {} : { scopes: scopes.split(',').map(s => s.trim()).filter(Boolean) }),
    };
  } catch (e) {
    return { ...named, why: `Could not reach GitHub: ${(e as Error).message.slice(0, 100)}` };
  }
}

/** The GitHub CLI's version and sign-in. */
async function ghState(gh: string, run: Run): Promise<NonNullable<GithubHealth['gh']>> {
  const version = (await run(gh, ['--version'], 20_000).catch(() => '')).match(/gh version (\d+\.\d+(?:\.\d+)?)/)?.[1];
  const said = await run(gh, ['auth', 'status', '--hostname', 'github.com'], 30_000).catch((e: Error) => ({ error: e.message.slice(0, 160) }));
  return { ...(version ? { version } : {}), ...(typeof said === 'string' ? ghSignIn(said) : { why: said.error }) };
}

/** Looks again at git's GitHub login and at gh (where git and gh are installed), and keeps what it found. */
export async function checkGithub(git: string | undefined, gh: string | undefined,
  { run = runCli, fill = fillCredential, fetcher = fetch }: { run?: Run; fill?: Fill; fetcher?: typeof fetch } = {}): Promise<GithubHealth> {
  const [gitPart, ghPart] = await Promise.all([
    git ? gitLogin(git, run, fill, fetcher).catch((e: Error) => ({ why: e.message.slice(0, 160) })) : Promise.resolve(undefined),
    gh ? ghState(gh, run).catch((e: Error) => ({ why: e.message.slice(0, 160) })) : Promise.resolve(undefined),
  ]);
  last = {
    checkedAt: new Date().toISOString(),
    ...(gitPart ? { git: gitPart } : {}),
    ...(ghPart ? { gh: ghPart } : {}),
  };
  return last;
}
