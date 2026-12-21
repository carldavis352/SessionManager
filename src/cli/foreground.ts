// `session-manager worker run` / `manager run`: the part in this window, with the same settings its
// service uses, until Ctrl+C. For maintenance: `service stop`, then `worker run`, then `service start`.
import { join, posix, win32 } from 'node:path';
import type { Args } from './args.ts';
import { UsageError } from './args.ts';
import type { Role } from './common.ts';
import { dataFolder, exists } from './common.ts';
import type { CliContext } from './context.ts';
import { stoppedSince } from './service/index.ts';

export const RUN_USAGE = `session-manager worker run | manager run [--data-dir <folder>]
  runs the part in this window with its usual settings (Ctrl+C stops it); service stop the service first`;

export async function runInForeground(role: Role, args: Args, ctx: CliContext): Promise<number> {
  if (args.words.length) throw new UsageError(`${role} run takes no words (${args.words[0]}).`);
  const { dir, custom } = dataFolder(ctx, args);
  const config = join(dir, `${role}.json`);
  if (!(await exists(config))) throw new UsageError(`There is no ${config}: is --data-dir right?`);
  // Two workers on one worker.json would fight over the same computer, two managers over the port.
  if (!(await stoppedSince(dir, role, ctx.platform))) {
    ctx.out(`If the ${role}'s service is running, stop it first (session-manager service stop --role ${role}), or both copies run at once.`);
  }
  ctx.out(`Running the ${role} in this window; Ctrl+C stops it.`);
  const script = (ctx.platform === 'win32' ? win32 : posix).join(ctx.appDir, 'src', role, 'main.ts');
  return ctx.run(ctx.node, [script], { NODE_NO_WARNINGS: '1', ...(custom ? { SM_DATA_DIR: dir } : {}) });
}
