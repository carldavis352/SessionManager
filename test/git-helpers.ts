// Real git in temporary folders for the Repos tests: no network, no user files. Paths are the real
// long forms (realpathSync.native), as Windows runners hand out 8.3 short names for the temp folder.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findGit } from '../src/worker/git/index.ts';

export const git = await findGit();

export const run = (cwd: string, ...args: string[]): string =>
  execFileSync(git!, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A temporary folder, as its real long path. */
export const tempDir = (prefix = 'sm-repos-'): string => realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));

/** A new repository on `main`, committing as a test user, its hooks where git keeps them whatever this computer's git config says. */
export function repo(path: string): string {
  mkdirSync(path, { recursive: true });
  run(path, 'init', '-q', '-b', 'main');
  return identity(path);
}

/** Commits in the repository as a test user, unsigned, with plain line endings and the repository's own hooks. */
export function identity(path: string): string {
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false'], ['core.hooksPath', '.git/hooks']]) {
    run(path, 'config', key!, value!);
  }
  return path;
}

/** Writes a file and commits everything. */
export function commitFile(path: string, file: string, text: string, message: string): void {
  writeFileSync(join(path, file), text);
  run(path, 'add', '-A');
  run(path, 'commit', '-q', '-m', message);
}

export const commit = (path: string, message: string): string => {
  run(path, 'add', '-A');
  run(path, 'commit', '-q', '-m', message);
  return run(path, 'rev-parse', 'HEAD');
};

/** An https remote carrying a sign-in, put together here so no scanner takes it for a real one. */
export const signedInRemote = (): { url: string; secret: string } => {
  const secret = ['ghp', 'placeholder', 'not', 'a', 'token'].join('_');
  return { url: `https://someone:${secret}@github.com/acme-co/api.git`, secret };
};
