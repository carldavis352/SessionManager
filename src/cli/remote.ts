// `session-manager remote enable|disable|status|rotate-keys`: remote access for cloud AI apps
// (experimental, off by default). Writes manager.json's "remote" block and makes the signing keys
// in the data folder (this account only). The manager takes a change when it restarts.
import { stat } from 'node:fs/promises';
import { managerAddress } from '../mcp/client.ts';
import { isLoopbackHost } from '../shared/address.ts';
import { managerConfigPath, readConfigFile } from '../shared/config.ts';
import { isFullPath } from '../shared/executables.ts';
import { writeJsonAtomic } from '../shared/files.ts';
import { remoteSettings, publicOrigin, REMOTE_PORT } from '../shared/remoteconfig.ts';
import { ensureKeys, keysPath, readKeys } from '../manager/remote/keys.ts';
import type { RemoteView } from '../shared/protocol/index.ts';
import type { Args } from './args.ts';
import { UsageError } from './args.ts';
import { HOST_PATTERN, dataFolder, envFor, portOf, splitList } from './common.ts';
import type { CliContext } from './context.ts';

export const REMOTE_USAGE = `session-manager remote enable --public-url https://session.example.com (--proxy | --tls-cert <file> --tls-key <file>)
                             [--port 7445] [--host <address>] [--trust-proxy] [--redirect-uris <exact callback>,…] [--no-registration] [--dry-run]
session-manager remote disable [--dry-run]
session-manager remote status
session-manager remote rotate-keys [--dry-run]
  EXPERIMENTAL: lets cloud AI apps (a Claude custom connector, a ChatGPT connector) reach the session
  tools over the internet, through a listener of its own with OAuth sign-in. Off by default. Read
  docs/remote-access.md first. Restart the manager after a change.`;

export const REMOTE_VALUED = ['public-url', 'port', 'host', 'tls-cert', 'tls-key', 'redirect-uris', 'data-dir'];
export const REMOTE_SWITCHES = ['proxy', 'trust-proxy', 'no-registration', 'dry-run'];

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? { ...v as Record<string, unknown> } : {});
const exists = (path: string) => stat(path).then(s => s.isFile(), () => false);

async function managerFile(ctx: CliContext, args: Args): Promise<{ path: string; file: Record<string, unknown>; dir: string }> {
  const { dir } = dataFolder(ctx, args);
  const path = managerConfigPath(envFor(ctx, dir));
  const file = await readConfigFile(path);
  if (typeof file.dashboardToken !== 'string') throw new UsageError(`There is no manager here (no ${path}): run this on the manager's computer, or give --data-dir.`);
  return { path, file, dir };
}

const RESTART = 'Restart the manager to apply it: session-manager service restart --role manager';

async function enable(args: Args, ctx: CliContext): Promise<number> {
  const { path, file, dir } = await managerFile(ctx, args);
  const next = record(file.remote);
  next.enabled = true;

  const url = args.options.get('public-url') ?? (typeof next.publicUrl === 'string' ? next.publicUrl : undefined);
  if (!url) throw new UsageError('--public-url is needed: the https address cloud apps will reach it at, like https://session.example.com.');
  const origin = publicOrigin(url);
  if (!origin.origin) throw new UsageError(origin.problem!.replace('"remote.publicUrl"', '--public-url'));
  next.publicUrl = origin.origin;

  const cert = args.options.get('tls-cert');
  const key = args.options.get('tls-key');
  if (args.switches.has('proxy') && (cert || key)) throw new UsageError('Give --proxy or --tls-cert and --tls-key, not both.');
  if (!!cert !== !!key) throw new UsageError('--tls-cert and --tls-key go together.');
  if (cert && key) {
    for (const [name, file] of [['--tls-cert', cert], ['--tls-key', key]] as const) {
      if (!isFullPath(file)) throw new UsageError(`${name} must be a full path.`);
      if (!(await exists(file))) throw new UsageError(`${name}: there is no file at ${file}.`);
    }
    next.tls = { cert, key };
  } else if (args.switches.has('proxy')) {
    next.tls = 'proxy';
  } else if (next.tls === undefined) {
    throw new UsageError('How is it reached over TLS? Give --proxy (behind Caddy or Cloudflare Tunnel on this machine) or --tls-cert and --tls-key.');
  }

  const host = args.options.get('host');
  if (host !== undefined && !HOST_PATTERN.test(host)) throw new UsageError(`--host must be an address, not ${JSON.stringify(host.slice(0, 60))}.`);
  if (next.tls === 'proxy') {
    if (host !== undefined && !isLoopbackHost(host)) throw new UsageError('With --proxy it listens on this machine only (127.0.0.1): plain http never goes to the network.');
    next.host = host ?? (typeof next.host === 'string' && isLoopbackHost(next.host) ? next.host : '127.0.0.1');
  } else if (host !== undefined) {
    next.host = host;
  }
  const portText = args.options.get('port');
  if (portText !== undefined) {
    const port = portOf(portText);
    if (!port) throw new UsageError('--port must be a whole number from 1 to 65535.');
    next.port = port;
  }
  if (args.switches.has('trust-proxy')) next.trustProxy = true;
  if (args.switches.has('no-registration')) next.registration = false;
  if (args.options.has('redirect-uris')) next.allowedRedirectUris = splitList(args.options.get('redirect-uris'));

  const checked = remoteSettings(next);
  if (checked.problems.length) throw new UsageError(`These settings would not start:\n- ${checked.problems.join('\n- ')}`);
  const keys = keysPath(dir);
  const haveKeys = (await readKeys(keys)).length > 0;
  const summary = [
    `Remote access (EXPERIMENTAL, untested with real cloud services) for ${checked.publicUrl}/mcp`,
    `  listener: ${checked.tls === 'proxy' ? 'plain http on' : 'https on'} ${checked.host}:${checked.port}${checked.tls === 'proxy' ? ', behind your TLS proxy' : ''}`,
    `  apps may be sent back only to: ${checked.allowedRedirectUris.join(', ') || 'none (add callbacks with --redirect-uris)'}`,
    `  apps ${checked.registration ? 'may register themselves' : 'are added by you under Access'}`,
  ];
  if (args.switches.has('dry-run')) {
    ctx.out([`Would update ${path}:`, ...summary, haveKeys ? 'Its signing keys are there already.' : `Would make signing keys in ${keys}.`].join('\n'));
    return 0;
  }
  await writeJsonAtomic(path, { ...file, remote: next });
  const made = await ensureKeys(keys);
  ctx.out([
    `Updated ${path}.`, ...summary,
    made.written ? `Made signing keys in ${keys} (this account only).` : 'Its signing keys are there already.',
    '', 'Next:',
    `1. ${RESTART}`,
    checked.tls === 'proxy' ? `2. Point your TLS proxy for ${new URL(checked.publicUrl!).host} at http://${checked.host}:${checked.port} (docs/remote-access.md has Caddy and Cloudflare Tunnel examples).`
      : `2. Make sure ${new URL(checked.publicUrl!).host} reaches this computer on port ${checked.port}.`,
    `3. Add ${checked.publicUrl}/mcp as a custom connector in your AI app.`,
    "4. When you add the connector, first open Access → Remote AI connections → Allow a new connection in the dashboard, then approve the request whose code matches the one on the app's page.",
    '5. See and take back connections there too.',
  ].join('\n'));
  return 0;
}

