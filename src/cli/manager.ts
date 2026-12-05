// `session-manager manager init` writes manager.json (asking for what is not given, when someone is
// there to answer) and says what to do next; `session-manager manager pair` makes a pairing code
// for a new computer through the manager running here, and prints the command that joins it.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { managerAddress } from '../mcp/client.ts';
import { safeUrl } from '../shared/address.ts';
import { DEFAULT_PORT, initManagerConfig, managerConfigPath, readConfigFile } from '../shared/config.ts';
import { writeJsonAtomic } from '../shared/files.ts';
import { DEFAULT_PAIRING_MINUTES, cleanDeviceName, joinCommands, parseMinutes } from '../shared/pairing.ts';
import type { Args } from './args.ts';
import { UsageError } from './args.ts';
import { HOST_PATTERN, dataFolder, envFor, exists, portOf, splitList, tailnet } from './common.ts';
import type { CliContext } from './context.ts';

export const MANAGER_USAGE = `session-manager manager init [--port 7400] [--host 127.0.0.1] [--public-names a,b] [--data-dir <folder>] [--yes] [--force]
  writes manager.json (this account only) and says what to do next; an existing one keeps its tokens
  unless --force (then every computer has to join again)

session-manager manager pair [--name <computer>] [--ttl 15m] [--url <address>] [--device <id>]
  makes a one-time pairing code for a new computer (or, with --device, to re-pair that known one)
  and prints the command that joins it`;

const DEFAULT_HTTPS_PORT = 7443;

async function askFor(ctx: CliContext, args: Args, question: string, fallback: string): Promise<string> {
  if (args.switches.has('yes')) return fallback;
  return (await ctx.ask(`${question} [${fallback}] `)) || fallback;
}

export async function managerInit(args: Args, ctx: CliContext): Promise<number> {
  if (args.words.length) throw new UsageError(`manager init takes no words (${args.words[0]}): see session-manager help.`);
  const { dir, custom } = dataFolder(ctx, args);
  const env = envFor(ctx, dir);
  const path = managerConfigPath(env);
  const before = await exists(path) ? await readConfigFile(path) : undefined;

  const portText = args.options.get('port') ?? await askFor(ctx, args, 'Port the manager listens on', String(before?.port ?? DEFAULT_PORT));
  const port = portOf(portText);
  if (!port) throw new UsageError(`The port must be a whole number from 1 to 65535, not ${JSON.stringify(portText.slice(0, 20))}.`);
  const host = args.options.get('host') ?? await askFor(ctx, args,
    'Address it listens on (127.0.0.1 behind tailscale serve; a Tailscale IP to listen on the tailnet directly)', String(before?.host ?? '127.0.0.1'));
  if (!HOST_PATTERN.test(host)) throw new UsageError(`--host must be an address or a name, not ${JSON.stringify(host.slice(0, 60))}.`);
  const namesText = args.options.get('public-names') ?? await askFor(ctx, args,
    'Other names browsers use for it, comma-separated (blank: its own and its tailnet name only)', Array.isArray(before?.publicNames) ? before.publicNames.join(',') : '');
  const publicNames = splitList(namesText);
  const bad = publicNames.find(n => !HOST_PATTERN.test(n));
  if (bad) throw new UsageError(`${JSON.stringify(bad.slice(0, 60))} is not a host name.`);
  const httpsPort = portOf(args.options.get('https-port') ?? String(port === DEFAULT_PORT ? DEFAULT_HTTPS_PORT : port + 43));
  if (!httpsPort) throw new UsageError('--https-port must be a whole number from 1 to 65535.');

  const fresh = !before || args.switches.has('force');
  if (args.switches.has('dry-run')) {
    ctx.out(`Would ${fresh ? 'write a new' : 'update'} ${path}: port ${port}, host ${host}${publicNames.length ? `, names ${publicNames.join(', ')}` : ''}${fresh ? ', with fresh tokens' : ', keeping its tokens'}.`);
    return 0;
  }
  // The folder is this account's alone before anything goes in it (on Windows by its ACL; elsewhere 0700).
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (ctx.platform === 'win32') await ctx.restrict(dir);
  let dashboardToken: string | undefined;
  if (fresh) {
    const config = await initManagerConfig(path, env, { host, port, publicNames });
    dashboardToken = config.dashboardToken;
    ctx.out(`Wrote ${path} (readable by this account only).`);
  } else {
    const next: Record<string, unknown> = { ...before, host, port };
    if (publicNames.length) next.publicNames = publicNames;
    else delete next.publicNames;
    await writeJsonAtomic(path, next);
    ctx.out(`Updated ${path}; its tokens are as they were.`);
  }
  // The https address computers can join over (the tailscale serve line below), for `manager pair`.
  const serving = ['127.0.0.1', 'localhost', '::1'].includes(host);
  const saved = await readConfigFile(path);
  if (serving) saved.httpsPort = httpsPort;
  else delete saved.httpsPort;
  await writeJsonAtomic(path, saved);

  const status = await tailnet(ctx);
  const name = status?.self?.dnsName ?? 'manager.example.ts.net';
  const dataFlag = custom ? ` --data-dir ${dir}` : '';
  const lines = [''];
  if (dashboardToken) {
    lines.push('Dashboard token (sign in with it once, then set a password under Access; it stays in manager.json):', `  ${dashboardToken}`, '');
  }
  lines.push('Next:');
  let step = 1;
  if (serving) {
    lines.push(`${step++}. Make it reachable on your tailnet (plain http inside the tailnet, and https for phones):`,
      `     sudo tailscale serve --bg --tcp=${port} tcp://127.0.0.1:${port}`,
      `     sudo tailscale serve --bg --https=${httpsPort} http://127.0.0.1:${port}`,
      `   Then it is http://${name}:${port} and https://${name}:${httpsPort}.`);
  }
  if (!(await exists(join(ctx.appDir, 'web', 'dist', 'index.html')))) {
    lines.push(`${step++}. Build the dashboard once: npm run build:web (in ${ctx.appDir})`);
  }
  lines.push(`${step++}. Run it as a service: session-manager service install --role manager${dataFlag}`,
    `${step++}. Add a computer: session-manager manager pair --name workstation${dataFlag}   (or Access → Computers → Add a computer)`);
  if (custom) lines.push('', `This manager keeps its files in ${dir}: give --data-dir (or SM_DATA_DIR) to the other commands for it.`);
  for (const line of lines) ctx.out(line);
  return 0;
}

