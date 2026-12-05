// The conversations this worker has told the manager about: those of the sessions it runs and of
// those it found running. A request that names a conversation file (chat, subagents) is only read
// when it is one of these, so a manager cannot have the worker read any file it names in a CLI's
// folder. Bounded: the oldest are let go first.
import { resolve } from 'node:path';
import type { WorkerMessage } from '../shared/protocol/index.ts';

export const MAX_REPORTED = 10_000;

const key = (path: string, platform = process.platform) => (platform === 'win32' ? resolve(path).toLowerCase() : resolve(path));

export class ReportedTranscripts {
  private paths = new Map<string, true>();
  private max: number;

  constructor(max = MAX_REPORTED) {
    this.max = max;
  }

  /** Notes the conversations a message to the manager names (hello and session). */
  note(message: WorkerMessage): void {
    if (message.type === 'session') this.add(message.session.transcriptPath);
    else if (message.type === 'hello') for (const s of message.sessions) this.add(s.transcriptPath);
  }

  add(path: string | undefined): void {
    if (!path) return;
    const k = key(path);
    this.paths.delete(k);
    this.paths.set(k, true);
    if (this.paths.size > this.max) this.paths.delete(this.paths.keys().next().value!);
  }

  has(path: string): boolean {
    return this.paths.has(key(path));
  }
}
