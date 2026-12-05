// `session-manager worker join <manager> <code>`: joins this computer with a pairing code from the
// owner. Everything is checked first (the address, the code, the folders); then the code is sent,
// once, over the worker socket, and the manager answers with this computer's own token, which is
// kept where the worker keeps it (this account only). worker.json is written (0600) with no token
// in it, the connection is tried with the new token, and the service is offered.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import WebSocket from 'ws';
import { addressProblem, safeUrl } from '../shared/address.ts';
import { expandHome, readConfigFile, workerConfigPath } from '../shared/config.ts';
import { isFullPath } from '../shared/executables.ts';
import { writeJsonAtomic } from '../shared/files.ts';
import { PAIRING_PREFIX, cleanDeviceName, groupCode, normalizeCode } from '../shared/pairing.ts';
import type { WorkerMessage } from '../shared/protocol/index.ts';
import { deviceInfoBuilder } from '../worker/device.ts';
import { DeviceToken } from '../worker/devicetoken.ts';
import { uploadsFolder } from '../worker/files/uploads.ts';
import { WorkerStateFile } from '../worker/state.ts';
import type { Args } from './args.ts';
import { UsageError } from './args.ts';
import { confirm, dataFolder, envFor, exists, splitList, tailnet } from './common.ts';
import type { CliContext } from './context.ts';

export const JOIN_USAGE = `session-manager worker join <manager-address> <pairing-code> [options]
  --roots <a,b>      folders sessions may run in (default: ~/github when it exists)
  --name <name>      how the dashboard names this computer (default: its tailnet or host name)
  --data-dir <dir>   where its settings and token go (default: ~/.session-manager)
  --service          install it as a service afterwards without asking; --no-service: do not
  --allow-insecure   allow plain http to an address outside this computer and the tailnet
  --dry-run          check everything and say what would be done; the code is not used`;

/** The manager's worker socket from the address as the dashboard is opened (http, https, ws or wss). */
export function workerSocketUrl(text: string, allowInsecure = false): string {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    throw new UsageError(`"${safeUrl(text).slice(0, 100)}" is not an address: give it as the dashboard is opened, like http://manager.example.ts.net:7400.`);
  }
  const web = new URL(url.href);
  if (url.protocol === 'ws:' || url.protocol === 'wss:') web.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  const problem = addressProblem(web.href, allowInsecure);
  if (problem) throw new UsageError(problem);
  url.protocol = web.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/worker';
  url.search = '';
  url.hash = '';
  return url.href;
}

const REFUSED: Record<number, string> = {
  401: 'The manager did not take that code: it is wrong, used already, or ran out. Make a new one (Access → Computers → Add a computer).',
  421: 'The manager does not answer to that name. Use the address the dashboard is opened with, or add the name to "publicNames" in its manager.json.',
  429: 'Too many wrong codes were tried lately: wait 15 minutes, then try again with a new code.',
};

interface Paired {
  token: string;
  /** Tells the manager the token is kept, then closes. */
  done(): Promise<void>;
}

/** Sends the code with a hello and waits for this computer's token. */
export function redeemCode(url: string, code: string, hello: WorkerMessage, timeoutMs = 30_000): Promise<Paired> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      headers: { authorization: `Bearer ${PAIRING_PREFIX}${code}` },
      handshakeTimeout: 15_000,
      perMessageDeflate: false,
      maxPayload: 64 * 1024 * 1024,
    });
    let settled = false;
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.terminate();
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail('The manager did not send this computer its token in time.'), timeoutMs);
    ws.on('unexpected-response', (_req, res) => fail(REFUSED[res.statusCode ?? 0] ?? `The manager refused the connection (status ${res.statusCode}).`));
    ws.on('error', e => fail(`Cannot reach the manager at ${safeUrl(url)} (${(e as NodeJS.ErrnoException).code ?? 'the connection failed'}).`));
    ws.on('open', () => ws.send(JSON.stringify(hello)));
    ws.on('close', () => fail('The manager closed the connection before sending a token. Is this computer connected already with a token of its own? Its worker is then running: stop it, or leave it as it is.'));
    ws.on('message', raw => {
      let m: { type?: unknown; token?: unknown; deviceId?: unknown };
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (settled || m.type !== 'enrolled' || typeof m.token !== 'string' || !/^smd_[\w-]{20,200}$/.test(m.token)) return;
      if (hello.type !== 'hello' || m.deviceId !== hello.device.id) return;
      settled = true;
      clearTimeout(timer);
      const deviceId = m.deviceId;
      resolve({
        token: m.token,
        done: () => new Promise(finish => {
          ws.removeAllListeners('close');
          ws.send(JSON.stringify({ type: 'enrolledAck', deviceId }), () => setTimeout(() => { ws.close(); finish(); }, 300));
        }),
      });
    });
  });
}

