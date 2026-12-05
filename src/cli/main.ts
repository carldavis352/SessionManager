#!/usr/bin/env node
// The `session-manager` command. For now: giving AI apps the session tools (`mcp install`,
// `mcp doctor`) and setting up the overseer's folder (`overseer setup`). See docs/mcp.md.
import { parseArgs, UsageError } from './args.ts';
import type { CliContext } from './context.ts';
import { defaultContext } from './context.ts';
import { doctor } from './doctor.ts';
import { INSTALL_USAGE, install } from './install.ts';
import { OVERSEER_USAGE, overseerSetup } from './overseer.ts';

export const USAGE = `Usage: session-manager <command>

${INSTALL_USAGE}

session-manager mcp doctor [--url <address>] [--token-stdin | --token <token>] [--allow-insecure]
  checks Node, the manager, the token and the tools, and lists the apps on this account that have them

${OVERSEER_USAGE}

Docs: docs/mcp.md`;

/** Runs one command; the exit code. Errors are said in a line, never with a stack. */
export async function main(argv: string[], ctx: CliContext): Promise<number> {
  const [group, action, ...rest] = argv;
  try {
    if (!group || group === 'help' || group === '--help' || group === '-h') {
      ctx.out(USAGE);
      return group ? 0 : 2;
    }
    if (group === 'mcp' && action === 'install') {
      return await install(parseArgs(rest, ['url', 'token', 'name', 'scope'], ['token-stdin', 'dry-run', 'remove', 'keep-token', 'allow-insecure']), ctx);
    }
    if (group === 'mcp' && action === 'doctor') return await doctor(parseArgs(rest, ['url', 'token'], ['token-stdin', 'allow-insecure']), ctx);
    if (group === 'overseer' && action === 'setup') return await overseerSetup(parseArgs(rest, ['folder'], ['dry-run']), ctx);
    throw new UsageError(`Unknown command: ${argv.slice(0, 2).join(' ')}`);
  } catch (e) {
    ctx.out(e instanceof UsageError ? `${e.message}\n\nsession-manager help shows every command.` : `Error: ${(e as Error).message}`);
    return e instanceof UsageError ? 2 : 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), defaultContext());
}
