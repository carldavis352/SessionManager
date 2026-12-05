// Files that are open in a page: the moment one changes on disk the worker
// says so, and the page shows the new text without waiting for its next look.
// The operating system tells the worker about the change; nothing is scanned.
//
// The page still asks for the file every few seconds, and each time it does
// the file is followed for a while longer. So a page that goes away, or a
// worker that restarts, needs nothing told to it: the watch lapses, or is set
// up again by the next look.
import { watch, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';

export interface FollowLimits {
  /** How long a file is followed after the page last asked for it. */
  keepMs?: number;
  /** Changes this close together are told as one: a file is often written in several steps. */
  settleMs?: number;
  /** Files followed at once; beyond it the one asked for longest ago is dropped. */
  max?: number;
}

interface Followed {
  path: string;
  file: string;
  watcher: FSWatcher;
  lapse: ReturnType<typeof setTimeout>;
  settle?: ReturnType<typeof setTimeout>;
}

// Names differ only by case where the file system does not tell them apart.
const sameName = (a: string, b: string) => process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase();

export class FileFollower {
  private followed = new Map<string, Followed>();
  private changed: (path: string, file: string) => void;
  private limits: Required<FollowLimits>;

  /** changed: called with the repository and file as the page named them. */
  constructor(changed: (path: string, file: string) => void, limits: FollowLimits = {}) {
    this.changed = changed;
    this.limits = { keepMs: limits.keepMs ?? 30_000, settleMs: limits.settleMs ?? 200, max: limits.max ?? 32 };
  }

  get size(): number { return this.followed.size; }

  /** Follows the file at `real` (the file `file` of the repository at `path`), or keeps following it a while longer. */
  follow(path: string, file: string, real: string): void {
    const key = process.platform === 'linux' ? real : real.toLowerCase();
    const known = this.followed.get(key);
    if (known) {
      clearTimeout(known.lapse);
      known.lapse = this.lapseLater(key);
      // Asked for last: the last to be dropped for room.
      this.followed.delete(key);
      this.followed.set(key, known);
      return;
    }
    if (this.followed.size >= this.limits.max) this.drop(this.followed.keys().next().value!);
    const name = basename(real);
    let watcher: FSWatcher;
    try {
      // The folder, not the file: a program that saves by writing a new file and
      // renaming it over the old one leaves a watch on the file itself behind.
      watcher = watch(dirname(real), { persistent: false }, (_event, changedName) => {
        // Some systems do not say which file it was: then the page looks, and finds out.
        if (changedName && !sameName(String(changedName), name)) return;
        const entry = this.followed.get(key);
        if (!entry || entry.settle) return;
        entry.settle = setTimeout(() => {
          entry.settle = undefined;
          if (this.followed.get(key) === entry) this.changed(entry.path, entry.file);
        }, this.limits.settleMs);
        entry.settle.unref();
      });
    } catch {
      return; // the folder is gone, or the system has no watches left: the page's own look is what remains
    }
    // The folder was removed or renamed.
    watcher.on('error', () => this.drop(key));
    this.followed.set(key, { path, file, watcher, lapse: this.lapseLater(key) });
  }

  private lapseLater(key: string): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => this.drop(key), this.limits.keepMs);
    timer.unref();
    return timer;
  }

  private drop(key: string): void {
    const entry = this.followed.get(key);
    if (!entry) return;
    this.followed.delete(key);
    clearTimeout(entry.lapse);
    clearTimeout(entry.settle);
    try { entry.watcher.close(); } catch { /* already closed */ }
  }

  close(): void {
    for (const key of [...this.followed.keys()]) this.drop(key);
  }
}
