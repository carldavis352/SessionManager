// Codex keeps no registry of the conversations it has open, so a Codex CLI process is matched to the
// transcript in its folder written to since it started. This keeps what each transcript says about
// itself (its ID, folder and last write), read again only when the file's size changed.
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { codexDays, codexFile, codexMeta } from '../cli/codex.ts';

export interface CodexFile {
  size: number;
  id?: string;
  cwd?: string;
  /** Epoch ms of the latest record it holds. */
  lastAt: number;
}

/** Runs `work` over `items`, `size` at a time, so a large folder does not open hundreds of files at once. */
async function inBatches<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(work));
}

export class CodexFiles {
  readonly files = new Map<string, CodexFile>();

  /** Looks through every date folder under `root`. */
  async refresh(root: string): Promise<void> {
    const seen = new Set<string>();
    const days = await codexDays(root);
    const paths: string[] = [];
    for (const day of days) {
      let names: string[] = [];
      try { names = await readdir(day); } catch { /* gone meanwhile */ }
      for (const name of names) if (codexFile.test(name)) paths.push(join(day, name));
    }
    await inBatches(paths, 32, async path => {
      seen.add(path);
      let size: number;
      try { size = (await stat(path)).size; } catch { return; }
      if (this.files.get(path)?.size === size) return;
      // One unreadable transcript is skipped; the rest of the scan goes on.
      const meta = await codexMeta(path).catch(() => undefined);
      if (!meta) return;
      this.files.set(path, { size, id: meta.id, cwd: meta.cwd, lastAt: meta.lastAt });
    });
    for (const path of this.files.keys()) if (!seen.has(path)) this.files.delete(path);
  }
}
