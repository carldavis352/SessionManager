// Editing other programs' settings files without losing anything else in them: one entry of a JSON
// file (Claude Code, Claude Desktop) or one table of a TOML file (Codex, Grok; see toml.ts).
//
// - The file a link points to is edited, not the link replaced.
// - Written atomically; read again just before, so a change the app made meanwhile is not lost
//   (the edit is made again on top of it, once).
// - The file as it was before the first change is kept in Session Manager's own data folder
//   (backups/, this account only), never beside it: beside a project's file it could be committed.
import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { ensurePrivateDir, writeFileAtomic } from '../shared/files.ts';
import type { TomlServer } from './toml.ts';
import { tomlWithServer } from './toml.ts';

export const BACKUP_SUFFIX = '.before-session-manager';

export interface EditOptions {
  /** Work out the change, write nothing. */
  dryRun?: boolean;
  /** Where the file as it was is kept; none: not kept. */
  backupDir?: string;
}

export interface Edited {
  path: string;
  /** False when the file already said exactly this (nothing written). */
  changed: boolean;
  backup?: string;
}

const exists = (path: string) => stat(path).then(() => true, () => false);

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`Cannot read ${path}: ${(e as Error).message}`);
  }
}

/** Where the file as it was before Session Manager first changed it is kept, by its full path. */
export const backupPath = (dir: string, path: string): string =>
  join(dir, `${basename(path)}.${createHash('sha256').update(path).digest('hex').slice(0, 10)}${BACKUP_SUFFIX}`);

/** Keeps the text as it is now, once: a later change keeps the first copy. */
async function backUp(path: string, text: string | undefined, dir: string | undefined): Promise<string | undefined> {
  if (text === undefined || !dir) return undefined;
  const backup = backupPath(dir, path);
  if (await exists(backup)) return undefined;
  await ensurePrivateDir(dir);
  await writeFileAtomic(backup, text);
  return backup;
}

/**
 * Changes a settings file: `next` gets its text (undefined for a missing file) and gives the new
 * text, or the same text for no change. Throws (and writes nothing) when the file cannot be read as
 * what it should be.
 */
export async function editText(given: string, next: (text: string | undefined) => string, options: EditOptions = {}): Promise<Edited> {
  const path = await realpath(given).catch(() => given);
  for (let attempt = 0; ; attempt++) {
    const before = await readText(path);
    const after = next(before);
    if (after === (before ?? '')) return { path, changed: false };
    if (options.dryRun) return { path, changed: true };
    // The app may have written it meanwhile: make the change again on what it wrote, once.
    const now = await readText(path);
    if (now !== before) {
      if (attempt >= 1) throw new Error(`${path} kept changing while it was being edited: close the app that writes it, and run this again.`);
      continue;
    }
    const backup = await backUp(path, before, options.backupDir);
    await writeFileAtomic(path, after);
    return { path, changed: true, ...(backup ? { backup } : {}) };
  }
}

/** The line ending a file uses (a new file: \n). */
export const eolOf = (text: string | undefined): string => (text?.includes('\r\n') ? '\r\n' : '\n');

/** Changes one JSON settings file with `change` (given the parsed object, or {} for a missing or empty file). */
export function editJson(path: string, change: (value: Record<string, any>) => void, options: EditOptions = {}): Promise<Edited> {
  return editText(path, text => {
    const clean = text?.replace(/^﻿/, '');
    let value: Record<string, any> = {};
    if (clean?.trim()) {
      try {
        value = JSON.parse(clean);
      } catch {
        throw new Error(`${path} is not valid JSON, so it was left as it is. Fix it (or move it away) and run this again.`);
      }
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path} does not hold a JSON object, so it was left as it is.`);
    }
    const before = JSON.stringify(value);
    change(value);
    if (JSON.stringify(value) === before) return text ?? '';
    return `${JSON.stringify(value, null, 2)}\n`.replace(/\n/g, eolOf(text));
  }, options);
}

/** Puts in (or, with no server, takes out) `[mcp_servers.<name>]`, keeping everything else in the file as it is. */
export function editToml(path: string, name: string, server: TomlServer | undefined, options: EditOptions = {}): Promise<Edited> {
  return editText(path, text => {
    try {
      return tomlWithServer(text ?? '', name, server);
    } catch (e) {
      throw new Error(`${path}: ${(e as Error).message}`);
    }
  }, options);
}
