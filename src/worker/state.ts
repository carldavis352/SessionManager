// The worker's identity and its sessions, kept so they survive a restart. Writes are debounced and
// asynchronous: a burst of changes is one write, and nothing waits on the disk.
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { SessionInfo } from '../shared/protocol/index.ts';
import { sessionInfo } from '../shared/protocol/shapes.ts';
import { readJson, writeJsonAtomic } from '../shared/files.ts';
import type { SessionStore } from './sessions/manager.ts';

interface WorkerState {
  deviceId: string;
  sessions: SessionInfo[];
}

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{8,80}$/.test(v);

export class WorkerStateFile implements SessionStore {
  readonly deviceId: string;
  private path: string;
  private saved: SessionInfo[];
  private next?: SessionInfo[];
  private timer?: ReturnType<typeof setTimeout>;
  private writing: Promise<void> = Promise.resolve();
  private delayMs: number;

  private constructor(path: string, deviceId: string, sessions: SessionInfo[], delayMs: number) {
    this.path = path;
    this.deviceId = deviceId;
    this.saved = sessions;
    this.delayMs = delayMs;
  }

  /** Reads the file (made with a new device ID when there is none); its folder is this account's only. */
  static async open(path: string, delayMs = 1_000): Promise<WorkerStateFile> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const state = (await readJson(path)) as Partial<WorkerState> | undefined;
    // A session that does not read as one (an older or damaged file) is left out rather than trusted.
    const sessions = Array.isArray(state?.sessions) ? state.sessions.filter(s => sessionInfo(s, 'session') === undefined) : [];
    const file = new WorkerStateFile(path, isUuid(state?.deviceId) ? state.deviceId : randomUUID(), sessions, delayMs);
    if (!state || state.deviceId !== file.deviceId) {
      file.save(sessions);
      await file.flush();
    }
    return file;
  }

  async load(): Promise<SessionInfo[]> {
    return this.saved.map(s => ({ ...s }));
  }

  save(sessions: SessionInfo[]): void {
    this.next = sessions;
    this.timer ??= setTimeout(() => void this.write(), this.delayMs);
  }

  /** Writes what is waiting now (at shutdown). */
  async flush(): Promise<void> {
    await this.write();
  }

  private write(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const sessions = this.next;
    this.next = undefined;
    if (!sessions) return this.writing;
    this.saved = sessions;
    this.writing = this.writing
      .then(() => writeJsonAtomic(this.path, { deviceId: this.deviceId, sessions } satisfies WorkerState))
      .catch(e => console.log(`The worker's state could not be saved: ${(e as Error).message}`));
    return this.writing;
  }
}
