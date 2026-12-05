// A session's conversation as the worker last handed it over, numbered, so that after a reconnect
// the manager can ask for only the messages it lacks (ManagerMessage `resend`) instead of being
// sent every session's history again.
import type { ChatMessage, ToolStep } from '../../shared/protocol/index.ts';
import { addBatch } from '../../shared/transcripts/index.ts';
import type { Batch } from '../../shared/transcripts/index.ts';

/** The most messages kept per session (the manager keeps its own). */
export const MAX_HISTORY = 500;

/** What to send for a change: a WorkerMessage `messages` without its type and session. */
export interface ChatUpdate {
  messages: ChatMessage[];
  replace?: boolean;
  steps?: ToolStep[];
  /** The count once these are added (SessionHead.messages). */
  upTo: number;
}

export class ChatLog {
  /** The latest messages, at most `max`. */
  history: ChatMessage[] = [];
  /** Messages handed over so far, counting a skip for each replace. */
  seq = 0;
  /** seq when the history was last replaced: numbers up to it belong to what no longer holds. */
  private start = 0;
  /** Messages let go from the front of the history since then. */
  private dropped = 0;
  private max: number;

  constructor(max = MAX_HISTORY) {
    this.max = max;
  }

  /** A conversation opened (or read again from its start): everything before it no longer holds. */
  open(batch: Batch): ChatUpdate {
    return this.add({ ...batch, steps: undefined, reset: true })!;
  }

  /** Adds what a transcript tail handed over. Returns what to send, or undefined when nothing changed. */
  add(batch: Batch): ChatUpdate | undefined {
    if (batch.reset) {
      this.history = [];
      this.seq++;
      this.start = this.seq;
      this.dropped = 0;
    } else if (!batch.messages.length && !batch.steps?.length) {
      return undefined;
    }
    const before = this.history.length;
    addBatch(this.history, batch, this.max);
    this.dropped += before + batch.messages.length - this.history.length;
    this.seq += batch.messages.length;
    if (batch.reset) return { messages: this.history, replace: true, upTo: this.seq };
    return { messages: batch.messages, ...(batch.steps?.length ? { steps: batch.steps } : {}), upTo: this.seq };
  }

  /** What a manager that has messages up to `after` lacks: the rest, or everything (replace) when those are gone. */
  since(after: number): ChatUpdate | undefined {
    if (after >= this.seq) return undefined;
    const first = this.start + this.dropped;
    if (after >= first) return { messages: this.history.slice(after - first), upTo: this.seq };
    return { messages: this.history, replace: true, upTo: this.seq };
  }
}
