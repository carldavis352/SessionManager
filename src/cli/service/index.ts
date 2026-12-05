// `session-manager service install|uninstall|status|restart`: runs the manager or the worker as a
// service of this computer (systemd, launchd, or a Windows scheduled task with an optional service).
// Every action can be a dry run, which prints each file in full and each command, and changes nothing.
import { posix, win32 } from 'node:path';
import type { Args } from '../args.ts';
import { UsageError } from '../args.ts';
import type { Role } from '../common.ts';
import { dataFolder, exists, roleOf } from '../common.ts';
import type { CliContext } from '../context.ts';
import { launchdPlan } from './launchd.ts';
import type { Plan, ServiceSpec } from './plan.ts';
import { carryOut, checkSpec } from './plan.ts';
import type { Action } from './systemd.ts';
import { systemdPlan } from './systemd.ts';
import type { WindowsMode } from './windows.ts';
import { windowsPlan } from './windows.ts';

export const SERVICE_USAGE = `session-manager service install|uninstall|status|restart [options]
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

const ACTIONS: readonly Action[] = ['install', 'uninstall', 'status', 'restart'];
const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const ACCOUNT = /^[a-z_][a-z0-9_.-]{0,31}$/i;

export const defaultServiceName = (role: Role): string => (role === 'manager' ? 'session-manager' : 'session-manager-worker');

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
  if (action === 'install') {
    const config = join(spec.dataDir, `${spec.role}.json`);
    if (!(await exists(config))) {
      const first = spec.role === 'manager' ? 'session-manager manager init' : 'session-manager worker join <manager> <code>';
      if (!dryRun) throw new UsageError(`There is no ${config} yet: run ${first} first.`);
      plan.notes.push(`Note: there is no ${config} yet; run ${first} before installing for real.`);
    }
  }
  return carryOut(plan, ctx, dryRun);
}
