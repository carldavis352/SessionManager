#!/usr/bin/env node
// The `session-manager` command: setting up the manager (`manager init`, `manager pair`), joining a
// computer with a pairing code (`worker join`), running either as a service (`service …`), checking
// a computer (`doctor`), and giving AI apps the session tools (`mcp …`, `overseer setup`).
// See docs/install/ and docs/mcp.md.
import { parseArgs, UsageError } from './args.ts';
import { systemDoctor, updateHint } from './checkup.ts';
import type { CliContext } from './context.ts';
import { defaultContext } from './context.ts';
import { doctor } from './doctor.ts';
import { RUN_USAGE, runInForeground } from './foreground.ts';
import { INSTALL_USAGE, install } from './install.ts';
import { JOIN_USAGE, workerJoin } from './join.ts';
import { MANAGER_USAGE, managerInit, managerPair } from './manager.ts';
import { OVERSEER_USAGE, overseerSetup } from './overseer.ts';
import { REMOTE_SWITCHES, REMOTE_USAGE, REMOTE_VALUED, remoteCommand } from './remote.ts';
import { SERVICE_SWITCHES, SERVICE_USAGE, SERVICE_VALUED, isAction, service } from './service/index.ts';

export const USAGE = `Usage: session-manager <command>

${MANAGER_USAGE}

${JOIN_USAGE}

${SERVICE_USAGE}

${RUN_USAGE}

session-manager doctor [--data-dir <folder>]
  checks Node, the settings, the manager answering, Tailscale, the AI CLIs and the service

session-manager update
  says how to bring this copy up to date

${INSTALL_USAGE}

session-manager mcp doctor [--url <address>] [--token-stdin | --token <token>] [--allow-insecure]
  checks Node, the manager, the token and the tools, and lists the apps on this account that have them

${OVERSEER_USAGE}

${REMOTE_USAGE}

Docs: docs/install/, docs/mcp.md and docs/remote-access.md`;

/** Runs one command; the exit code. Errors are said in a line, never with a stack. */
export async function main(argv: string[], ctx: CliContext): Promise<number> {
  const [group, action, ...rest] = argv;
  try {
    if (!group || group === 'help' || group === '--help' || group === '-h') {
      ctx.out(USAGE);
      return group ? 0 : 2;
    }
    if (group === 'manager' && action === 'init') {
      return await managerInit(parseArgs(rest, ['port', 'host', 'public-names', 'data-dir', 'https-port'], ['yes', 'force', 'dry-run']), ctx);
    }
    if (group === 'manager' && action === 'pair') return await managerPair(parseArgs(rest, ['name', 'ttl', 'url', 'data-dir', 'device'], []), ctx);
    if (group === 'worker' && action === 'join') {
      const args = parseArgs(rest, ['roots', 'name', 'data-dir', 'code-file'], ['service', 'no-service', 'allow-insecure', 'dry-run', 'code-stdin']);
      return await workerJoin(args, ctx, (role, dataFlag) => service('install', parseArgs(['--role', role, ...dataFlag], SERVICE_VALUED, SERVICE_SWITCHES), ctx));
    }
    if ((group === 'worker' || group === 'manager') && action === 'run') return await runInForeground(group, parseArgs(rest, ['data-dir'], []), ctx);
    if (group === 'service' && isAction(action)) return await service(action, parseArgs(rest, SERVICE_VALUED, SERVICE_SWITCHES), ctx);
    if (group === 'doctor') return await systemDoctor(parseArgs(action === undefined ? [] : [action, ...rest], ['data-dir'], []), ctx);
    if (group === 'update') return await updateHint(parseArgs(action === undefined ? [] : [action, ...rest], ['data-dir'], []), ctx);
    if (group === 'mcp' && action === 'install') {
      return await install(parseArgs(rest, ['url', 'token', 'name', 'scope'], ['token-stdin', 'dry-run', 'remove', 'keep-token', 'allow-insecure']), ctx);
    }
    if (group === 'mcp' && action === 'doctor') return await doctor(parseArgs(rest, ['url', 'token'], ['token-stdin', 'allow-insecure']), ctx);
    if (group === 'remote') return await remoteCommand(action, parseArgs(rest, REMOTE_VALUED, REMOTE_SWITCHES), ctx);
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
