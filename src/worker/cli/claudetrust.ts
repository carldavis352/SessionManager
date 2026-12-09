// Claude Code asks before it works in a folder given with --add-dir that is not in one already
// trusted ("Adding a new directory ... Is this a directory you created or one you trust?"), and the
// answer lasts only for that run. Every session's Docs folder is new to it, so every start and
// every resume (each after a restart of the computer, too) would stop at that question. Trust kept
// for a folder covers the folders in it, so the worker marks the folder that holds the sessions'
// Docs folders as trusted in Claude Code's own settings, the way answering yes when starting
// Claude Code there would (as Claude Code's permissions documentation says to trust a folder by hand).
// Only that folder: it holds nothing but what sessions wrote for the owner.
import { randomBytes } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, posix, win32 } from 'node:path';

/** Claude Code's own settings file: ~/.claude.json, or in CLAUDE_CONFIG_DIR where that is set. */
export const claudeSettingsFile = (home: string, env: NodeJS.ProcessEnv = process.env): string =>
  join(env.CLAUDE_CONFIG_DIR || home, '.claude.json');

/** How Claude Code names a folder in its settings: with forward slashes on Windows. */
export const claudeFolderKey = (folder: string, platform: NodeJS.Platform = process.platform): string =>
  (platform === 'win32' ? win32.resolve(folder).replace(/\\/g, '/') : posix.resolve(folder));

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Marks `folder` as trusted in Claude Code's settings file, keeping everything else in it. Returns
 * whether it is trusted now. Nothing is written when it is already, when the file is not there
 * (Claude Code was never set up: it makes the file itself), or when the file cannot be read as JSON
 * (never overwritten then). Claude Code writes the file too, so the change is written beside it
 * and moved over it; when the file changed meanwhile it is read again (a few times, then left
 * for the next start).
 */
export async function trustFolderForClaude(file: string, folder: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const done = await trustOnce(file, claudeFolderKey(folder, platform));
    if (done !== 'changed') return done;
    await new Promise(r => setTimeout(r, 100 + attempt * 200));
  }
  return false;
}

/** One try: 'changed' when Claude Code wrote the file meanwhile, so it is read again. */
async function trustOnce(file: string, key: string): Promise<boolean | 'changed'> {
  let before;
  let text: string;
  try {
    before = await stat(file);
    text = await readFile(file, 'utf8');
  } catch {
    return false;
  }
  let settings: unknown;
  try { settings = JSON.parse(text); } catch { return false; }
  if (!isObject(settings)) return false;
  const projects = isObject(settings.projects) ? settings.projects : (settings.projects = {});
  const entry = isObject(projects[key]) ? projects[key] : {};
  if (entry.hasTrustDialogAccepted === true) return true;
  projects[key] = { ...entry, hasTrustDialogAccepted: true };
  const temp = join(dirname(file), `.claude.json.sm-${randomBytes(6).toString('hex')}`);
  try {
    await writeFile(temp, `${JSON.stringify(settings, null, 2)}
`, { mode: before.mode & 0o777 });
    const now = await stat(file);
    if (now.mtimeMs !== before.mtimeMs || now.size !== before.size) return 'changed';
    await rename(temp, file);
    return true;
  } catch {
    return false;
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

/**
 * Trusts the folder before each Claude start: reading the settings is cheap next to starting a CLI,
 * and it is put back if it was taken out meanwhile. Starts at the same time (every session resuming
 * as the computer comes up) share one try, so they never write the file over each other.
 */
export class ClaudeDocsTrust {
  private running?: Promise<void>;
  private readonly file: string;
  private readonly folder: string;
  private readonly platform: NodeJS.Platform;

  constructor(home: string, folder: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) {
    this.file = claudeSettingsFile(home, env);
    this.folder = folder;
    this.platform = platform;
  }

  /** Before a Claude session starts or resumes with a Docs folder: never fails. */
  ensure(): Promise<void> {
    this.running ??= trustFolderForClaude(this.file, this.folder, this.platform)
      .then(() => {}, () => {})
      .finally(() => { this.running = undefined; });
    return this.running;
  }
}
