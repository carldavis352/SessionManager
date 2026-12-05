// The conversations this worker has told the manager about: those of the sessions it runs and of
// those it found running. A request that names a conversation file (chat, subagents) is only read
// when it is one of these, so a manager cannot have the worker read any file it names in a CLI's
// folder. Kept in the worker's state file (state.ts) so a whole chat of a session forgotten before
// a restart can still be read; each is checked again where it is used. Bounded: the oldest go first.
import { resolve } from 'node:path';
import type { WorkerMessage } from '../shared/protocol/index.ts';

export const MAX_REPORTED = 2_000;

const key = (path: string, platform = process.platform) => (platform === 'win32' ? resolve(path).toLowerCase() : resolve(path));

export class ReportedTranscripts {
  /** By key, the path as it was reported; oldest first. */
  private paths = new Map<string, string>();
  private max: number;
  private changed?: (paths: string[]) => void;

  /** `initial`: the paths kept from before (oldest first); `changed`: called with all of them when one is added. */
  constructor(max = MAX_REPORTED, initial: string[] = [], changed?: (paths: string[]) => void) {
    this.max = max;
    for (const path of initial) this.remember(path);
    this.changed = changed;
  }

  /** Notes the conversations a message to the manager names (hello and session). */
  note(message: WorkerMessage): void {
    if (message.type === 'session') this.add(message.session.transcriptPath);
    else if (message.type === 'hello') for (const s of message.sessions) this.add(s.transcriptPath);
  }

  add(path: string | undefined): void {
    if (!path || this.paths.has(key(path))) return;
    this.remember(path);
    this.changed?.([...this.paths.values()]);
  }

  has(path: string): boolean {
    return this.paths.has(key(path));
  }

  private remember(path: string): void {
    this.paths.set(key(path), path);
    while (this.paths.size > this.max) this.paths.delete(this.paths.keys().next().value!);
  }
}
