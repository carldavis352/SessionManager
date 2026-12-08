// The session tools (src/mcp) for the AI sessions here the owner gave them to, on each one's page:
// with them a session can start, follow and stop sessions and keep tasks. No session has them unless
// the owner gave them. The manager sends the worker a token for each such session; it is kept in
// that session's own folder (readable by this account only), in a file its tools read on each call,
// so taking it back stops them at once (the manager refuses it, and the file goes). The CLIs that
// take MCP servers for one run are given them that way (cli/claude.ts, cli/codex.ts).
import { execFile } from 'node:child_process';
import { chmod, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSafeId } from '../shared/protocol/index.ts';
import type { SessionTools } from './cli/types.ts';
import { windowsTool } from './wintools.ts';

export type { SessionTools } from './cli/types.ts';

/** The manager's address for HTTP, from the one the worker connects to (ws://host:7400/worker). */
export function managerHttpUrl(workerUrl: string): string {
  const url = new URL(workerUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  return url.origin;
}

const TOKEN = /^[\w-]+\.[\w-]+\.[\w-]+$/;

/** A Windows security identifier (S-1-5-21-…). */
const SID = /^S-1-\d+(?:-\d+){1,14}$/;

/** The SID in `whoami /user /fo csv /nh` output ("domain\name","S-1-5-…"); undefined when there is none. */
export function parseWhoamiSid(out: string): string | undefined {
  const sid = out.trim().split(/\r?\n/)[0]?.match(/"(S-1-[\d-]+)"\s*$/)?.[1];
  return sid && SID.test(sid) ? sid : undefined;
}

export type RunWhoami = () => Promise<string>;
const runWhoami: RunWhoami = () => new Promise((resolve, reject) => {
  execFile(windowsTool('whoami'), ['/user', '/fo', 'csv', '/nh'], { timeout: 15_000, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))));
});

let ownSid: Promise<string> | undefined;

/**
 * The security identifier of the account this process runs as, asked of Windows once (whoami) and
 * kept: not the USERNAME and USERDOMAIN variables, which the environment could set to anything.
 */
export function currentUserSid(run: RunWhoami = runWhoami): Promise<string> {
  ownSid ??= run().then(out => {
    const sid = parseWhoamiSid(out);
    if (!sid) throw new Error('whoami did not say which account this is');
    return sid;
  });
  ownSid.catch(() => { ownSid = undefined; });
  return ownSid;
}

/** Windows: only this account may open the folder and what is in it (inherited rights removed). */
export async function restrictToUser(folder: string, sid?: string): Promise<void> {
  const who = sid ?? (await currentUserSid());
  if (!SID.test(who)) throw new Error('Not an account identifier');
  return new Promise((resolve, reject) => {
    execFile(windowsTool('icacls'), [folder, '/inheritance:r', '/grant:r', `*${who}:(OI)(CI)F`], { timeout: 15_000, windowsHide: true }, error =>
      (error ? reject(new Error(`Could not restrict ${folder} to this account: ${error.message}`)) : resolve()));
  });
}

/** Writes a file another process may be reading: in one go where it can, else in place. Readable by this account only. */
async function writePrivate(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, text, { mode: 0o600 });
  try {
    await rename(tmp, path);
  } catch {
    // Windows will not replace a file that is open; it is a few hundred bytes.
    await writeFile(path, text, { mode: 0o600 });
    await rm(tmp, { force: true });
  }
  await chmod(path, 0o600).catch(() => {});
}

export interface SessionToolsOptions {
  platform?: string;
  /** How a session's folder is made this account's only on Windows (icacls by default). */
  restrict?: (folder: string) => Promise<void>;
  log?: (line: string) => void;
}

export class SessionToolsFiles {
  private readonly folder: string;
  private readonly url: string;
  private readonly script: string;
  private readonly options: SessionToolsOptions;
  private tools = new Map<string, SessionTools>();
  /** Folders already limited to this account (icacls is run once per folder). */
  private restricted = new Set<string>();
  /** set() and clear() one after another, so files are never written and removed at once. */
  private queue: Promise<void> = Promise.resolve();

  constructor(dataDir: string, workerUrl: string, script = fileURLToPath(new URL('../mcp/main.ts', import.meta.url)), options: SessionToolsOptions = {}) {
    this.folder = join(dataDir, 'session-tools');
    this.url = managerHttpUrl(workerUrl);
    this.script = script;
    this.options = options;
  }