/** Where a new computer reaches this manager: --url, else its tailnet name over https when it is served so, else plain http (tailnet only). */
async function joinUrl(ctx: CliContext, args: Args, file: Record<string, unknown>): Promise<string> {
  const given = args.options.get('url')?.trim();
  if (given) return given.replace(/\/+$/, '');
  const port = typeof file.port === 'number' ? file.port : DEFAULT_PORT;
  const self = (await tailnet(ctx))?.self;
  if (self?.dnsName && typeof file.httpsPort === 'number') return `https://${self.dnsName}:${file.httpsPort}`;
  const name = self?.dnsName ?? self?.ip;
  return name ? `http://${name}:${port}` : `http://manager.example.ts.net:${port}`;
}

export async function managerPair(args: Args, ctx: CliContext): Promise<number> {
  const { dir, custom } = dataFolder(ctx, args);
  const file = await readConfigFile(managerConfigPath(envFor(ctx, dir)));
  if (typeof file.dashboardToken !== 'string') {
    throw new UsageError(`There is no manager here (no ${managerConfigPath(envFor(ctx, dir))}). Run this on the manager's computer${custom ? '' : ', or give --data-dir'}.`);
  }
  const ttl = args.options.get('ttl') ?? `${DEFAULT_PAIRING_MINUTES}m`;
  const minutes = parseMinutes(ttl);
  if (!minutes) throw new UsageError('--ttl is minutes or hours, like 15m or 2h (at most 24h).');
  const name = args.options.get('name');
  if (name !== undefined && !cleanDeviceName(name)) throw new UsageError('--name is letters, digits, spaces, dots and dashes, at most 40.');
  const device = args.options.get('device');
  if (device !== undefined && !/^[\w-]{1,80}$/.test(device)) throw new UsageError('--device is a computer\'s id, as Access → Computers shows it.');

  const local = managerAddress(file);
  let res: Response;
  try {
    res = await ctx.fetch(`${local}/api/access/pairing`, {
      method: 'POST',
      headers: { authorization: `Bearer ${file.dashboardToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ minutes, ...(name ? { name } : {}), ...(device ? { deviceId: device } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error(`The manager at ${safeUrl(local)} did not answer. Is it running? (session-manager service status --role manager)`);
  }
  const body = await res.json().catch(() => ({})) as { code?: string; expiresAt?: string; error?: string };
  if (!res.ok || typeof body.code !== 'string') throw new Error(`The manager did not make a code: ${body.error ?? `status ${res.status}`}`);

  const url = await joinUrl(ctx, args, file);
  const version = await readFile(join(ctx.appDir, 'package.json'), 'utf8').then(t => String(JSON.parse(t).version ?? ''), () => '');
  const commands = joinCommands(url, name, version);
  const until = body.expiresAt ? new Date(body.expiresAt).toLocaleTimeString() : `${minutes} minutes from now`;
  ctx.out([
    `Pairing code${name ? ` for ${name}` : ''}: ${body.code}`,
    `Good once, until ${until}${device ? `, and only for the computer ${device} (re-pairing it)` : ', for a computer new to this manager'}. Whoever has it can join a computer, so pass it on privately.`,
    'Each command below asks for the code: it is never put on a command line.',
    '',
    'On a Windows computer: run the Session Manager installer, choose Worker, and enter the address (a window asks for the code); or, with it installed:',
    `  ${commands.windows}`,
    '',
    'On Linux, a Raspberry Pi or a Mac:',
    ...commands.linux.split('\n').map(l => `  ${l}`),
    '',
    `Manager address used: ${url}${args.options.has('url') ? '' : ' (give --url if computers reach it by another address)'}`,
  ].join('\n'));
  return 0;
}
