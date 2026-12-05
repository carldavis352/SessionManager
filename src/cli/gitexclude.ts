// Keeping a file this computer wrote into a project out of git, without touching the project's own
// .gitignore: a line in the repository's .git/info/exclude (or its worktree's common folder's).
import { appendFile, mkdir, readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/** The repository's own git folder for a working folder (walking up), or undefined outside one. */
async function gitDir(cwd: string): Promise<string | undefined> {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const dot = join(dir, '.git');
    const st = await stat(dot).catch(() => undefined);
    if (st?.isDirectory()) return dot;
    if (st?.isFile()) {
      // A worktree or submodule: ".git" names the real folder; info/exclude lives in its common folder.
      const named = /^gitdir:\s*(.+)$/m.exec(await readFile(dot, 'utf8').catch(() => ''))?.[1]?.trim();
      if (!named) return undefined;
      const real = isAbsolute(named) ? named : resolve(dir, named);
      const common = (await readFile(join(real, 'commondir'), 'utf8').catch(() => '')).trim();
      return common ? resolve(real, common) : real;
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/**
 * Adds `pattern` (relative to the repository's top, like "/.grok/config.toml" for the working folder
 * at its top) to .git/info/exclude unless it is there. Returns the exclude file, or undefined when
 * the folder is not in a git repository.
 */
export async function excludeFromGit(cwd: string, pattern: string): Promise<string | undefined> {
  const git = await gitDir(cwd);
  if (!git) return undefined;
  // From the repository's top: the working folder may be below it.
  let top = resolve(cwd);
  while (!(await stat(join(top, '.git')).then(() => true, () => false)) && dirname(top) !== top) top = dirname(top);
  const rel = resolve(cwd).slice(top.length).replace(/\\/g, '/');
  const line = `${rel}${pattern}`.replace(/^\/+/, '/');
  const file = join(git, 'info', 'exclude');
  const text = await readFile(file, 'utf8').catch(() => '');
  if (text.split(/\r?\n/).includes(line)) return file;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${text && !text.endsWith('\n') ? '\n' : ''}# Added by session-manager: this computer's paths and manager address\n${line}\n`);
  return file;
}
