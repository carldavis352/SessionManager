// A running session's documents folder, looked at now and then (staggered, never two looks at once)
// so its page lists what it wrote for the owner.
import { join } from 'node:path';
import { isTerminal } from '../../shared/protocol/index.ts';
import { listDocs } from '../files/docs.ts';
import type { Live } from './live.ts';

/** Looks at a session's documents folder. Returns whether what is in it changed. */
export async function scanDocs(root: string | undefined, live: Live): Promise<boolean> {
  if (!root || isTerminal(live.info.provider) || live.info.external) return false;
  const docs = await listDocs(join(root, live.info.id)).catch(() => []);
  if (JSON.stringify(docs) === JSON.stringify(live.info.docs ?? [])) return false;
  if (docs.length) live.info.docs = docs;
  else delete live.info.docs;
  return true;
}

/** Looks every `everyMs` (the first look at a random point within it) while the session's terminal is the one given. */
export function watchDocs(root: string | undefined, live: Live, everyMs: number, changed: () => void): void {
  clearTimeout(live.docsTimer);
  if (!root || isTerminal(live.info.provider)) return;
  const pty = live.pty;
  const next = (ms: number) => {
    live.docsTimer = setTimeout(async () => {
      if (live.pty !== pty) return;
      if (await scanDocs(root, live)) changed();
      if (live.pty === pty) next(everyMs);
    }, ms);
    live.docsTimer.unref?.();
  };
  next(Math.round(everyMs * (0.5 + Math.random() / 2)));
}