  /**
   * The tokens from the manager, by session: those sessions get the tools from their next start.
   * Only well-formed ones are kept, and with `known`, only for sessions this worker has. Every other
   * session's files are removed.
   */
  set(tokens: Record<string, string>, known?: (sessionId: string) => boolean): Promise<void> {
    return this.serial(async () => {
      const kept = new Map<string, SessionTools>();
      const given = tokens && typeof tokens === 'object' ? Object.entries(tokens) : [];
      const failed: string[] = [];
      try {
        await mkdir(this.folder, { recursive: true, mode: 0o700 });
        for (const [sessionId, token] of given) {
          if (!isSafeId(sessionId) || typeof token !== 'string' || !TOKEN.test(token)) continue;
          if (known && !known(sessionId)) continue;
          // One session's files that cannot be written do not keep the others from theirs.
          try {
            kept.set(sessionId, await this.write(sessionId, token));
          } catch (e) {
            failed.push(`${sessionId}: ${(e as Error).message}`);
          }
        }
      } finally {
        // Even when a write failed: only what was written now is kept, and every token taken back goes.
        this.tools = kept;
        await this.removeOthers();
      }
      if (failed.length) throw new Error(`The session tools could not be given to ${failed.length} session(s): ${failed.join('; ').slice(0, 500)}`);
    });
  }

  /** One session's token, the others kept as they are (a session about to start with the tools). */
  add(sessionId: string, token: string): Promise<void> {
    return this.serial(async () => {
      if (!isSafeId(sessionId) || typeof token !== 'string' || !TOKEN.test(token)) throw new Error('Not a session tools token');
      await mkdir(this.folder, { recursive: true, mode: 0o700 });
      this.tools.set(sessionId, await this.write(sessionId, token));
    });
  }

  /** One session's token and files go (it could not be started), whether or not it was kept here. */
  remove(sessionId: string): Promise<void> {
    return this.serial(async () => {
      if (!isSafeId(sessionId)) return;
      this.tools.delete(sessionId);
      const folder = join(this.folder, sessionId);
      this.restricted.delete(folder);
      await rm(folder, { recursive: true, force: true });
    });
  }

  /** None: no session keeps a token here (the worker has them switched off). */
  clear(): Promise<void> {
    return this.serial(async () => {
      this.tools.clear();
      await this.removeOthers();
    });
  }

  /** What a session is given; nothing unless the owner gave it the tools. */
  current(sessionId: string): SessionTools | undefined {
    return this.tools.get(sessionId);
  }

  private serial(work: () => Promise<void>): Promise<void> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }

  private async write(sessionId: string, token: string): Promise<SessionTools> {
    const folder = join(this.folder, sessionId);
    const made = await mkdir(folder, { recursive: true, mode: 0o700 });
    await chmod(folder, 0o700).catch(() => {});
    // Before the token goes in: on Windows the mode bits above mean little. A folder made again
    // (after it was removed, by this worker or anything else) is restricted again.
    if (made !== undefined) this.restricted.delete(folder);
    if ((this.options.platform ?? process.platform) === 'win32' && !this.restricted.has(folder)) {
      await (this.options.restrict ?? restrictToUser)(folder);
      this.restricted.add(folder);
    }
    const tokenFile = join(folder, 'token');
    await writePrivate(tokenFile, token);
    const tools: SessionTools = {
      command: process.execPath,
      args: [this.script],
      env: { SM_URL: this.url, SM_TOKEN_FILE: tokenFile },
      claudeConfig: join(folder, 'claude.json'),
    };
    await writePrivate(tools.claudeConfig, JSON.stringify({ mcpServers: { sessions: { command: tools.command, args: tools.args, env: tools.env } } }, null, 2));
    return tools;
  }

  /** Removes the files of sessions no longer given the tools (and anything else left in the folder). */
  private async removeOthers(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.folder);
    } catch {
      return;
    }
    for (const name of names) {
      if (this.tools.has(name)) continue;
      this.restricted.delete(join(this.folder, name));
      try {
        await rm(join(this.folder, name), { recursive: true, force: true });
      } catch (e) {
        (this.options.log ?? console.log)(`Could not remove ${join(this.folder, name)}: ${(e as Error).message}`);
      }
    }
  }
}
