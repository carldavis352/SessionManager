// The worker's identity, its sessions, and the conversations it reported (reported.ts), kept so
// they survive a restart. Writes are debounced and asynchronous: a burst of changes is one write,
// and nothing waits on the disk.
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
  /** Conversation files this worker told the manager about, oldest first. */
  reported?: string[];
}

/** The most conversation files kept as reported. */
export const MAX_KEPT_REPORTED = 2_000;

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{8,80}$/.test(v);

export class WorkerStateFile implements SessionStore {
  readonly deviceId: string;
  private path: string;
  private saved: SessionInfo[];
  private next?: SessionInfo[];
  private reported: string[];
  private reportedChanged = false;
  private timer?: ReturnType<typeof setTimeout>;
  private writing: Promise<void> = Promise.resolve();
  private delayMs: number;

  private constructor(path: string, deviceId: string, sessions: SessionInfo[], reported: string[], delayMs: number) {
    this.path = path;
    this.deviceId = deviceId;
    this.saved = sessions;
    this.reported = reported;
    this.delayMs = delayMs;
  }

  /** Reads the file (made with a new device ID when there is none); its folder is this account's only. */
  static async open(path: string, delayMs = 1_000): Promise<WorkerStateFile> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const state = (await readJson(path)) as Partial<WorkerState> | undefined;
    // A session that does not read as one (an older or damaged file) is left out rather than trusted.
    const sessions = Array.isArray(state?.sessions) ? state.sessions.filter(s => sessionInfo(s, 'session') === undefined) : [];
    // Paths only, each checked again where it is used (chat, subagents).
    const reported = Array.isArray(state?.reported)
      ? state.reported.filter((p): p is string => typeof p === 'string' && p.length > 0 && p.length <= 4096 && !p.includes('\0')).slice(-MAX_KEPT_REPORTED)
      : [];
    const file = new WorkerStateFile(path, isUuid(state?.deviceId) ? state.deviceId : randomUUID(), sessions, reported, delayMs);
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
    this.later();
  }

  /** The conversation files reported before, oldest first. */
  loadReported(): string[] {
    return [...this.reported];
  }

  /** Keeps the conversation files reported (the newest MAX_KEPT_REPORTED), with the next write. */
  saveReported(paths: string[]): void {
    this.reported = paths.slice(-MAX_KEPT_REPORTED);
    this.reportedChanged = true;
    this.later();
  }

  private later(): void {
    this.timer ??= setTimeout(() => void this.write(), this.delayMs);
  }

  /** Writes what is waiting now (at shutdown). */
  async flush(): Promise<void> {
    await this.write();
  }

  private write(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const sessions = this.next ?? (this.reportedChanged ? this.saved : undefined);
    this.next = undefined;
    this.reportedChanged = false;
    if (!sessions) return this.writing;
    this.saved = sessions;
    const reported = [...this.reported];
    this.writing = this.writing
      .then(() => writeJsonAtomic(this.path, { deviceId: this.deviceId, sessions, reported } satisfies WorkerState))
      .catch(e => console.log(`The worker's state could not be saved: ${(e as Error).message}`));
    return this.writing;
  }
}
