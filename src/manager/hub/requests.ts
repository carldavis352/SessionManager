// Requests to workers that wait for an answer: each gets an id, a time limit, and is refused at
// once when the device goes. Heavy ones (a fork, a whole conversation, a repository, sub-agents)
// run a few at a time per device, so one page cannot pile work (and megabytes of answers) onto a
// worker that also serves every terminal on its computer.
import { randomUUID } from 'node:crypto';
import type { ManagerMessage, WorkerReply } from '../../shared/protocol/index.ts';
import { HubError } from './errors.ts';
import type { WorkerLink } from './types.ts';

type Requestable = Extract<ManagerMessage, { requestId: string }>;
/** A request as the hub makes it: the message without its id. */
export type RequestBody = Requestable extends infer M ? M extends { requestId: string } ? Omit<M, 'requestId'> : never : never;

const HEAVY = new Set<string>(['fork', 'chat', 'repo', 'repos', 'subagents', 'doc', 'file', 'capture']);
/** Heavy requests one device works on at once, and how many more may wait their turn. */
export const HEAVY_AT_ONCE = 2;
export const HEAVY_WAITING = 8;

interface Pending {
  link: WorkerLink;
  resolve: (reply: WorkerReply) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class Requests {
  private workers: Map<string, WorkerLink>;
  private timeoutMs: number;
  private pending = new Map<string, Pending>();
  private heavy = new Map<string, { running: number; waiting: (() => void)[] }>();

  constructor(workers: Map<string, WorkerLink>, timeoutMs: number) {
    this.workers = workers;
    this.timeoutMs = timeoutMs;
  }

  /** waitMs: how long the device has to answer, for what takes longer than usual. */
  async ask(deviceId: string, body: RequestBody, waitMs?: number): Promise<WorkerReply> {
    if (!HEAVY.has(body.type)) return this.send(deviceId, body, waitMs);
    const slot = this.heavy.get(deviceId) ?? { running: 0, waiting: [] };
    this.heavy.set(deviceId, slot);
    if (slot.running >= HEAVY_AT_ONCE) {
      if (slot.waiting.length >= HEAVY_WAITING) throw new HubError('That device is busy with other requests: try again in a moment', 429);
      await new Promise<void>(resolve => slot.waiting.push(resolve));
    }
    slot.running++;
    try {
      return await this.send(deviceId, body, waitMs);
    } finally {
      slot.running--;
      const next = slot.waiting.shift();
      if (next) next();
      else if (!slot.running) this.heavy.delete(deviceId);
    }
  }

  private send(deviceId: string, body: RequestBody, waitMs?: number): Promise<WorkerReply> {
    const link = this.workers.get(deviceId);
    if (!link) return Promise.reject(new HubError('Device is offline', 409));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new HubError('Device did not respond in time', 504));
      }, Math.max(waitMs ?? 0, this.timeoutMs));
      timer.unref?.();
      this.pending.set(requestId, { link, resolve, reject, timer });
      link.send({ ...body, requestId } as ManagerMessage);
    });
  }

  /** A worker's answer: only from the link the request went to. */
  reply(link: WorkerLink, reply: WorkerReply): void {
    const p = this.pending.get(reply.requestId);
    if (!p || p.link !== link) return;
    this.pending.delete(reply.requestId);
    clearTimeout(p.timer);
    if (reply.ok) p.resolve(reply);
    else p.reject(new HubError(reply.error?.slice(0, 2_000) || 'Worker error'));
  }

  /** The link went: everything it was asked fails now. */
  closed(link: WorkerLink): void {
    for (const [id, p] of this.pending) {
      if (p.link !== link) continue;
      this.pending.delete(id);
      clearTimeout(p.timer);
      p.reject(new HubError('Device disconnected', 503));
    }
  }

  close(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new HubError('The manager is stopping', 503));
    }
    this.pending.clear();
  }
}
