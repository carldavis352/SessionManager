// Small file helpers: JSON read, atomic writes, restart requests. All asynchronous, so they never
// hold up terminal output.
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** A JSON file's contents, or undefined when it is missing or not JSON. */
export async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Makes a folder for this account only: created 0700, and on POSIX an existing one is tightened
 * to 0700 too (a data folder made by hand, or by an older version, may be readable by others).
 */
export async function ensurePrivateDir(dir: string, platform = process.platform): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (platform === 'win32') return;
  const st = await stat(dir);
  if ((st.mode & 0o777) !== 0o700) await chmod(dir, 0o700);
}

/**
 * Writes a file so that readers see the old contents or the new, never half: into a temporary file
 * beside it (readable by this account only, flushed to disk), then renamed over it. Folders it
 * makes on the way (the data folder) are this account's only too (0700). On Windows a
 * rename can fail for a moment while another process has the file open; it is tried again.
 */
export async function writeFileAtomic(path: string, data: string | Uint8Array, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    const fh = await open(tmp, 'wx', mode);
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, path);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw e;
        await sleep(20 * (attempt + 1));
      }
    }
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

const exists = async (path: string) => stat(path).then(() => true, () => false);

/**
 * Lets a script ask the running worker or manager to restart by creating `<part>.restart` in the
 * data folder `dir`. The process exits and whatever supervises it (systemd, a Windows task) starts
 * the current code. Needed on Windows, where a task started at boot cannot be stopped from a
 * normal window. Returns a function that stops watching.
 */
export function onRestartRequest(dir: string, part: 'worker' | 'manager', restart: () => void, intervalMs = 3_000): () => void {
  const file = join(dir, `${part}.restart`);
  let busy = false;
  // A request left over from before this start is already satisfied.
  const ready = rm(file, { force: true }).catch(() => {});
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void ready
      .then(() => exists(file))
      .then(async found => {
        if (!found) return;
        await rm(file, { force: true });
        restart();
      })
      .catch(() => {})
      .finally(() => { busy = false; });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
