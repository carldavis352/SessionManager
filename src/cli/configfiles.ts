// Editing other programs' settings files without losing anything else in them: one entry of a JSON
// file (Claude Code, Claude Desktop) or one table of a TOML file (Codex, Grok), written atomically,
// with a copy of the file as it was before the first change.
import { copyFile, readFile, stat } from 'node:fs/promises';
import { writeFileAtomic } from '../shared/files.ts';

/** Where the file as it was before Session Manager first changed it is kept. */
export const BACKUP_SUFFIX = '.before-session-manager';

const exists = (path: string) => stat(path).then(() => true, () => false);

async function readText(path: string): Promise<string | undefined> {
  try {
    return (await readFile(path, 'utf8')).replace(/^﻿/, '');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`Cannot read ${path}: ${(e as Error).message}`);
  }
}

/** Keeps the file as it is now beside it, once: a later change keeps the first copy. */
async function backUp(path: string): Promise<string | undefined> {
  const backup = path + BACKUP_SUFFIX;
  if (!(await exists(path)) || (await exists(backup))) return undefined;
  await copyFile(path, backup);
  return backup;
}

export interface Edited {
  path: string;
  /** False when the file already said exactly this (nothing written). */
  changed: boolean;
  backup?: string;
}

/**
 * Changes a JSON settings file with `change` (given the parsed object, or {} for a missing or empty
 * file) and writes it back when anything changed. A file that is not valid JSON is left alone.
 */
export async function editJson(path: string, change: (value: Record<string, any>) => void, dryRun = false): Promise<Edited> {
  const text = await readText(path);
  let value: Record<string, any> = {};
  if (text?.trim()) {
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error(`${path} is not valid JSON, so it was left as it is. Fix it (or move it away) and run this again.`);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path} does not hold a JSON object, so it was left as it is.`);
  }
  const before = JSON.stringify(value);
  change(value);
  if (JSON.stringify(value) === before && text !== undefined) return { path, changed: false };
  if (dryRun) return { path, changed: true };
  const backup = await backUp(path);
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
  return { path, changed: true, ...(backup ? { backup } : {}) };
}

/** A TOML basic string (JSON's escapes are TOML's). */
export const tomlString = (text: string): string => JSON.stringify(text);

/** A table header for `[mcp_servers.<name>]` and its sub-tables, however the name is quoted. */
const header = (name: string) => new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:${name}|"${name}"|'${name}')\\s*(?:\\.[^\\]]*)?\\]\\s*(?:#.*)?$`);
const anyHeader = /^\s*\[\[?[^\]]+\]\]?\s*(?:#.*)?$/;

/** The TOML text with the `[mcp_servers.<name>]` table (and its sub-tables) taken out. */
export function withoutTomlServer(text: string, name: string): string {
  const own = header(name);
  const out: string[] = [];
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    if (anyHeader.test(line)) inside = own.test(line);
    if (!inside) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
}

export interface TomlServer {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Seconds a call may take: send_prompt waits up to ten minutes for a reply. */
  toolTimeoutSec?: number;
}

/** The `[mcp_servers.<name>]` table for a stdio server. */
export function tomlServer(name: string, server: TomlServer): string {
  return [
    `[mcp_servers.${name}]`,
    `command = ${tomlString(server.command)}`,
    `args = [${server.args.map(tomlString).join(', ')}]`,
    ...(server.toolTimeoutSec ? [`tool_timeout_sec = ${server.toolTimeoutSec}`] : []),
    `env = { ${Object.entries(server.env).map(([k, v]) => `${k} = ${tomlString(v)}`).join(', ')} }`,
  ].join('\n');
}

/** Puts in (or, with no server, takes out) `[mcp_servers.<name>]`, keeping everything else in the file. */
export async function editToml(path: string, name: string, server: TomlServer | undefined, dryRun = false): Promise<Edited> {
  const text = (await readText(path)) ?? '';
  const rest = withoutTomlServer(text, name);
  const next = server ? `${rest ? `${rest}\n\n` : ''}${tomlServer(name, server)}\n` : (rest ? `${rest}\n` : '');
  if (next === text || (!server && rest === text.replace(/\s+$/, ''))) return { path, changed: false };
  if (dryRun) return { path, changed: true };
  const backup = await backUp(path);
  await writeFileAtomic(path, next);
  return { path, changed: true, ...(backup ? { backup } : {}) };
}
