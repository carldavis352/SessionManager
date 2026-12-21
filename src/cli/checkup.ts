// `session-manager doctor`: whether this computer's part can run, line by line: Node, the settings,
// the manager answering, Tailscale, the AI CLIs, and the service. `session-manager update` says how
// to bring this copy up to date (it changes nothing itself).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { managerAddress } from '../mcp/client.ts';
import { failureReason, safeUrl } from '../shared/address.ts';
import { ConfigError, loadManagerConfig, loadWorkerConfig, managerConfigPath, readConfigFile, workerConfigPath } from '../shared/config.ts';
import type { Args } from './args.ts';
import type { Role } from './common.ts';
import { dataFolder, envFor, exists, tailnet } from './common.ts';
import type { CliContext } from './context.ts';
import { tryToken } from './join.ts';
import { defaultServiceName, stoppedSince } from './service/index.ts';
import { taskName } from './service/windows.ts';

const CLIS = ['claude', 'codex', 'grok', 'agy', 'hermes'];

type Mark = 'ok' | 'warn' | 'FAIL';

async function serviceState(ctx: CliContext, role: Role, dataDir: string): Promise<[Mark, string]> {
  const name = defaultServiceName(role);
  const since = await stoppedSince(dataDir, role, ctx.platform);
  if (since) return ['warn', `the ${role}'s service was stopped on purpose (service stop, ${since}): session-manager service start --role ${role}`];
  if (ctx.platform === 'win32') {
    const task = taskName({ name } as Parameters<typeof taskName>[0]);
    const found = await ctx.capture('schtasks.exe', ['/Query', '/TN', task, '/FO', 'LIST']);
    if (found.code !== 0) return ['warn', `not installed as a scheduled task ("${task}"): session-manager service install --role ${role}`];
    const status = /Status:\s*(.+)/.exec(found.output)?.[1]?.trim() ?? 'unknown';
    return [status === 'Running' ? 'ok' : 'warn', `scheduled task "${task}": ${status}`];
  }
  if (ctx.platform === 'darwin') {
    const found = await ctx.capture('launchctl', ['print', `gui/${ctx.uid ?? 501}/${name}`]);
    if (found.code !== 0) return ['warn', `not installed as a LaunchAgent: session-manager service install --role ${role}`];
    const state = /state = (\w+)/.exec(found.output)?.[1] ?? 'unknown';
    return [state === 'running' ? 'ok' : 'warn', `LaunchAgent ${name}: ${state}`];
  }
  for (const scope of [[], ['--user']]) {
    const found = await ctx.capture('systemctl', [...scope, 'is-active', name]);
    const state = found.output.trim().split('\n')[0] || 'unknown';
    if (state === 'active') return ['ok', `${scope.length ? 'user' : 'system'} service ${name}: active`];
    if (state !== 'inactive' && state !== 'unknown' && !/could not be found|not-found/.test(found.output)) return ['warn', `${scope.length ? 'user' : 'system'} service ${name}: ${state}`];
  }
  return ['warn', `not running as a service: session-manager service install --role ${role}`];
}

