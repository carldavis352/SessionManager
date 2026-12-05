// Each AI app's settings for an MCP server, and where they are on Windows, macOS and Linux: Claude
// Code (~/.claude.json, or a project's .mcp.json), Claude Desktop (claude_desktop_config.json, in
// each place its installers keep it), Codex (~/.codex/config.toml), Grok (~/.grok/config.toml, or a
// project's .grok/config.toml) and Hermes (its own `hermes mcp add`).
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { UsageError } from './args.ts';
import type { EditOptions, Edited } from './configfiles.ts';
import { editJson, editToml } from './configfiles.ts';
import { hasTomlServer } from './toml.ts';
import type { CliContext } from './context.ts';

export const CLIENTS = ['claude-code', 'claude-desktop', 'codex', 'grok', 'hermes'] as const;
export type ClientId = (typeof CLIENTS)[number];
export type Scope = 'user' | 'project';

export const CLIENT_LABELS: Record<ClientId, string> = {
  'claude-code': 'Claude Code', 'claude-desktop': 'Claude Desktop', codex: 'Codex', grok: 'Grok', hermes: 'Hermes',
};
/** The clients whose settings can be kept for one project (a folder) rather than the account. */
export const PROJECT_SCOPED: readonly ClientId[] = ['claude-code', 'grok'];

/** The name of the server in every app's settings: its tools are `mcp__sessions__…` in Claude. */
export const SERVER = 'sessions';
/** Seconds a call may take in apps that limit it: send_prompt waits up to ten minutes for a reply. */
export const TOOL_TIMEOUT_SEC = 660;

export interface Server {
  command: string;
  args: string[];
  env: Record<string, string>;
}

const isDir = (path: string) => stat(path).then(s => s.isDirectory(), () => false);
const children = (dir: string) => readdir(dir, { withFileTypes: true }).then(list => list.filter(e => e.isDirectory()).map(e => e.name), () => [] as string[]);

/**
 * Claude Desktop's settings files on this computer, newest kind of install first, and where a new
 * one goes when there is none. On Windows the Microsoft Store version keeps them in Claude-Data
 * (from late 2026) or inside its package (before; unless it left a note that its data moved out);
 * the installer from claude.ai in %APPDATA%\Claude.
 */
export async function desktopConfigs(ctx: CliContext): Promise<{ found: string[]; fallback: string }> {
  const file = 'claude_desktop_config.json';
  if (ctx.platform === 'darwin') {
    const dir = join(ctx.home, 'Library', 'Application Support', 'Claude');
    return { found: (await isDir(dir)) ? [join(dir, file)] : [], fallback: join(dir, file) };
  }
  if (ctx.platform !== 'win32') {
    const dir = join(ctx.env.XDG_CONFIG_HOME || join(ctx.home, '.config'), 'Claude');
    return { found: (await isDir(dir)) ? [join(dir, file)] : [], fallback: join(dir, file) };
  }
  const roaming = ctx.env.APPDATA || join(ctx.home, 'AppData', 'Roaming');
  const local = ctx.env.LOCALAPPDATA || join(ctx.home, 'AppData', 'Local');
  const found: string[] = [];
  const data = join(local, 'Claude-Data');
  for (const name of await children(data)) if (/^claude_/i.test(name)) found.push(join(data, name, file));
  if (await isDir(join(roaming, 'Claude'))) found.push(join(roaming, 'Claude', file));
  const packages = join(local, 'Packages');
  for (const name of await children(packages)) {
    if (!/^Claude_/i.test(name)) continue;
    const dir = join(packages, name, 'LocalCache', 'Roaming', 'Claude');
    if (!(await isDir(dir))) continue;
    const left = (await readdir(dir).catch(() => [] as string[])).some(f => f.startsWith('.user-data-left'));
    if (!left) found.push(join(dir, file));
  }
  return { found: [...new Set(found)], fallback: join(roaming, 'Claude', file) };
}

