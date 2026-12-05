// What a transcript parser makes of one record, and what a tail hands over.
import type { ChatMessage, RanWith, ToolStep } from '../protocol/index.ts';
import { effortPattern, modelPattern } from '../protocol/index.ts';

/**
 * A record as a parser reads it: a message (text), the steps the CLI took (steps), or both; and
 * `ran`, the model and effort the CLI noted it was running with, on whatever record notes them.
 */
export type ParsedMessage = ChatMessage & { id?: string; ran?: RanWith };

/** Turns one JSON record of a CLI's transcript into a message, or null when it holds none. */
export type Parser = (record: any) => ParsedMessage | null;

/** What a parser makes of a record that only notes the model and effort, if it names either. */
export function ranRecord(model: unknown, effort: unknown): ParsedMessage | null {
  const ran: RanWith = {
    ...(typeof model === 'string' && modelPattern.test(model) ? { model } : {}),
    ...(typeof effort === 'string' && effortPattern.test(effort) ? { effort } : {}),
  };
  return ran.model || ran.effort ? { role: 'assistant', text: '', ran } : null;
}

/** Notes on a session the model and effort its conversation last noted. Returns whether that changed it. */
export function noteRan(info: { ran?: RanWith }, ran: RanWith | undefined): boolean {
  if (!ran || (!ran.model && !ran.effort) || JSON.stringify(info.ran ?? {}) === JSON.stringify(ran)) return false;
  info.ran = { ...ran };
  return true;
}

/**
 * What a tail hands over. steps: those taken before the first of these messages (after the last
 * one handed over before); the others come with the message they follow. ran: the model and
 * effort the conversation last noted, when that changed. more: there is more to read already,
 * so poll again soon rather than after the usual pause.
 */
export interface Batch {
  messages: ChatMessage[];
  reset: boolean;
  steps?: ToolStep[];
  ran?: RanWith;
  /** How much was read: bytes for a file, rows or steps for a database. */
  bytes?: number;
  more?: boolean;
}

/** Something that hands over a conversation's messages as they are added: a file of JSON lines, or a CLI's database. */
export interface Tail {
  /** The messages since the last call (at most the last `limit`). reset: what was handed over before no longer holds. */
  poll(limit?: number): Promise<Batch>;
  /** Set by a tail whose CLI can move a running session on to another conversation ID. */
  providerSessionId?: string;
}

/**
 * Adds a batch to what has been handed over so far: its first steps go with the last message
 * before it. Messages beyond `max` are let go from the start, and the steps of all but the last
 * `withSteps` are dropped (the manager has them; they are only resent to fill a gap).
 */
export function addBatch(history: ChatMessage[], batch: Batch, max: number, withSteps = 40): void {
  if (batch.steps?.length) {
    const last = history.at(-1);
    if (last) history[history.length - 1] = { ...last, steps: [...(last.steps ?? []), ...batch.steps] };
  }
  history.push(...batch.messages);
  if (history.length > max) history.splice(0, history.length - max);
  for (let i = 0; i < history.length - withSteps; i++) {
    if (!history[i]!.steps) continue;
    const { steps: _dropped, ...m } = history[i]!;
    history[i] = m;
  }
}
