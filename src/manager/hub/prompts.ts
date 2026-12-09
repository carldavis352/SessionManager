// Prompts: typed into a session now, queued while its device is away, or held while its terminal
// waits for a key, since a prompt's Enter would answer that question. The owner typing on the page
// sees the question, so theirs go as typed (and the worker is told they are the owner's); a tool's
// wait until the owner has answered, then go one at a time in the order they came.
import { randomUUID } from 'node:crypto';
import type { ModelChoice, QueuedPrompt } from '../../shared/protocol/index.ts';
import { isAppSessionId } from '../../shared/protocol/index.ts';
import { promptText, toolPromptText } from '../text/prompttext.ts';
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

/** What a tool's prompt waits for when the manager has not seen the session's screen since it (re)started or reconnected. */
export const SCREEN_UNKNOWN = 'its screen to be shown';
/** How often a fresh screen is asked for while prompts wait for one, and when the session shows that they wait. */
const SCREEN_ASK_MS = 15_000;
const SCREEN_STALE_MS = 60_000;

/**
 * A prompt as it may go to a worker: text only (no control characters, so never keys), not empty,
 * not too long; for anything but the owner on the page, one that cannot start as a command.
 */
export function checkedPrompt(text: unknown, caller: Caller): string {
  if (typeof text !== 'string') throw new HubError('Prompt must be text');
  const clean = promptText(text);
  if (!clean.trim()) throw new HubError('Prompt is empty');
  if (clean.length > MAX_PROMPT) throw new HubError(`The prompt is too long (at most ${MAX_PROMPT.toLocaleString('en')} characters)`);
  return caller.owner ? clean : toolPromptText(clean);
}

export class Prompts {
  private ctx: HubContext;
  private asking: Asking;
  /** What the manager says to a session by itself, held while it waits for a key. */
  private held = new Map<string, string[]>();
  /** When a fresh screen was last asked for, for sessions whose held prompts wait for one. */
  private screenAsked = new Map<string, number>();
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
  /** choice: a model and effort the owner chose, from now on (checked by sessions.chosenModel). */
  /** remote: Remote Control on or off from now on (absent: as it was, under its name now). */
  async resume(sessionId: string, choice?: ModelChoice, remote?: boolean): Promise<void> {
    const s = this.ctx.session(sessionId);
    if (s.external || !resumable(s.id)) throw new HubError('That session cannot be resumed here', 409);
    // Its CLI starts afresh: what its screen shows is not known until it draws.
    const remoteControl = this.ctx.remote.forResume(s, remote);
    this.ctx.terminal(s.id).known = false;
    await this.ctx.request(s.deviceId, { type: 'resume', sessionId: s.id, session: s, ...(choice ? { choice } : {}), ...remoteControl });
  }

  private enqueue(sessionId: string, text: string, caller: Caller, waitsFor?: string): QueuedPrompt {
    const from = caller.owner ? undefined : caller.by === BY_DASHBOARD ? 'API' : caller.by;
    const queued: QueuedPrompt = { id: randomUUID(), sessionId, text, queuedAt: new Date().toISOString(), ...(waitsFor ? { waitsFor } : {}), ...(from ? { from } : {}) };
    this.ctx.store.sessions.enqueue(queued);
    this.ctx.changes.part('queued');
    return queued;
  }

  /** Types a prompt into a session (resuming it first), queues it while its device is away, or holds it (a tool's) while it waits for a key. */
  async send(sessionId: string, raw: unknown, caller: Caller = OWNER): Promise<PromptResult> {
    const session = this.ctx.controllable(sessionId);
    const text = checkedPrompt(raw, caller);
    // Prompted again, it is in use here after all.
    if (this.ctx.moved.delete(sessionId)) this.ctx.refresh(sessionId);
    if (!this.ctx.online(session.deviceId)) return { delivered: false, queued: this.enqueue(sessionId, text, caller) };
    if (!caller.owner) {
      // After one already held, in its turn, so they go in the order they were sent.
      // A session not running starts afresh, and may ask (whether to trust its folder) before it takes a prompt.
      if (session.status !== 'running') await this.resume(sessionId);
      const waitsFor = this.waitsFor(sessionId) ?? this.ctx.store.sessions.queued().find(q => q.sessionId === sessionId && q.waitsFor)?.waitsFor;
      if (waitsFor) return { delivered: false, queued: this.enqueue(sessionId, text, caller, waitsFor), waitsFor };
    } else if (session.status !== 'running') await this.resume(sessionId);
    await this.ctx.ask(session.deviceId, { type: 'prompt', sessionId, text, source: caller.owner ? 'owner' : 'tool' });
    return { delivered: true };
  }

