// `session-manager overseer setup`: prepares the folder the overseer runs in, on the manager's own
// machine and account. Its instructions (AGENTS.md, which CLAUDE.md imports), Claude's permission
// to use the session tools, and the tools for Claude (.mcp.json), Grok (.grok/config.toml) and
// Codex (.codex/config.toml) for that folder only. They need no token: on this account they read
// manager.json. Then manager.json says where the overseer runs, so the dashboard offers it. agy is
// never the overseer (the manager refuses it there).
import { constants } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { dataDir, expandHome, managerConfigPath, readConfigFile, workerConfigPath } from '../shared/config.ts';
import { readJson } from '../shared/files.ts';
import type { Args } from './args.ts';
import { UsageError } from './args.ts';
import { SERVER, TOOL_TIMEOUT_SEC } from './clients.ts';
import { editJson, editToml } from './configfiles.ts';
import type { CliContext } from './context.ts';
import { OVERSEER_TEMPLATES } from './context.ts';
import { backupFolder, dataEnv } from './connect.ts';

export const OVERSEER_USAGE = `session-manager overseer setup [--folder <path>] [--dry-run]
  Run on the manager's machine, as the account that runs the manager (and a worker).
  --folder <path>   where the overseer works (default: session-overseer in the worker's first approved folder);
                    it has to be inside one of this machine's approved folders
  --dry-run         say what would be done; change nothing`;

/** The files copied into the folder when it does not have them yet (the owner's own edits are kept). */
const TEMPLATES = ['AGENTS.md', 'CLAUDE.md', join('.claude', 'settings.json')];
/** What each CLI's tools call themselves there: the manager knows the overseer by the word "overseer". */
const CLIENT = { claude: 'Claude overseer', grok: 'Grok overseer', codex: 'ChatGPT overseer' };

const inside = (root: string, folder: string) => {
  const rel = relative(root, folder);
  return !rel.startsWith('..') && !isAbsolute(rel);
};

export async function overseerSetup(args: Args, ctx: CliContext): Promise<number> {
  const env = dataEnv(ctx);
  const dryRun = args.switches.has('dry-run');
  const managerPath = managerConfigPath(env);
  const manager = await readConfigFile(managerPath).catch(() => ({} as Record<string, unknown>));
  if (typeof manager.dashboardToken !== 'string') {
    throw new UsageError(`No manager here: ${managerPath} has no dashboard token. Run this on the manager's machine, as the account that runs it.`);
  }
  const state = await readJson(join(dataDir(env), 'worker-state.json')) as { deviceId?: unknown } | undefined;
  if (typeof state?.deviceId !== 'string') {
    throw new UsageError('No worker has run as this account here. The overseer is a session, so this machine needs a worker too: set one up, start it once, and run this again.');
  }
  const worker = await readConfigFile(workerConfigPath(env)).catch(() => ({} as Record<string, unknown>));
  const roots = (Array.isArray(worker.roots) ? worker.roots : []).filter((r): r is string => typeof r === 'string').map(r => resolve(expandHome(r, ctx.home)));
  const given = args.options.get('folder');
  const folder = resolve(ctx.cwd, given ? expandHome(given, ctx.home) : join(roots[0] ?? ctx.home, 'session-overseer'));
  if (roots.length && !roots.some(root => inside(root, folder))) {
    ctx.out(`Warning: ${folder} is not inside this machine's approved folders (${roots.join(', ')}), so the dashboard cannot start a session there. Add it to "roots" in worker.json, or choose a folder inside one.`);
  }
  const say = (line: string) => ctx.out(dryRun ? `Would: ${line}` : line);
  const options = { dryRun, backupDir: backupFolder(ctx) };

  if (!dryRun) await mkdir(join(folder, '.claude'), { recursive: true });
  for (const file of TEMPLATES) {
    if (dryRun) { say(`copy ${file} into ${folder} unless it is there`); continue; }
    await mkdir(dirname(join(folder, file)), { recursive: true });
    const copied = await copyFile(join(OVERSEER_TEMPLATES, file), join(folder, file), constants.COPYFILE_EXCL).then(() => true, e => {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e;
    });
    say(`${file}: ${copied ? 'written' : 'kept as it is'}`);
  }

  const server = (client: string) => ({ command: ctx.node, args: [ctx.tools], env: { SM_CLIENT: client } });
  const claude = await editJson(join(folder, '.mcp.json'), value => {
    value.mcpServers = value.mcpServers && typeof value.mcpServers === 'object' ? value.mcpServers : {};
    value.mcpServers[SERVER] = { type: 'stdio', ...server(CLIENT.claude) };
  }, options);
  say(`Claude: the session tools in ${claude.path}`);
  for (const [cli, file] of [['grok', join(folder, '.grok', 'config.toml')], ['codex', join(folder, '.codex', 'config.toml')]] as const) {
    await editToml(file, SERVER, { ...server(CLIENT[cli]), toolTimeoutSec: TOOL_TIMEOUT_SEC }, options);
    say(`${cli === 'grok' ? 'Grok' : 'Codex'}: the session tools in ${file}`);
  }

  const before = manager.overseer as { deviceId?: unknown; folder?: unknown } | undefined;
  if (before?.deviceId === state.deviceId && before?.folder === folder) {
    ctx.out(`${managerPath} already names this folder as the overseer's.`);
  } else {
    // Read again as it is (its byte-order mark aside), so nothing else in it changes; one that is not
    // a JSON object is left alone. The file as it was is kept first (it holds the tokens).
    const edited = await editJson(managerPath, value => { value.overseer = { deviceId: state.deviceId, folder }; }, options);
    say(`set "overseer" in ${managerPath} to this machine's worker and ${folder}`);
    if (edited.backup) ctx.out(`  (the file as it was is kept at ${edited.backup})`);
  }
  ctx.out([
    '',
    `Overseer folder ${dryRun ? 'would be' : 'is'} ready: ${folder}`,
    'Restart the manager, then use Overseer in the dashboard (Claude, Codex or Grok; agy is never the overseer).',
    'Each CLI has to be signed in for this account, and asks once whether to trust the folder.',
    'Codex reads .codex/config.toml in a trusted project; an older Codex that does not can be given the tools with',
    '`session-manager mcp install codex --name "ChatGPT overseer"` (for every Codex session of this account).',
  ].join('\n'));
  return 0;
}
