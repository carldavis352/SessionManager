// Prompts: typed into a session now, queued while its device is away, or held while its terminal
// waits for a key, since a prompt's Enter would answer that question. The owner typing on the page
// sees the question, so theirs go as typed (and the worker is told they are the owner's); a tool's
// wait until the owner has answered, then go one at a time in the order they came.
import { randomUUID } from 'node:crypto';
import type { QueuedPrompt } from '../../shared/protocol/index.ts';
import { isAppSessionId } from '../../shared/protocol/index.ts';
import type { Asking } from './asking.ts';
import type { HubContext } from './context.ts';
import { HubError } from './errors.ts';
import type { Caller } from './types.ts';
import { BY_DASHBOARD, OWNER } from './types.ts';

/** What a worker takes as a prompt. */
export const MAX_PROMPT = 100_000;

export type PromptResult = { delivered: boolean; queued?: QueuedPrompt; waitsFor?: string };

/** Only the app's own sessions (a UUID the worker made) are ever resumed or adopted by a worker. */
export function resumable(sessionId: string): boolean {
  return isAppSessionId(sessionId);
}

export class Prompts {
  private ctx: HubContext;
  private asking: Asking;
  /** What the manager says to a session by itself, held while it waits for a key. */
  private held = new Map<string, string[]>();
  /** Sessions a held prompt is being typed into now, so a slow worker does not get it twice. */
  private releasing = new Set<string>();

  constructor(ctx: HubContext, asking: Asking) {
    this.ctx = ctx;
    this.asking = asking;
    ctx.onDrop.push(id => {
      this.held.delete(id);
      // A removed session's prompts go with it.
      for (const q of ctx.store.sessions.queued()) if (q.sessionId === id) ctx.store.sessions.dequeue(q.id);
    });
  }

  /** Resumes a session the app runs (not a found one, not an id the worker did not make). */
  async resume(sessionId: string): Promise<void> {
    const s = this.ctx.session(sessionId);
    if (s.external || !resumable(s.id)) throw new HubError('That session cannot be resumed here', 409);
    await this.ctx.request(s.deviceId, { type: 'resume', sessionId: s.id, session: s });
  }

  private enqueue(sessionId: string, text: string, caller: Caller, waitsFor?: string): QueuedPrompt {
    const from = caller.owner ? undefined : caller.by === BY_DASHBOARD ? 'API' : caller.by;
    const queued: QueuedPrompt = { id: randomUUID(), sessionId, text, queuedAt: new Date().toISOString(), ...(waitsFor ? { waitsFor } : {}), ...(from ? { from } : {}) };
    this.ctx.store.sessions.enqueue(queued);
    this.ctx.changes.part('queued');
    return queued;
  }

  /** Types a prompt into a session (resuming it first), queues it while its device is away, or holds it (a tool's) while it waits for a key. */
  async send(sessionId: string, text: unknown, caller: Caller = OWNER): Promise<PromptResult> {
    const session = this.ctx.controllable(sessionId);
    if (typeof text !== 'string' || !text.trim()) throw new HubError('Prompt is empty');
    if (text.length > MAX_PROMPT) throw new HubError(`The prompt is too long (at most ${MAX_PROMPT.toLocaleString('en')} characters)`);
    // A CLI runs a prompt starting with ! as a shell command: only the owner may.
    if (!caller.owner && text.trimStart().startsWith('!')) throw new HubError('A prompt from a tool cannot start with "!": the CLI would run it as a command.', 403);
    // Prompted again, it is in use here after all.
    if (this.ctx.moved.delete(sessionId)) this.ctx.refresh(sessionId);
    if (!this.ctx.online(session.deviceId)) return { delivered: false, queued: this.enqueue(sessionId, text, caller) };
    if (!caller.owner) {
      // After one already held, in its turn, so they go in the order they were sent.
      const waitsFor = this.asking.waitsForKey(sessionId) ?? this.ctx.store.sessions.queued().find(q => q.sessionId === sessionId && q.waitsFor)?.waitsFor;
      if (waitsFor) return { delivered: false, queued: this.enqueue(sessionId, text, caller, waitsFor), waitsFor };
    }
    if (session.status !== 'running') await this.resume(sessionId);
    await this.ctx.ask(session.deviceId, { type: 'prompt', sessionId, text, source: caller.owner ? 'owner' : 'tool' });
    return { delivered: true };
  }

  cancel(id: string): void {
    if (!this.ctx.store.sessions.dequeue(id)) throw new HubError('Not queued', 404);
    this.ctx.changes.part('queued');
  }

  /** Says something nobody typed: held while the session waits for a key, sent once it does not. */
  sendWhenFree(sessionId: string, text: string): void {
    const held = this.held.get(sessionId);
    if (held || this.asking.waitsForKey(sessionId)) {
      if (held) held.push(text);
      else this.held.set(sessionId, [text]);
      return;
    }
    this.send(sessionId, text, { by: 'manager' }).catch(() => {});
  }

  /** Queued prompts for a device that came back (not the held ones): typed after its sessions were resumed. */
  deliverQueued(deviceId: string): void {
    for (const q of this.ctx.store.sessions.queued()) {
      if (q.waitsFor || this.ctx.sessions.get(q.sessionId)?.deviceId !== deviceId) continue;
      this.ctx.ask(deviceId, { type: 'prompt', sessionId: q.sessionId, text: q.text, source: q.from ? 'tool' : 'owner' })
        .then(() => { if (this.ctx.store.sessions.dequeue(q.id)) this.ctx.changes.part('queued'); }, () => {});
    }
  }

  /** Sessions with prompts waiting for their device. */
  waitingFor(deviceId: string): Set<string> {
    return new Set(this.ctx.store.sessions.queued().filter(q => !q.waitsFor && this.ctx.sessions.get(q.sessionId)?.deviceId === deviceId).map(q => q.sessionId));
  }

  /**
   * Types what was held, for sessions that no longer wait for a key: the manager's own words, and the
   * oldest held prompt of each session (the next goes at a later look, if no new question came up).
   * A stopped session keeps them until it runs again.
   */
  release(only?: string): void {
    for (const [id, texts] of this.held) {
      if (only && id !== only) continue;
      if (this.asking.waitsForKey(id) || this.ctx.sessions.get(id)?.status !== 'running') continue;
      this.held.delete(id);
      this.send(id, texts.join('\n\n'), { by: 'manager' }).catch(() => {});
    }
    const first = new Map<string, QueuedPrompt>();
    for (const q of this.ctx.store.sessions.queued()) {
      if (!q.waitsFor || (only && q.sessionId !== only)) continue;
      if (!first.has(q.sessionId)) first.set(q.sessionId, q);
    }
    for (const [sessionId, q] of first) {
      const s = this.ctx.sessions.get(sessionId);
      if (!s || this.releasing.has(sessionId) || s.status !== 'running' || !this.ctx.online(s.deviceId) || this.asking.waitsForKey(sessionId)) continue;
      this.releasing.add(sessionId);
      this.ctx.ask(s.deviceId, { type: 'prompt', sessionId, text: q.text, source: 'tool' })
        .then(() => { if (this.ctx.store.sessions.dequeue(q.id)) this.ctx.changes.part('queued'); }, () => {})
        .finally(() => this.releasing.delete(sessionId));
    }
  }
}
