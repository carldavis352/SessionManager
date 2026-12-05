// A context for the `session-manager` command in a temporary home folder: nothing it writes reaches
// the real settings of the computer the tests run on.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliContext } from '../src/cli/context.ts';
import { main } from '../src/cli/main.ts';
import { MAIN } from './mcp-helpers.ts';

export function tempHome(platform: NodeJS.Platform = 'linux', over: Partial<CliContext> = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-cli-')));
  const home = join(base, 'home');
  const cwd = join(base, 'project');
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const lines: string[] = [];
  const ran: [string, string[]][] = [];
  const restricted: string[] = [];
  const programs: Record<string, string> = {};
  const input = { stdin: '' };
  const ctx: CliContext = {
    env: {
      SM_DATA_DIR: join(home, '.session-manager'),
      ...(platform === 'win32' ? { APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') } : {}),
    },
    home, platform, cwd, hostname: 'laptop',
    out: line => lines.push(line),
    fetch,
    readStdin: async () => input.stdin,
    which: async name => programs[name],
    run: async (file, args) => { ran.push([file, args]); return 0; },
    restrict: async folder => { restricted.push(folder); },
    node: process.execPath,
    tools: MAIN,
    ...over,
  };
  const run = (...argv: string[]) => main(argv, ctx);
  return {
    base, home, cwd, ctx, lines, ran, restricted, programs, input, run,
    said: () => lines.join('\n'),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}