  /**
   * What a tool's prompt waits for before it is typed: the question the screen asks, or the screen
   * itself when the manager has not seen it since the session or its link (re)started.
   */
  waitsFor(sessionId: string): string | undefined {
    const asked = this.asking.waitsForKey(sessionId);
    if (asked) return asked;
    const s = this.ctx.sessions.get(sessionId);
    return s?.status === 'running' && this.ctx.online(s.deviceId) && !this.ctx.terminals.get(sessionId)?.known ? SCREEN_UNKNOWN : undefined;
  }

  /** Cancels a queued or held prompt; one the owner typed only by the owner (`owner`). */
  cancel(id: string, owner = true): void {
    const q = this.ctx.store.sessions.queued().find(x => x.id === id);
    if (!q) throw new HubError('Not queued', 404);
    if (!q.from && !owner) throw new HubError('Only the owner cancels a prompt they typed.', 403);
    if (!this.ctx.store.sessions.dequeue(id)) throw new HubError('Not queued', 404);
    this.ctx.changes.part('queued');
  }

  /** Says something nobody typed: held while the session waits for a key, sent once it does not. */
  sendWhenFree(sessionId: string, raw: string): void {
    let text: string;
    try { text = checkedPrompt(raw, { by: 'manager' }); } catch { return; }
    const held = this.held.get(sessionId);
    if (held || this.waitsFor(sessionId)) {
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
      // A tool's waits until its session's screen is seen, and asks nothing (release).
      if (q.from) {
        this.ctx.store.sessions.setWaitsFor(q.id, SCREEN_UNKNOWN);
        this.ctx.changes.part('queued');
        continue;
      }
      this.ctx.ask(deviceId, { type: 'prompt', sessionId: q.sessionId, text: q.text, source: q.from ? 'tool' : 'owner' })
        .then(() => { if (this.ctx.store.sessions.dequeue(q.id)) this.ctx.changes.part('queued'); }, () => {});
    }
  }

  /**
   * Prompts held for a screen the manager has not seen: a fresh one is asked for every 15 seconds,
   * and after a minute the session shows that its prompts wait for it (the owner can cancel them).
   * Nothing is dropped.
   */
  watchScreens(now = Date.now()): void {
    const stale = new Set<string>();
    for (const q of this.ctx.store.sessions.queued()) {
      if (q.waitsFor !== SCREEN_UNKNOWN) continue;
      const s = this.ctx.sessions.get(q.sessionId);
      if (!s || s.status !== 'running' || !this.ctx.online(s.deviceId) || this.ctx.terminals.get(s.id)?.known) continue;
      if (now - (this.screenAsked.get(s.id) ?? 0) >= SCREEN_ASK_MS) {
        this.screenAsked.set(s.id, now);
        this.ctx.send(s.deviceId, { type: 'resend', sessionId: s.id, snapshot: true });
      }
      if (now - Date.parse(q.queuedAt) >= SCREEN_STALE_MS) stale.add(s.id);
    }
    for (const id of new Set([...this.ctx.waitingForScreen, ...stale])) {
      if (stale.has(id) === this.ctx.waitingForScreen.has(id)) continue;
      if (stale.has(id)) this.ctx.waitingForScreen.add(id);
      else this.ctx.waitingForScreen.delete(id);
      this.ctx.changes.session(id);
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
      if (this.waitsFor(id) || this.ctx.sessions.get(id)?.status !== 'running') continue;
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
      if (!s || this.releasing.has(sessionId) || s.status !== 'running' || !this.ctx.online(s.deviceId) || this.waitsFor(sessionId)) continue;
      this.releasing.add(sessionId);
      this.ctx.ask(s.deviceId, { type: 'prompt', sessionId, text: q.text, source: 'tool' })
        .then(() => { if (this.ctx.store.sessions.dequeue(q.id)) this.ctx.changes.part('queued'); }, () => {})
        .finally(() => this.releasing.delete(sessionId));
    }
  }
}
