// Running git for the Repos view. Always as a program with a list of arguments (never a shell),
// with a time limit and a cap on what it may print, and with only the settings this module chooses
// added to the repository's own (nothing from a request ever becomes a `-c` or an option). git
// never waits at a sign-in prompt or opens a sign-in window, never takes the lock a session's own
// git needs just to look, and answers in English, as a few of its messages are read here.
import { execFile } from 'node:child_process';
import { childEnv, findExecutable } from '../../shared/executables.ts';

export const findGit = (): Promise<string | undefined> => findExecutable('git');

export class GitError extends Error {
  code: unknown;
  constructor(message: string, code: unknown) {
    super(message);
    this.code = code;
  }
}

export interface RunOptions {
  maxBytes?: number;
  input?: string;
  /** Added to the environment: a staging area of its own (GIT_INDEX_FILE), say. */
  env?: Record<string, string>;
  timeoutMs?: number;
  /** Everything git said on failure, not just its first line: what a commit hook printed. */
  fullError?: boolean;
}

/** Too much printed: what execFile says when maxBuffer is passed. */
export const TOO_MUCH = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';

/** An address's sign-in details (https://user:token@host), wherever one appears in text. */
const USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@'"]+@/gi;

/** Text with any sign-in details in addresses taken out: git names its remote in some errors. */
export const withoutSignIn = (text: string): string => text.replace(USERINFO, '$1');

/**
 * A remote's address as the page may see it: without the user name and token an https address
 * can carry, and without a password in any other scheme's (ssh://git@host keeps its user).
 */
export function cleanRemote(url: string): string {
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/^(https?:\/\/)[^/@]+@/i, '$1');
  return trimmed.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/:@]+):[^/@]*@/i, '$1@');
}

// Never a password prompt, a sign-in window or an ssh passphrase question: a fetch, pull or push
// that needs a sign-in the device does not have fails and says so.
export const NO_PROMPTS: Record<string, string> = {
  GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never',
};

/** Runs git in `cwd`. Rejects with GitError: git's own words (first line, or all with fullError), sign-in details taken out. */
export function run(git: string, cwd: string, args: string[], options: RunOptions = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(git, ['-c', 'core.quotepath=off', ...args], {
      cwd, encoding: 'buffer', windowsHide: true, timeout: options.timeoutMs ?? 20_000, maxBuffer: options.maxBytes ?? 16 * 1024 * 1024,
      env: { ...childEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', LANGUAGE: 'en', ...options.env },
    }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      const lines = String(stderr).trim().split('\n').filter(line => line.trim());
      const said = options.fullError ? lines.join('\n').slice(-1500) : lines[0] ?? '';
      const killed = (error as { killed?: boolean }).killed;
      const message = killed ? 'git took too long' : said.replace(/^(fatal|error): /, '') || error.message;
      reject(new GitError(withoutSignIn(message), (error as { code?: unknown }).code));
    });
    child.stdin?.on('error', () => {}); // git may finish before reading all of it
    if (options.input !== undefined) child.stdin?.end(options.input);
    else child.stdin?.end();
  });
}

/** Runs `work` at most `limit` at a time over `items`, keeping their order in the answer. */
export async function inTurn<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await work(items[index]!);
    }
  }));
  return out;
}

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
