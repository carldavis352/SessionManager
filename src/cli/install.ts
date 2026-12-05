// `session-manager mcp install <app>`: gives an AI app the session tools. In this order, so that
// nothing is left half done: the app's settings are checked first (they must be readable), then the
// app gets its token (the one it had, still good; else a new AI app token made from the owner's,
// and earlier ones of the same name are taken back), then the settings are written. The token is
// kept in a file of its own in Session Manager's data folder (this account only); the settings name
// that file (SM_TOKEN_FILE), never the token. `--remove` undoes it, the token included.
import { createHash } from 'node:crypto';
import { readFile, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tokenFromText } from '../shared/address.ts';
import { ensurePrivateDir, writeFileAtomic } from '../shared/files.ts';
import type { Args } from './args.ts';
import { UsageError } from './args.ts';
import type { ClientId, Scope, Server } from './clients.ts';
import { CLIENT_LABELS, CLIENTS, PROJECT_SCOPED, SERVER, hermesAddArgs, writeClient } from './clients.ts';
import { backupPath } from './configfiles.ts';
import type { CliContext } from './context.ts';
import type { Connection } from './connect.ts';
import { ask, backupFolder, check, connection, makeAppToken, revokeAppTokens, tokenFolder, tokenKind } from './connect.ts';
import { excludeFromGit } from './gitexclude.ts';

export const INSTALL_USAGE = `session-manager mcp install <${CLIENTS.join('|')}> [options]
  --url <address>     the manager, as the dashboard is opened (default: this computer's manager.json or worker.json)
  --token-stdin       read the token from stdin (the dashboard token, or an AI app token from Access)
  --token <token>     the token itself (it stays in your shell history: prefer --token-stdin)
  --name <name>       how the dashboard names this app (default: "<App> on <this computer>")
  --scope user|project  Claude Code and Grok: for every folder (default) or only the current one
  --keep-token        use the dashboard token as given instead of an AI app token of the app's own
  --allow-insecure    allow plain http to an address outside this computer and the tailnet
  --dry-run           say what would be written; change nothing, make no token
  --remove            take the tools out of the app again, and take its token back`;

/** The app's token file (its first line the token, its second the name it was made under). */
function tokenFile(ctx: CliContext, client: ClientId, scope: Scope): string {
  const where = scope === 'project' ? `-${createHash('sha256').update(ctx.cwd).digest('hex').slice(0, 10)}` : '';
  return join(tokenFolder(ctx), `${client}${where}.token`);
}

async function readTokenFile(file: string): Promise<{ token?: string; name?: string }> {
  const text = await readFile(file, 'utf8').catch(() => '');
  return { token: tokenFromText(text), name: text.split(/\r?\n/)[1]?.trim() || undefined };
}

const quote = (arg: string) => (/^[\w./:=@+-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '\\"')}"`);
const exists = (path: string) => stat(path).then(() => true, () => false);

function hints(ctx: CliContext, client: ClientId): string {
  switch (client) {
    case 'claude-desktop': return 'Quit Claude Desktop completely (on Windows from its tray icon: right-click > Quit) and open it again to load the tools.';
    case 'claude-code': return 'New Claude Code sessions have the tools; restart running ones (or use /mcp). Try: "List my devices and what is running on each."';
    case 'codex': return 'New Codex sessions have the tools (codex mcp list shows them).';
    case 'grok': return 'New Grok sessions have the tools.';
    case 'hermes': return `Restart Hermes, and its gateway if you use it from Telegram${ctx.platform === 'win32' ? '' : ' (hermes gateway restart)'}, to load the tools.`;
  }
}

/** The token for the app, and the id of one made now (taken back again if the install fails). */
async function tokenFor(ctx: CliContext, conn: Connection, name: string, file: string, keep: boolean): Promise<{ token: string; made?: string }> {
  if ((await tokenKind(ctx, conn)) === 'app') {
    ctx.out(`Using the AI app token given (${conn.tokenFrom}).`);
    return { token: conn.token };
  }
  if (keep) {
    ctx.out('Using the dashboard token itself (--keep-token): it can do everything the owner can. An AI app token of its own is safer.');
    return { token: conn.token };
  }
  const before = await readTokenFile(file);
  if (before.token && before.name === name) {
    const still = await check(ctx, { url: conn.url, token: before.token }).then(() => tokenKind(ctx, { url: conn.url, token: before.token! }), () => undefined);
    if (still === 'app') {
      ctx.out(`Kept the AI app token "${name}" this app already has.`);
      return { token: before.token };
    }
  }
  const made = await makeAppToken(ctx, conn, name);
  ctx.out(`Made an AI app token "${name}" for it; take it back any time under Access → AI apps in the dashboard.`);
  return { token: made.token, made: made.id };
}

