// `session-manager service install|uninstall|status|restart|stop|start`: runs the manager or the
// worker as a service of this computer (systemd, launchd, or a Windows scheduled task with an optional
// service). `stop` pauses it for maintenance (nothing starts it again, not even a reboot, until
// `start`), and leaves <role>.stopped in the data folder so `status` and `doctor` say it was on purpose.
// Every action can be a dry run, which prints each file in full and each command, and changes nothing.
import { readFile } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import type { Args } from '../args.ts';
import { UsageError } from '../args.ts';
import type { Role } from '../common.ts';
import { dataFolder, exists, roleOf } from '../common.ts';
import type { CliContext } from '../context.ts';
import { launchdPlan } from './launchd.ts';
import type { Plan, ServiceSpec } from './plan.ts';
import { carryOut, checkSpec, shown } from './plan.ts';
import type { Action } from './systemd.ts';
import { systemdPlan } from './systemd.ts';
import type { WindowsMode } from './windows.ts';
import { windowsPlan } from './windows.ts';

export const SERVICE_USAGE = `session-manager service install|uninstall|status|restart|stop|start [options]
  stop: pause it for maintenance; nothing starts it again (not even a reboot) until start
  --role manager|worker  which part (default: the one this computer has a config for)
  --dry-run              say what would be done, every file in full; change nothing
  --data-dir <folder>    its data folder, when not ~/.session-manager
  --name <name>          the service's name (default session-manager, or session-manager-worker),
                         to run a second copy beside another
  --user <account>       Linux, run as root: the account it runs as (default: the one sudo was run from)
  --mode task|service    Windows: start at sign-in (task, the default) or at boot (service; asks
                         for administrator approval once)`;

export const SERVICE_VALUED = ['role', 'data-dir', 'name', 'user', 'mode'] as const;
export const SERVICE_SWITCHES = ['dry-run'] as const;

const ACTIONS: readonly Action[] = ['install', 'uninstall', 'status', 'restart', 'stop', 'start'];
const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const ACCOUNT = /^[a-z_][a-z0-9_.-]{0,31}$/i;

export const defaultServiceName = (role: Role): string => (role === 'manager' ? 'session-manager' : 'session-manager-worker');

/** Left in the data folder by `service stop`, and taken away by `start`, `install` and `uninstall`. */
export const stoppedMarker = (dataDir: string, role: Role, platform: NodeJS.Platform): string =>
  (platform === 'win32' ? win32 : posix).join(dataDir, `${role}.stopped`);

/** When `service stop` paused it (its time, as written), or undefined when it is not paused. */
export async function stoppedSince(dataDir: string, role: Role, platform: NodeJS.Platform): Promise<string | undefined> {
  const text = await readFile(stoppedMarker(dataDir, role, platform), 'utf8').catch(() => undefined);
  return text === undefined ? undefined : text.trim().slice(0, 40) || 'an unknown time';
}

/** What stopping does to what the part looks after. */
const whatStops = (role: Role): string => role === 'worker'
  ? 'The AI sessions it was running ended with it. They show as Interrupted and resume when it is back, as after any restart; prompts sent meanwhile wait for it.'
  : 'The dashboard is down until it is back; workers and open dashboards keep trying and reconnect by themselves.';

export const isAction = (word: string | undefined): word is Action => ACTIONS.includes(word as Action);