async function disable(args: Args, ctx: CliContext): Promise<number> {
  const { path, file } = await managerFile(ctx, args);
  const remote = record(file.remote);
  if (remote.enabled !== true) {
    ctx.out('Remote access is off already.');
    return 0;
  }
  if (args.switches.has('dry-run')) {
    ctx.out(`Would turn remote access off in ${path} (its other settings, connections and keys are kept).`);
    return 0;
  }
  await writeJsonAtomic(path, { ...file, remote: { ...remote, enabled: false } });
  ctx.out(`Remote access is off in ${path}; connections and keys are kept for when it is on again (take connections back under Access).\n${RESTART}`);
  return 0;
}

async function status(args: Args, ctx: CliContext): Promise<number> {
  const { file, dir } = await managerFile(ctx, args);
  const c = remoteSettings(file.remote);
  const keys = await readKeys(keysPath(dir)).catch((e: Error) => e);
  const lines = [
    `Remote access (experimental): ${c.enabled ? 'on' : 'off'}`,
    `  address: ${c.publicUrl ? `${c.publicUrl}/mcp` : 'not set'}`,
    `  listener: ${c.host}:${c.port ?? REMOTE_PORT}, ${c.tls === 'proxy' ? 'plain http behind a TLS proxy' : c.tls ? 'https with its own certificate' : 'no TLS set'}${c.trustProxy ? ', trusting the proxy\'s X-Forwarded-For' : ''}`,
    `  callbacks allowed: ${c.allowedRedirectUris.join(', ') || 'none'}; self-registration ${c.registration ? 'on' : 'off'}`,
    `  rate limits: ${c.rateLimit.perMinute}/min per address, ${c.rateLimit.perClientPerMinute}/min per connection`,
    `  signing keys: ${keys instanceof Error ? keys.message : keys.length ? `${keys.length} (newest made ${keys[0]!.createdAt})` : 'none yet'}`,
  ];
  if (c.problems.length) lines.push(`  problems (it stays off):\n  - ${c.problems.join('\n  - ')}`);
  // What the running manager says: whether it started, and its connections.
  try {
    const res = await ctx.fetch(`${managerAddress(file)}/api/remote`, { headers: { authorization: `Bearer ${file.dashboardToken}` }, signal: AbortSignal.timeout(5_000) });
    const view = await res.json() as RemoteView;
    if (res.ok) {
      lines.push(`  running manager: ${view.grants?.length ?? 0} connection(s), ${view.clients?.length ?? 0} app(s) registered${view.problem ? `; not started: ${view.problem}` : ''}`);
      lines.push(view.window ? `  approval window: open until ${view.window.expiresAt}${view.window.app ? ` for ${view.window.app}` : ''}` : '  approval window: closed (open one under Access → Remote AI connections)');
      for (const r of view.requests ?? []) lines.push(`  waiting for approval: ${r.clientName} (code ${r.code}) from ${r.address}, back to ${r.redirectUri}`);
    }
  } catch {
    lines.push('  running manager: did not answer');
  }
  ctx.out(lines.join('\n'));
  return 0;
}

async function rotate(args: Args, ctx: CliContext): Promise<number> {
  const { dir } = await managerFile(ctx, args);
  const path = keysPath(dir);
  if (args.switches.has('dry-run')) {
    ctx.out(`Would put a new signing key first in ${path}, keeping only the one before it (tokens it signed work until they run out).`);
    return 0;
  }
  await ensureKeys(path, { rotate: true });
  ctx.out(`New signing key made in ${path}; the one before it still verifies tokens already issued (at most an hour), older ones are gone.\n${RESTART}`);
  return 0;
}

export async function remoteCommand(action: string | undefined, args: Args, ctx: CliContext): Promise<number> {
  if (args.words.length) throw new UsageError(`remote ${action} takes no words (${args.words[0]}).`);
  if (action === 'enable') return enable(args, ctx);
  if (action === 'disable') return disable(args, ctx);
  if (action === 'status') return status(args, ctx);
  if (action === 'rotate-keys') return rotate(args, ctx);
  throw new UsageError(`Unknown command: remote ${action ?? ''}`.trim());
}