async function remove(args: Args, ctx: CliContext, client: ClientId, scope: Scope, file: string, defaultName: string): Promise<number> {
  const label = CLIENT_LABELS[client];
  const dryRun = args.switches.has('dry-run');
  if (client === 'hermes') {
    const hermes = await ctx.which('hermes');
    if (!hermes || dryRun) ctx.out(`Run: hermes mcp remove ${SERVER}`);
    else if ((await ctx.run(hermes, ['mcp', 'remove', SERVER])) !== 0) throw new Error('hermes mcp remove did not succeed.');
  } else {
    const edits = await writeClient(ctx, client, scope, undefined, { dryRun });
    for (const e of edits) {
      ctx.out(`${label}: ${e.changed ? `${dryRun ? 'would take' : 'took'} "${SERVER}" out of` : `no "${SERVER}" in`} ${e.path}`);
      const backup = backupPath(backupFolder(ctx), e.path);
      if (await exists(backup)) ctx.out(`  (the file as it was before the tools were first added is kept at ${backup}; delete it when you no longer need it)`);
    }
    if (!edits.length) ctx.out(`${label}: no settings found here.`);
  }
  const name = (await readTokenFile(file)).name ?? defaultName;
  if (dryRun) return 0;
  await rm(file, { force: true });
  // Its token: taken back where this command has the owner's token; otherwise the owner does it.
  try {
    const conn = await connection(args, ctx, false);
    if (conn.token && (await tokenKind(ctx, conn)) === 'owner') {
      const n = await revokeAppTokens(ctx, conn, name);
      ctx.out(n ? `Took back the AI app token "${name}".` : `No AI app token called "${name}" was left to take back.`);
      return 0;
    }
  } catch (e) {
    ctx.out(`Could not take its token back here (${(e as Error).message}).`);
  }
  ctx.out(`Take back the AI app token "${name}" under Access → AI apps in the dashboard.`);
  return 0;
}

export async function install(args: Args, ctx: CliContext): Promise<number> {
  const client = args.words[0] as ClientId;
  if (!CLIENTS.includes(client)) throw new UsageError(`Which app? One of ${CLIENTS.join(', ')}.\n\n${INSTALL_USAGE}`);
  const scope = (args.options.get('scope') ?? 'user') as Scope;
  if (scope !== 'user' && scope !== 'project') throw new UsageError('--scope is user or project.');
  const label = CLIENT_LABELS[client];
  if (scope === 'project' && !PROJECT_SCOPED.includes(client)) throw new UsageError(`${label} keeps its MCP servers for the whole account: leave out --scope project.`);
  const name = (args.options.get('name') ?? `${label} on ${ctx.hostname}`).trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) throw new UsageError('--name is empty.');
  const file = tokenFile(ctx, client, scope);
  if (args.switches.has('remove')) return remove(args, ctx, client, scope, file, name);

  const dryRun = args.switches.has('dry-run');
  const conn = await connection(args, ctx, !dryRun);
  ctx.out(`Manager: ${conn.url}${conn.urlFrom ? ` (from ${conn.urlFrom === '--url' || conn.urlFrom === 'SM_URL' ? conn.urlFrom : basename(conn.urlFrom)})` : ''}`);
  const server: Server = { command: ctx.node, args: [ctx.tools], env: { SM_URL: conn.url, SM_CLIENT: name, SM_TOKEN_FILE: file } };
  const backups = { backupDir: backupFolder(ctx) };

  // First: can the settings be written at all? (Nothing is made or changed if not.)
  const hermes = client === 'hermes' ? await ctx.which('hermes') : undefined;
  if (client === 'hermes') {
    const command = `hermes ${hermesAddArgs(server).map(quote).join(' ')}`;
    if (!hermes || dryRun) {
      ctx.out(`${hermes ? 'Would run' : 'Hermes was not found here (no hermes command). Install it, or add under mcp_servers: in its config.yaml the same as'}: ${command}`);
      if (!hermes) ctx.out('and run this again so the token file is written.');
      return hermes || dryRun ? 0 : 1;
    }
  } else {
    const preview = await writeClient(ctx, client, scope, server, { dryRun: true });
    if (dryRun) {
      for (const e of preview) ctx.out(`${label}: would add "${SERVER}" in ${e.path}`);
      ctx.out(JSON.stringify(server, null, 2));
      ctx.out(`The token would be kept in ${file}.`);
      return 0;
    }
  }

  const { token, made } = await tokenFor(ctx, conn, name, file, args.switches.has('keep-token'));
  const previous = await readFile(file, 'utf8').catch(() => undefined);
  try {
    ctx.out(`The manager answers: ${await check(ctx, { url: conn.url, token })}.`);
    await ensurePrivateDir(tokenFolder(ctx));
    await ctx.restrict(tokenFolder(ctx));
    await writeFileAtomic(file, `${token}\n${name}\n`);
    ctx.out(`Token kept in ${file} (this account only); the settings name that file, not the token.`);
    if (client === 'hermes') {
      ctx.out(`Running: hermes ${hermesAddArgs(server).map(quote).join(' ')}`);
      if ((await ctx.run(hermes!, hermesAddArgs(server))) !== 0) throw new Error('hermes mcp add did not succeed: see what it said above.');
    } else {
      for (const e of await writeClient(ctx, client, scope, server, backups)) {
        ctx.out(`${label}: ${e.changed ? 'added' : 'already had'} "${SERVER}" in ${e.path}${e.backup ? `\n  (the file as it was is kept at ${e.backup})` : ''}`);
        if (client === 'grok' && scope === 'project') {
          const excluded = await excludeFromGit(ctx.cwd, '/.grok/config.toml');
          ctx.out(excluded
            ? `  ${e.path} names this computer's paths and manager: it is kept out of git here (${excluded}). Do not commit it.`
            : `  ${e.path} names this computer's paths and manager: do not commit it.`);
        }
      }
    }
  } catch (e) {
    // Nothing half done: a token made for this install is taken back again, and the file is as it was.
    if (made) await ask(ctx, conn, 'DELETE', `/api/access/tokens/${encodeURIComponent(made)}`).catch(() => undefined);
    await (previous === undefined ? rm(file, { force: true }) : writeFileAtomic(file, previous)).catch(() => undefined);
    throw e;
  }
  if (made) {
    const n = await revokeAppTokens(ctx, conn, name, made).catch(() => 0);
    if (n) ctx.out(`Took back ${n} earlier token(s) called "${name}".`);
  }
  ctx.out(hints(ctx, client));
  return 0;
}
