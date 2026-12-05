// `session-manager mcp install <app>`: gives an AI app the session tools. It checks the manager
// answers, gives the app a token of its own (made from the dashboard token when that is what it
// was given), and writes the app's settings: node by its full path, this copy's src/mcp/main.ts,
// and SM_URL, SM_CLIENT and the token. Where settings could end up shared (a project's files) or
// visible (a command line), the token goes in a private file instead (SM_TOKEN_FILE).
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { ensurePrivateDir, writeFileAtomic } from '../shared/files.ts';
import type { Args } from './args.ts';
import { UsageError } from './args.ts';
import type { ClientId, Scope, Server } from './clients.ts';
import { CLIENT_LABELS, CLIENTS, PROJECT_SCOPED, SERVER, hermesAddArgs, writeClient } from './clients.ts';
import { BACKUP_SUFFIX } from './configfiles.ts';
import type { CliContext } from './context.ts';
import { appToken, check, connection, tokenFolder } from './connect.ts';

export const INSTALL_USAGE = `session-manager mcp install <${CLIENTS.join('|')}> [options]
  --url <address>     the manager, as the dashboard is opened (default: this computer's manager.json or worker.json)
  --token-stdin       read the token from stdin (the dashboard token, or an AI app token from Access)
  --token <token>     the token itself (it stays in your shell history: prefer --token-stdin)
  --name <name>       how the dashboard names this app (default: "<App> on <this computer>")
  --scope user|project  Claude Code and Grok: for every folder (default) or only this project
  --keep-token        use the dashboard token as given instead of making an AI app token for the app
  --dry-run           say what would be written; change nothing, make no token
  --remove            take the tools out of the app again`;

/** A token's file for an app whose settings must not hold the token itself. */
function tokenFile(ctx: CliContext, client: ClientId, scope: Scope): string {
  const where = scope === 'project' ? `-${createHash('sha256').update(ctx.cwd).digest('hex').slice(0, 10)}` : '';
  return join(tokenFolder(ctx), `${client}${where}.token`);
}

const quote = (arg: string) => (/^[\w./:=@+-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '\\"')}"`);
const redacted = (server: Server) => ({ ...server, env: { ...server.env, ...(server.env.SM_TOKEN ? { SM_TOKEN: '<token>' } : {}) } });

function hints(ctx: CliContext, client: ClientId): string {
  switch (client) {
    case 'claude-desktop': return 'Quit Claude Desktop completely (on Windows from its tray icon: right-click > Quit) and open it again to load the tools.';
    case 'claude-code': return 'New Claude Code sessions have the tools; restart running ones (or use /mcp). Try: "List my devices and what is running on each."';
    case 'codex': return 'New Codex sessions have the tools (codex mcp list shows them).';
    case 'grok': return 'New Grok sessions have the tools.';
    case 'hermes': return `Restart Hermes, and its gateway if you use it from Telegram${ctx.platform === 'win32' ? '' : ' (hermes gateway restart)'}, to load the tools.`;
  }
}

export async function install(args: Args, ctx: CliContext): Promise<number> {
  const client = args.words[0] as ClientId;
  if (!CLIENTS.includes(client)) throw new UsageError(`Which app? One of ${CLIENTS.join(', ')}.\n\n${INSTALL_USAGE}`);
  const scope = (args.options.get('scope') ?? 'user') as Scope;
  if (scope !== 'user' && scope !== 'project') throw new UsageError('--scope is user or project.');
  const label = CLIENT_LABELS[client];
  if (scope === 'project' && !PROJECT_SCOPED.includes(client)) throw new UsageError(`${label} keeps its MCP servers for the whole account: leave out --scope project.`);
  const dryRun = args.switches.has('dry-run');
  const useFile = scope === 'project' || client === 'hermes';
  const file = tokenFile(ctx, client, scope);

  if (args.switches.has('remove')) {
    if (client === 'hermes') {
      const hermes = await ctx.which('hermes');
      if (!hermes || dryRun) ctx.out(`Run: hermes mcp remove ${SERVER}`);
      else if ((await ctx.run(hermes, ['mcp', 'remove', SERVER])) !== 0) throw new Error('hermes mcp remove did not succeed.');
    } else {
      const edits = await writeClient(ctx, client, scope, undefined, dryRun);
      for (const e of edits) ctx.out(`${label}: ${e.changed ? `${dryRun ? 'would take' : 'took'} "${SERVER}" out of` : `no "${SERVER}" in`} ${e.path}`);
      if (!edits.length) ctx.out(`${label}: no settings found here.`);
    }
    if (useFile && !dryRun) await rm(file, { force: true });
    ctx.out('Its token still works until you take it back under Access → AI apps in the dashboard.');
    return 0;
  }

  const conn = await connection(args, ctx, !dryRun);
  const name = (args.options.get('name') ?? `${label} on ${ctx.hostname}`).trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) throw new UsageError('--name is empty.');
  ctx.out(`Manager: ${conn.url}${conn.urlFrom ? ` (from ${conn.urlFrom === '--url' || conn.urlFrom === 'SM_URL' ? conn.urlFrom : basename(conn.urlFrom)})` : ''}`);
  let token = '<token>';
  if (!dryRun) {
    token = await appToken(ctx, conn, name, args.switches.has('keep-token'));
    ctx.out(`The manager answers: ${await check(ctx, { url: conn.url, token })}.`);
  }
  const server: Server = {
    command: ctx.node, args: [ctx.tools],
    env: { SM_URL: conn.url, SM_CLIENT: name, ...(useFile ? { SM_TOKEN_FILE: file } : { SM_TOKEN: token }) },
  };
  if (useFile) {
    if (!dryRun) {
      await ensurePrivateDir(tokenFolder(ctx));
      await writeFileAtomic(file, `${token}\n`);
    }
    ctx.out(`Token ${dryRun ? 'would be ' : ''}kept in ${file} (this account only); the settings name that file, not the token.`);
  }

  if (client === 'hermes') {
    const command = hermesAddArgs(server);
    const hermes = await ctx.which('hermes');
    if (!hermes || dryRun) {
      ctx.out(`${hermes ? 'Would run' : 'Hermes was not found here. Run'}: hermes ${command.map(quote).join(' ')}`);
      ctx.out(`(or add under mcp_servers: in Hermes's config.yaml: ${SERVER}: { command: ${JSON.stringify(server.command)}, args: ${JSON.stringify(server.args)}, env: ${JSON.stringify(server.env)}, timeout: 660 })`);
      return hermes || dryRun ? 0 : 1;
    }
    ctx.out(`Running: hermes ${command.map(quote).join(' ')}`);
    if ((await ctx.run(hermes, command)) !== 0) throw new Error('hermes mcp add did not succeed: see what it said above.');
  } else {
    const edits = await writeClient(ctx, client, scope, server, dryRun);
    for (const e of edits) {
      ctx.out(`${label}: ${dryRun ? 'would add' : e.changed ? 'added' : 'already had'} "${SERVER}" in ${e.path}${e.backup ? ` (as it was before: ${basename(e.path)}${BACKUP_SUFFIX})` : ''}`);
    }
    if (dryRun) ctx.out(JSON.stringify(redacted(server), null, 2));
  }
  if (!dryRun) ctx.out(hints(ctx, client));
  return 0;
}
