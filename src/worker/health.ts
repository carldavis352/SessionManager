// What each AI CLI on this device says about itself, for the CLIs view on the dashboard: its
// version, a newer one where its own update check found one, and whether it is signed in (and as
// whom). Asked when the worker starts, every hour, and when the owner asks (Check now). Nothing
// here changes a CLI: only its --version, its sign-in status and update check, and its own files.
import { join } from 'node:path';
import type { CliHealth, CliInfo, ProviderName } from '../shared/protocol/index.ts';
import { childEnv } from '../shared/executables.ts';
import { readJson } from '../shared/files.ts';
import { agyHome } from '../shared/transcripts/index.ts';
import { agySignedIn, codexHome } from './models.ts';
import { resolveCommand, spawnCommand } from './sessions/shim.ts';

export type Run = (path: string, args: string[], timeoutMs: number) => Promise<string>;
type Check = (path: string, home: string, dataDir: string, run: Run) => Promise<Omit<CliHealth, 'checkedAt'>>;

const checked = new Map<ProviderName, CliHealth>();

/** What was found for a CLI when it was last checked. */
export const cliHealth = (provider: ProviderName): CliHealth | undefined => checked.get(provider);

const read = (file: string): Promise<any> => readJson(file);

/** The first JSON object in what a CLI printed (some print a line before it). */
function jsonIn(out: string): any {
  const start = out.indexOf('{');
  if (start < 0) return undefined;
  try { return JSON.parse(out.slice(start, out.lastIndexOf('}') + 1)); } catch { return undefined; }
}

async function version(path: string, run: Run): Promise<string | undefined> {
  return (await run(path, ['--version'], 20_000)).match(/\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/)?.[0];
}

const plans: Record<string, string> = { max: 'Max', pro: 'Pro', team: 'Team', enterprise: 'Enterprise' };

const checks: Partial<Record<ProviderName, Check>> = {
  // claude auth status --json: { loggedIn, email, subscriptionType, loginExpiresAt, … } (Claude Code 2.1).
  async claude(path, home, _dataDir, run) {
    const s = jsonIn(await run(path, ['auth', 'status', '--json'], 30_000));
    const channel = (await read(join(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'settings.json')))?.autoUpdatesChannel;
    // Whether this version takes --remote-control, as its own help lists it (unknown when that fails).
    const help = await run(path, ['--help'], 20_000).catch(() => '');
    return {
      version: await version(path, run),
      channel: channel === 'stable' ? 'stable' : 'latest',
      ...(help.includes('--print') ? { remoteControl: help.includes('--remote-control') } : {}),
      ...(typeof s?.loggedIn === 'boolean' ? { signedIn: s.loggedIn } : {}),
      ...(s?.loggedIn ? { account: [s.email, plans[s.subscriptionType] ?? s.subscriptionType].filter(x => typeof x === 'string' && x).join(' · ') } : {}),
      ...(s?.loggedIn && typeof s.loginExpiresAt === 'string' ? { signedInUntil: s.loginExpiresAt } : {}),
    };
  },
  // codex login status: "Logged in using ChatGPT" / "Not logged in"; its own update check in version.json.
  async codex(path, home, _dataDir, run) {
    const said = await run(path, ['login', 'status'], 20_000);
    const signedIn = /not logged in/i.test(said) ? false : /logged in/i.test(said) ? true : undefined;
    const latest = (await read(join(codexHome(home), 'version.json')))?.latest_version;
    const how = signedIn ? said.match(/logged in using ([^\r\n]+)/i)?.[1]?.trim() : undefined;
    return {
      version: await version(path, run),
      ...(typeof latest === 'string' ? { latest } : {}),
      ...(signedIn === undefined ? {} : { signedIn }),
      ...(how ? { account: how } : {}),
    };
  },
  // Grok keeps its sign-in in auth.json (by issuer and user); grok update --check --json says whether it is behind.
  async grok(path, home, _dataDir, run) {
    const auth = await read(join(home, '.grok', 'auth.json'));
    const signedInAs = auth && typeof auth === 'object'
      ? Object.values(auth).find((e: any) => e && typeof e === 'object' && (e.refresh_token || e.key)) as any
      : undefined;
    const update = jsonIn(await run(path, ['update', '--check', '--json'], 30_000).catch(() => ''));
    return {
      version: await version(path, run),
      ...(typeof update?.latestVersion === 'string' ? { latest: update.latestVersion } : {}),
      ...(typeof update?.error === 'string' && update.error ? { updateNote: update.error } : {}),
      signedIn: !!signedInAs,
      ...(signedInAs && typeof signedInAs.email === 'string' ? { account: signedInAs.email } : {}),
    };
  },
  // agy says it is signed out when asked for its models (models.ts, refreshAgyModels); its updater
  // notes how its last look for a new version went.
  async agy(path, home, dataDir, run) {
    const v = await version(path, run);
    const signedIn = await agySignedIn(dataDir);
    const updater = await read(join(agyHome(home), 'updater', 'update_status.json'));
    return {
      version: v,
      ...(updater?.success === true && /latest/i.test(String(updater.message)) && v ? { latest: v } : {}),
      ...(updater?.success === false && updater.message ? { updateNote: String(updater.message).slice(0, 200) } : {}),
      ...(signedIn === undefined ? {} : { signedIn }),
    };
  },
  async hermes(path, _home, _dataDir, run) {
    return { version: await version(path, run) };
  },
};

/** Asks each AI CLI here about itself, one after another. */
export async function checkClis(clis: CliInfo[], home: string, dataDir: string, run: Run = runCli): Promise<void> {
  for (const c of clis) {
    const check = checks[c.provider];
    if (!check) continue;
    try {
      checked.set(c.provider, { checkedAt: new Date().toISOString(), ...(await check(c.path, home, dataDir, run)) });
    } catch (e) {
      checked.set(c.provider, { checkedAt: new Date().toISOString(), error: (e as Error).message.slice(0, 200) });
    }
  }
  for (const provider of [...checked.keys()]) if (!clis.some(c => c.provider === provider)) checked.delete(provider);
}

/**
 * Runs a CLI for what it prints (both streams), without a window, with the sessions' environment.
 * A Windows .cmd shim is run as what it starts, or through cmd.exe only when its path and these
 * fixed words are safe there (shim.ts).
 */
export async function runCli(path: string, args: string[], timeoutMs: number): Promise<string> {
  const command = await resolveCommand(path, args);
  return new Promise((resolve, reject) => {
    const child = spawnCommand(command, { env: childEnv() });
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${args.join(' ')} did not answer in time`)); }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => { if (out.length < 100_000) out += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { if (out.length < 100_000) out += d.toString('utf8'); });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', () => { clearTimeout(timer); resolve(out); });
  });
}
