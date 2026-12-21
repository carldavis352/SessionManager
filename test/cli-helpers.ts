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
  /** The environment added to each program run (same order as `ran`). */
  const ranEnv: Record<string, string>[] = [];
  const restricted: string[] = [];
  const programs: Record<string, string> = {};
  const input = { stdin: '' };
  /** Answers to questions, in order; none left: no one is there to answer. */
  const answers: string[] = [];
  const asked: string[] = [];
  const captured: [string, string[]][] = [];
  /** What a captured program prints, by its name. */
  const outputs: Record<string, { code: number; output: string }> = {};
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
    run: async (file, args, env = {}) => { ran.push([file, args]); ranEnv.push(env); return 0; },
    restrict: async folder => { restricted.push(folder); },
    node: process.execPath,
    tools: MAIN,
    ask: async question => { asked.push(question); return answers.shift(); },
    capture: async (file, args) => { captured.push([file, args]); return outputs[file] ?? { code: 1, output: '' }; },
    appDir: platform === 'win32' ? 'C:\\Program Files\\Session Manager\\app' : '/opt/session-manager/app',
    user: 'alex',
    ...(platform === 'win32' ? {} : { uid: 1000 }),
    homeOf: async user => `/home/${user}`,
    ...over,
  };
  const run = (...argv: string[]) => main(argv, ctx);
  return {
    base, home, cwd, ctx, lines, ran, ranEnv, restricted, programs, input, run, answers, asked, captured, outputs,
    said: () => lines.join('\n'),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}