/** Opens the worker socket with a token and closes it again: whether the manager takes it. */
export function tryToken(url: string, token: string, timeoutMs = 15_000): Promise<string | undefined> {
  return new Promise(resolve => {
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` }, handshakeTimeout: timeoutMs, perMessageDeflate: false });
    ws.on('unexpected-response', (_req, res) => { resolve(`the manager answered ${res.statusCode}`); ws.terminate(); });
    ws.on('error', e => resolve((e as NodeJS.ErrnoException).code ?? 'the connection failed'));
    ws.on('open', () => { resolve(undefined); ws.close(); });
  });
}

async function rootsFor(ctx: CliContext, args: Args, before: unknown): Promise<string[]> {
  const given = splitList(args.options.get('roots'));
  let roots = given.map(r => expandHome(r, ctx.home));
  if (!roots.length && Array.isArray(before) && before.every(r => typeof r === 'string')) roots = (before as string[]).map(r => expandHome(r, ctx.home));
  if (!roots.length && await exists(join(ctx.home, 'github'))) roots = [join(ctx.home, 'github')];
  if (!roots.length) {
    const answer = args.switches.has('dry-run') ? undefined : await ctx.ask('Which folders may sessions run in? Full paths, comma-separated: ');
    roots = splitList(answer).map(r => expandHome(r, ctx.home));
  }
  if (!roots.length) throw new UsageError('Which folders may sessions run in? Give them with --roots (like --roots ~/work,~/projects).');
  const relative = roots.find(r => !isFullPath(r));
  if (relative) throw new UsageError(`--roots are full paths (or start with ~), not ${JSON.stringify(relative.slice(0, 200))}.`);
  return roots;
}

export async function workerJoin(args: Args, ctx: CliContext, installService: (role: 'worker', dataFlag: string[]) => Promise<number>): Promise<number> {
  const [address, codeText, ...more] = args.words;
  if (!address || !codeText || more.length) throw new UsageError(`Give the manager's address and the pairing code:\n${JOIN_USAGE}`);
  const allowInsecure = args.switches.has('allow-insecure') || ctx.env.SM_ALLOW_INSECURE === '1';
  const url = workerSocketUrl(address, allowInsecure);
  const code = normalizeCode(codeText);
  if (!code) throw new UsageError('That is not a pairing code: it is 16 letters and digits, like ABCD-EFGH-JKMN-PQRS.');
  const name = args.options.get('name');
  if (name !== undefined && !cleanDeviceName(name)) throw new UsageError('--name is letters, digits, spaces, dots and dashes, at most 40.');
  const { dir, custom } = dataFolder(ctx, args);
  const configPath = workerConfigPath(envFor(ctx, dir));
  const before = await readConfigFile(configPath);
  const roots = await rootsFor(ctx, args, before.roots);
  // The shared token belongs to the manager it was for: kept only when joining that one again.
  const { token: oldToken, ...kept } = before;
  const config: Record<string, unknown> = {
    ...kept, managerUrl: url, roots,
    ...(name ? { deviceName: name } : {}),
    ...(before.discover === undefined ? { discover: 'approved' } : {}),
    ...(typeof oldToken === 'string' && before.managerUrl === url ? { token: oldToken } : {}),
  };

  if (args.switches.has('dry-run')) {
    ctx.out(`Would join ${safeUrl(url)} with code ${groupCode(code)}, keep this computer's token in ${join(dir, 'device')}, and write ${configPath}:`);
    ctx.out(JSON.stringify(config, null, 2));
    return 0;
  }

  const state = await WorkerStateFile.open(join(dir, 'worker-state.json'));
  const self = (await tailnet(ctx))?.self;
  const device = await deviceInfoBuilder({
    deviceId: state.deviceId, deviceName: name ?? (typeof before.deviceName === 'string' ? before.deviceName : undefined), roots,
    uploadFolder: uploadsFolder(undefined, ctx.home), sessionTools: before.sessionTools !== false, clis: () => [],
    tailscale: async () => (self ? { self, devices: [self] } : undefined),
  })();
  ctx.out(`Joining ${safeUrl(url)} as ${device.name}...`);
  const paired = await redeemCode(url, code, { type: 'hello', device, sessions: [] });
  const tokens = new DeviceToken(dir);
  await tokens.save(paired.token, ctx.platform);
  await paired.done();
  await writeJsonAtomic(configPath, config);
  ctx.out(`Joined. This computer's token is kept in ${join(dir, 'device')} (this account only); wrote ${configPath}.`);
  ctx.out(`Sessions may run in: ${roots.join(', ')}`);

  const problem = await tryToken(url, (await readFile(join(dir, 'device', 'token'), 'utf8')).trim());
  ctx.out(problem ? `Warning: connecting again with the new token failed (${problem}).` : 'Connection checked: the manager takes this computer\'s token.');

  const dataFlag = custom ? ['--data-dir', dir] : [];
  const wantService = args.switches.has('service') ? true : args.switches.has('no-service') ? false
    : await confirm(ctx, 'Install the worker as a service now, so it starts by itself?', false);
  if (wantService) return installService('worker', dataFlag);
  ctx.out(`To start it by itself: session-manager service install --role worker${custom ? ` --data-dir ${dir}` : ''}`);
  ctx.out(`Or run it now: node ${join(ctx.appDir, 'src', 'worker', 'main.ts')}`);
  return 0;
}