/** Claude Code's own settings file: ~/.claude.json, or in CLAUDE_CONFIG_DIR where that is set. */
export const claudeCodeConfig = (ctx: CliContext): string => join(ctx.env.CLAUDE_CONFIG_DIR || ctx.home, '.claude.json');
export const codexConfig = (ctx: CliContext): string => join(ctx.env.CODEX_HOME || join(ctx.home, '.codex'), 'config.toml');
export const grokConfig = (ctx: CliContext, scope: Scope): string => join(scope === 'project' ? ctx.cwd : ctx.home, '.grok', 'config.toml');

/** The settings files an install for this app and scope changes (Hermes: none; its command does it). */
export async function configFiles(ctx: CliContext, client: ClientId, scope: Scope, creating: boolean): Promise<string[]> {
  switch (client) {
    // For one project too: in ~/.claude.json (its "local" scope), never the project's .mcp.json,
    // which is meant to be committed and would carry this computer's paths and address.
    case 'claude-code': return [claudeCodeConfig(ctx)];
    case 'claude-desktop': {
      const { found, fallback } = await desktopConfigs(ctx);
      return found.length || !creating ? found : [fallback];
    }
    case 'codex': return [codexConfig(ctx)];
    case 'grok': return [grokConfig(ctx, scope)];
    case 'hermes': return [];
  }
}

/** How Claude Code names a project in ~/.claude.json: its folder, with forward slashes on Windows. */
export const claudeProjectKey = (ctx: CliContext): string => (ctx.platform === 'win32' ? ctx.cwd.replace(/\\/g, '/') : ctx.cwd);

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Puts the server in an mcpServers object (or takes it out), keeping the rest. */
function setEntry(holder: Record<string, any>, server: Server | undefined, typed: boolean): void {
  if (server) {
    if (!isObject(holder.mcpServers)) holder.mcpServers = {};
    holder.mcpServers[SERVER] = { ...(typed ? { type: 'stdio' } : {}), command: server.command, args: server.args, env: server.env };
  } else if (isObject(holder.mcpServers)) {
    delete holder.mcpServers[SERVER];
  }
}

/** The JSON change for an app: at the top of the file, or (Claude Code, one project) under projects[folder]. */
const jsonEntry = (ctx: CliContext, client: ClientId, scope: Scope, server: Server | undefined) => (value: Record<string, any>) => {
  if (client !== 'claude-code' || scope === 'user') return setEntry(value, server, client === 'claude-code');
  const key = claudeProjectKey(ctx);
  if (!isObject(value.projects)) {
    if (!server) return;
    value.projects = {};
  }
  if (!isObject(value.projects[key])) {
    if (!server) return;
    value.projects[key] = {};
  }
  setEntry(value.projects[key], server, true);
};

/** Writes (or with no server, removes) the server in this app's settings files. */
export async function writeClient(ctx: CliContext, client: ClientId, scope: Scope, server: Server | undefined, options: EditOptions): Promise<Edited[]> {
  if (scope === 'project' && !PROJECT_SCOPED.includes(client)) {
    throw new UsageError(`${CLIENT_LABELS[client]} keeps its MCP servers for the whole account: leave out --scope project.`);
  }
  const files = await configFiles(ctx, client, scope, !!server);
  const edits: Edited[] = [];
  for (const file of files) {
    edits.push(client === 'codex' || client === 'grok'
      ? await editToml(file, SERVER, server ? { ...server, toolTimeoutSec: TOOL_TIMEOUT_SEC } : undefined, options)
      : await editJson(file, jsonEntry(ctx, client, scope, server), options));
  }
  return edits;
}

/** Whether a settings file has the server (for Claude Code with a folder: for that project): for doctor. */
export async function hasServer(file: string, project?: string): Promise<boolean> {
  try {
    const text = await readFile(file, 'utf8');
    if (file.endsWith('.toml')) return hasTomlServer(text, SERVER);
    const value = JSON.parse(text.replace(/^﻿/, ''));
    return !!(project ? value?.projects?.[project] : value)?.mcpServers?.[SERVER];
  } catch {
    return false;
  }
}

/** `hermes mcp add` for the server: its token is in a file, so no secret is on a command line. */
export function hermesAddArgs(server: Server): string[] {
  return ['mcp', 'add', SERVER, '--command', server.command, '--env', ...Object.entries(server.env).map(([k, v]) => `${k}=${v}`), '--args', ...server.args];
}