/** The plan for this computer, with what it is made from. */
export async function servicePlan(action: Action, args: Args, ctx: CliContext): Promise<{ plan: Plan; spec: ServiceSpec }> {
  // Paths as the computer it is for writes them (tests make plans for each kind on any computer).
  const { join, dirname } = ctx.platform === 'win32' ? win32 : posix;
  const name = args.options.get('name');
  if (name !== undefined && !NAME.test(name)) throw new UsageError('--name is lower-case letters, digits and dashes, like session-manager-2.');
  const mode = args.options.get('mode') ?? 'task';
  if (mode !== 'task' && mode !== 'service') throw new UsageError('--mode is task or service.');

  // Linux as root: a system service, run as the account it is for, whose home holds its data.
  let account: string | undefined;
  let home = ctx.home;
  const linux = ctx.platform !== 'win32' && ctx.platform !== 'darwin';
  const asked = args.options.get('user');
  if (asked !== undefined && !ACCOUNT.test(asked)) throw new UsageError('--user is an account name.');
  if (linux && ctx.uid === 0) {
    account = asked ?? ctx.env.SUDO_USER;
    if (!account || account === 'root') {
      throw new UsageError('Run as root, it needs the account to run as (the AI CLIs\' logins are that account\'s): give --user <account>, or run it with sudo from that account.');
    }
    home = (await ctx.homeOf(account)) ?? `/home/${account}`;
  } else if (asked !== undefined && asked !== ctx.user) {
    throw new UsageError(linux ? '--user is for a system service: run this with sudo.' : '--user is for Linux.');
  }

  // As root, the data folder is the account's own unless one is given.
  const own = dataFolder(ctx, args);
  const dataDir = account && !own.custom ? join(home, '.session-manager') : own.dir;
  const customData = own.custom;
  const role = await roleOf(ctx, args, dataDir);
  const spec: ServiceSpec = {
    role,
    name: name ?? defaultServiceName(role),
    node: ctx.node,
    appDir: ctx.appDir,
    script: join(ctx.appDir, 'src', role, 'main.ts'),
    dataDir,
    customData,
    home,
    pathDirs: ctx.platform === 'win32' ? [] : [dirname(ctx.node), join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), join(home, '.grok', 'bin')],
  };

  try {
    checkSpec(spec);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  let plan: Plan;
  if (ctx.platform === 'win32') plan = windowsPlan(action, spec, mode as WindowsMode);
  else if (ctx.platform === 'darwin') plan = launchdPlan(action, spec, ctx.uid ?? 501);
  else plan = systemdPlan(action, spec, { user: account, configHome: ctx.env.XDG_CONFIG_HOME?.trim() || join(home, '.config') });
  return { plan, spec };
}

export async function service(action: Action, args: Args, ctx: CliContext): Promise<number> {
  const { join } = ctx.platform === 'win32' ? win32 : posix;
  if (args.words.length) throw new UsageError(`service ${action} takes no words (${args.words[0]}): see session-manager help.`);
  const dryRun = args.switches.has('dry-run');
  const { plan, spec } = await servicePlan(action, args, ctx);
  const marker = stoppedMarker(spec.dataDir, spec.role, ctx.platform);
  const since = await stoppedSince(spec.dataDir, spec.role, ctx.platform);
  const again = `session-manager service start --role ${spec.role}${spec.customData ? ` --data-dir ${shown(spec.dataDir)}` : ''}${spec.name !== defaultServiceName(spec.role) ? ` --name ${spec.name}` : ''}`;
  if (action === 'restart' && since) throw new UsageError(`The ${spec.role} was stopped on purpose (service stop, ${since}), so it is not restarted. To bring it back: ${again}`);
  if (action === 'stop') {
    plan.steps.push({ kind: 'write', path: marker, content: `${new Date().toISOString()}\n` });
    plan.notes.push(`The ${spec.role} is stopped, and nothing starts it again until: ${again}`, whatStops(spec.role),
      `To run it by hand meanwhile, in this window: session-manager ${spec.role} run${spec.customData ? ` --data-dir ${shown(spec.dataDir)}` : ''} (Ctrl+C stops it).`);
  }
  if ((action === 'start' || action === 'install' || action === 'uninstall') && since) plan.steps.push({ kind: 'remove', path: marker });
  if (action === 'start') plan.notes.unshift(`The ${spec.role} is started, and starts by itself again as before.`);
  if (action === 'install') {
    const config = join(spec.dataDir, `${spec.role}.json`);
    if (!(await exists(config))) {
      const first = spec.role === 'manager' ? 'session-manager manager init' : 'session-manager worker join <manager> <code>';
      if (!dryRun) throw new UsageError(`There is no ${config} yet: run ${first} first.`);
      plan.notes.push(`Note: there is no ${config} yet; run ${first} before installing for real.`);
    }
  }
  const code = await carryOut(plan, ctx, dryRun);
  if (action === 'status' && since) ctx.out(`Stopped on purpose with session-manager service stop (${since}), not a crash. To bring it back: ${again}`);
  return code;
}