export async function systemDoctor(args: Args, ctx: CliContext): Promise<number> {
  const { dir } = dataFolder(ctx, args);
  const env = envFor(ctx, dir);
  const marks: Mark[] = [];
  const say = (mark: Mark, text: string) => { marks.push(mark); ctx.out(`${mark.padEnd(4)}  ${text}`); };

  const major = Number(process.versions.node.split('.')[0]);
  say(major >= 24 ? 'ok' : 'FAIL', `Node ${process.versions.node}${major >= 24 ? '' : ': Session Manager needs Node 24 or newer'} (${ctx.node})`);
  say('ok', `Session Manager in ${ctx.appDir}, data in ${dir}`);

  const roles: Role[] = [];
  if (await exists(managerConfigPath(env))) roles.push('manager');
  if (await exists(workerConfigPath(env))) roles.push('worker');
  if (!roles.length) say('FAIL', `No manager.json or worker.json in ${dir}: run session-manager manager init, or session-manager worker join <manager> <code>.`);

  for (const role of roles) {
    if (role === 'manager') {
      try {
        const config = await loadManagerConfig(managerConfigPath(env), env);
        say('ok', `manager.json: port ${config.port} on ${config.host}`);
        if (config.trustedProxies?.length) say('ok', `Believes the forwarding headers of the proxies at ${config.trustedProxies.join(', ')}`);
        else if (config.publicNames?.length && !['127.0.0.1', '::1', 'localhost'].includes(config.host)) {
          say('warn', 'Browsers behind an HTTPS reverse proxy on another computer cannot sign in ("Not from this page") until the proxy\'s address is in "trustedProxies"; ignore this if there is none.');
        }
        const url = managerAddress(await readConfigFile(managerConfigPath(env)));
        try {
          await ctx.fetch(`${url}/manifest.webmanifest`, { signal: AbortSignal.timeout(5_000) });
          say('ok', `The manager answers at ${url}`);
        } catch (e) {
          say('FAIL', `The manager does not answer at ${url} (${failureReason(e)}): is it running?`);
        }
        if (!(await exists(join(ctx.appDir, 'web', 'dist', 'index.html')))) say('warn', `The dashboard is not built: npm run build:web in ${ctx.appDir}`);
      } catch (e) {
        say('FAIL', e instanceof ConfigError ? e.message : `manager.json: ${(e as Error).message}`);
      }
    } else {
      const token = await readFile(join(dir, 'device', 'token'), 'utf8').then(t => t.trim(), () => '');
      try {
        const config = await loadWorkerConfig(workerConfigPath(env), env, { paired: !!token });
        say('ok', `worker.json: manager ${safeUrl(config.managerUrl)}, ${config.roots.length} approved folder(s)`);
        say(token ? 'ok' : 'warn', token ? 'This computer has its own token' : 'No token of its own yet: it waits for approval under Access when it connects');
        const problem = await tryToken(config.managerUrl, token || config.token, 10_000);
        say(problem ? 'FAIL' : 'ok', problem ? `The manager did not take this computer's token (${problem})` : 'The manager takes this computer\'s token');
      } catch (e) {
        say('FAIL', e instanceof ConfigError ? e.message : `worker.json: ${(e as Error).message}`);
      }
      const found: string[] = [];
      for (const cli of CLIS) if (await ctx.which(cli)) found.push(cli);
      say(found.length ? 'ok' : 'warn', found.length ? `AI CLIs found: ${found.join(', ')}` : 'No AI CLI found on PATH (claude, codex, grok, agy, hermes)');
    }
    const [mark, text] = await serviceState(ctx, role, dir);
    say(mark, text);
  }

  const status = await tailnet(ctx);
  say(status?.self ? 'ok' : 'warn', status?.self ? `Tailscale: this computer is ${status.self.dnsName ?? status.self.name}${status.self.ip ? ` (${status.self.ip})` : ''}` : 'Tailscale is not installed or not connected');
  return marks.includes('FAIL') ? 1 : 0;
}

export async function updateHint(args: Args, ctx: CliContext): Promise<number> {
  const { dir, custom } = dataFolder(ctx, args);
  const env = envFor(ctx, dir);
  const roles: Role[] = [];
  if (await exists(managerConfigPath(env))) roles.push('manager');
  if (await exists(workerConfigPath(env))) roles.push('worker');
  const data = custom ? ` --data-dir ${dir}` : '';
  const restart = (roles.length ? roles : ['worker' as Role]).map(r => `session-manager service restart --role ${r}${data}`);
  if (await exists(join(ctx.appDir, '..', 'node', 'node.exe'))) {
    ctx.out('This copy came with the Windows installer. Download the newest Session Manager setup from the project\'s Releases page and run it: it keeps your settings and starts the service again.');
    return 0;
  }
  const git = await exists(join(ctx.appDir, '.git'));
  ctx.out([
    `To update this copy (${ctx.appDir}):`,
    git ? `  git -C ${ctx.appDir} pull --ff-only` : `  bash ${join(ctx.appDir, 'deploy', 'install.sh')} update   (downloads the newest release over this one)`,
    ...(roles.includes('manager')
      ? [`  cd ${ctx.appDir} && npm ci && npm run build:web && npm prune --omit=dev`]
      : [`  cd ${ctx.appDir} && npm ci --omit=dev`]),
    ...restart.map(r => `  ${r}`),
    'Settings and data stay where they are.',
  ].join('\n'));
  return 0;
}
