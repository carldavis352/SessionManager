// Small helpers the install commands share: the data folder as the command sees it, lists given on
// the command line, yes/no questions, and this computer's tailnet name.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expandHome } from '../shared/config.ts';
import { isFullPath } from '../shared/executables.ts';
import { parseTailscaleStatus } from '../shared/tailscale.ts';
import type { TailscaleStatus } from '../shared/tailscale.ts';
import type { Args } from './args.ts';
import { UsageError } from './args.ts';
import type { CliContext } from './context.ts';

export type Role = 'manager' | 'worker';

export const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/** The default data folder for this account. */
export const defaultDataDir = (ctx: CliContext): string => join(ctx.home, '.session-manager');

/**
 * The data folder: --data-dir, else SM_DATA_DIR, else ~/.session-manager. `custom` is set when it is
 * not the default, so a service is told where it is (SM_DATA_DIR).
 */
export function dataFolder(ctx: CliContext, args?: Args): { dir: string; custom: boolean } {
  const given = args?.options.get('data-dir')?.trim() || ctx.env.SM_DATA_DIR?.trim();
  if (!given) return { dir: defaultDataDir(ctx), custom: false };
  const dir = expandHome(given, ctx.home);
  if (!isFullPath(dir)) throw new UsageError(`--data-dir must be a full path (or start with ~), not ${JSON.stringify(given.slice(0, 200))}.`);
  return { dir, custom: dir !== defaultDataDir(ctx) };
}

/** The environment the config readers see: the data folder made explicit. */
export const envFor = (ctx: CliContext, dataDir: string): Record<string, string | undefined> => ({ ...ctx.env, SM_DATA_DIR: dataDir });

/** "a, b,c" to ["a", "b", "c"]. */
export const splitList = (text: string | undefined): string[] => (text ?? '').split(',').map(s => s.trim()).filter(Boolean);

/** A yes/no question; `fallback` when no one is there to answer or the answer is empty. */
export async function confirm(ctx: CliContext, question: string, fallback: boolean): Promise<boolean> {
  const answer = (await ctx.ask(`${question} ${fallback ? '[Y/n]' : '[y/N]'} `))?.toLowerCase();
  if (!answer) return fallback;
  return answer.startsWith('y');
}

/** --role, else what this computer has a config for (worker.json first), else an error. */
export async function roleOf(ctx: CliContext, args: Args, dataDir: string): Promise<Role> {
  const given = args.options.get('role');
  if (given === 'manager' || given === 'worker') return given;
  if (given !== undefined) throw new UsageError('--role is manager or worker.');
  if (await exists(join(dataDir, 'worker.json'))) return 'worker';
  if (await exists(join(dataDir, 'manager.json'))) return 'manager';
  throw new UsageError('Which part? Give --role manager or --role worker (no manager.json or worker.json here yet).');
}

/** Tailscale's view of this computer, read through the context; undefined when it is not there. */
export async function tailnet(ctx: CliContext): Promise<TailscaleStatus | undefined> {
  const tailscale = await ctx.which('tailscale');
  if (!tailscale) return undefined;
  const { code, output } = await ctx.capture(tailscale, ['status', '--json']);
  if (code !== 0) return undefined;
  try {
    return parseTailscaleStatus(JSON.parse(output));
  } catch {
    return undefined;
  }
}

/** A host name or address as typed for the manager: letters, digits, dots, dashes, colons (IPv6). */
export const HOST_PATTERN = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,62})(?:\.[a-zA-Z0-9-]{1,63})*\.?|[0-9a-fA-F:.]{2,45})$/;

/** A port number as typed; undefined when it is not one. */
export function portOf(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const n = Number(text.trim());
  return Number.isInteger(n) && n >= 1 && n <= 65_535 && /^\d+$/.test(text.trim()) ? n : undefined;
}
