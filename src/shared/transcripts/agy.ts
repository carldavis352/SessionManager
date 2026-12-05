// Reading Antigravity CLI (agy) conversations and its own notes. What it leaves in
// ~/.gemini/antigravity-cli (as seen with agy 1.4.2):
// - conversations/<id>.db: the conversation (see agyformat.ts), created with its first prompt;
// - cache/last_conversations.json: the latest conversation in each folder;
// - history.jsonl: each prompt typed, with its folder and conversation;
// - settings.json: its own default model and the folders it trusts.
// Finding a new session's conversation and running `agy models` are the worker's job.
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChatMessage, ModelOption } from '../protocol/index.ts';
import { modelPattern } from '../protocol/index.ts';
import { DEFAULT_AGY_MAP, finished, readStep } from './agyformat.ts';
import type { AgyMap, AgyStep } from './agyformat.ts';
import { sampleSteps } from './agysample.ts';
import type { AgySample } from './agysample.ts';
import { withReadOnlyDb } from './hermes.ts';
import { normPath, uuidRegex } from './paths.ts';
import type { Batch, Tail } from './records.ts';
import { MAX_MESSAGE_TEXT, redactShort } from './text.ts';

export const agyHome = (home: string): string => join(home, '.gemini', 'antigravity-cli');
export const agyConversations = (home: string): string => join(agyHome(home), 'conversations');

/** The model the app gives agy when none is chosen, where agy offers it. */
export const ARGON = 'gemini-4-argon';

const bytes = (v: unknown) => (v instanceof Uint8Array ? v : new Uint8Array());

/** A step larger than this is read empty (its words are not shown): one huge tool output cannot stall a poll. */
export const MAX_AGY_STEP_BYTES = 4 * 1024 * 1024;

export interface AgyReadOptions {
  /** The most steps read. Default 500. */
  max?: number;
  /** Stop once this many bytes of steps are read (at least one step is). Default 8 MiB. */
  maxBytes?: number;
  /** The newest steps from fromIdx on, rather than the oldest (returned oldest first either way). */
  newest?: boolean;
}

/** A conversation's steps from `fromIdx` on, bounded in steps and in bytes. more: there are more to read. */
export function readAgySteps(path: string, fromIdx: number, options: AgyReadOptions = {}): { steps: AgyStep[]; more: boolean } {
  const max = options.max ?? 500;
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  const big = MAX_AGY_STEP_BYTES;
  return withReadOnlyDb(path, db => {
    const query = db.prepare(`SELECT idx, step_type, status,
      CASE WHEN length(step_payload) > ${big} THEN NULL ELSE step_payload END AS step_payload,
      CASE WHEN length(metadata) > ${big} THEN NULL ELSE metadata END AS metadata
      FROM steps WHERE idx >= ? ORDER BY idx ${options.newest ? 'DESC' : 'ASC'} LIMIT ?`);
    const steps: AgyStep[] = [];
    let size = 0;
    let more = false;
    for (const r of query.iterate(fromIdx, max + 1) as Iterable<any>) {
      if (steps.length >= max || (steps.length && size >= maxBytes)) { more = true; break; }
      const step = { idx: Number(r.idx), type: Number(r.step_type), status: Number(r.status), payload: bytes(r.step_payload), metadata: bytes(r.metadata) };
      size += step.payload.length + step.metadata.length;
      steps.push(step);
    }
    if (options.newest) steps.reverse();
    return { steps, more };
  });
}

/** Whether agy is writing a reply in this conversation right now (its last step is unfinished). */
export function agyBusy(path: string, map: AgyMap = DEFAULT_AGY_MAP): boolean | undefined {
  try {
    return withReadOnlyDb(path, db => {
      const last = db.prepare('SELECT status FROM steps ORDER BY idx DESC LIMIT 1').get() as any;
      return last ? !finished({ status: Number(last.status) }, map) : undefined;
    });
  } catch {
    return undefined;
  }
}

/** agy's note of the latest conversation in each folder (cache/last_conversations.json), keyed by normPath. */
export function latestByFolder(notes: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (notes && typeof notes === 'object' && !Array.isArray(notes)) {
    for (const [folder, id] of Object.entries(notes)) if (typeof id === 'string' && uuidRegex.test(id)) out.set(normPath(folder), id);
  }
  return out;
}

export interface TypedPrompt { text: string; at: number; folder: string; conversation: string }

/** The prompts in agy's history.jsonl, oldest first (slash commands left out). */
export function parseTypedPrompts(text: string): TypedPrompt[] {
  return text.split('\n').flatMap(line => {
    try {
      const r = JSON.parse(line);
      if (typeof r?.display !== 'string' || r.type === 'slash_command' || typeof r.conversationId !== 'string' || !uuidRegex.test(r.conversationId)) return [];
      return [{ text: r.display, at: Number(r.timestamp) || 0, folder: typeof r.workspace === 'string' ? r.workspace : '', conversation: r.conversationId }];
    } catch { return []; }
  });
}

/** The latest prompts agy recorded as typed: only the end of history.jsonl is read (it only grows). */
export async function readTypedPrompts(home: string, tailBytes = 400_000): Promise<TypedPrompt[]> {
  try {
    const fh = await open(join(agyHome(home), 'history.jsonl'), 'r');
    try {
      const size = (await fh.stat()).size;
      const start = Math.max(0, size - tailBytes);
      const b = Buffer.alloc(size - start);
      const { bytesRead } = await fh.read(b, 0, b.length, start);
      const text = b.subarray(0, bytesRead).toString('utf8');
      // A cut first line is dropped.
      return parseTypedPrompts(start > 0 ? text.slice(text.indexOf('\n') + 1) : text);
    } finally {
      await fh.close();
    }
  } catch {
    return [];
  }
}

export interface AgyTailOptions {
  /** The map in use; the worker's, which the manager may replace. A new one makes the tail read again. */
  map?: () => AgyMap;
  /** Where a conversation the map does not read is reported (the worker sends it to the manager). */
  onTrouble?: (sample: AgySample) => void;
  /** agy's own record of the prompts typed, to check the map against. */
  typedPrompts?: () => Promise<TypedPrompt[]>;
  cliVersion?: () => string | undefined;
  /** Checking the map reads the latest steps of the conversation: at most this often. Default 60 s. */
  checkEveryMs?: number;
  /** The most steps, and bytes of them, a check reads (the newest). Default 2000 steps, 8 MiB. */
  checkSteps?: number;
  checkBytes?: number;
  /** Joining a conversation, start this many steps from its end. Default 2000. */
  backlogSteps?: number;
  /** The most steps read in one poll. Default 500. */
  maxStepsPerPoll?: number;
}

/** Follows one agy conversation in its database, like JsonlTail follows a file. */
export class AgyTail implements Tail {
  providerSessionId: string;
  private path: string;
  /** Steps before this one are read and handed over; undefined before the first poll. */
  private next: number | undefined;
  private map: () => AgyMap;
  private readWith: AgyMap;
  /** The map this conversation was last reported with: once is enough. */
  private reported?: AgyMap;
  private checkedAt = 0;
  private options: AgyTailOptions;

  constructor(path: string, conversation: string, options: AgyTailOptions = {}) {
    this.path = path;
    this.providerSessionId = conversation;
    this.options = options;
    this.map = options.map ?? (() => DEFAULT_AGY_MAP);
    this.readWith = this.map();
  }

  async poll(limit = Infinity): Promise<Batch> {
    const map = this.map();
    // A new map: the conversation is read again with it.
    const reset = this.readWith !== map;
    if (reset) {
      this.readWith = map;
      this.next = undefined;
    }
    if (this.next === undefined) this.next = this.startIdx();
    const max = this.options.maxStepsPerPoll ?? 500;
    const { steps, more } = readAgySteps(this.path, this.next, { max });
    const messages: ChatMessage[] = [];
    for (const [i, step] of steps.entries()) {
      // A reply still being written is shown once it is done, whole. One left unfinished (agy was
      // closed mid-reply) has steps after it once the conversation goes on, and is taken as it is.
      if (!finished(step, map) && i === steps.length - 1 && !more) break;
      this.next = step.idx + 1;
      const read = readStep(step, map);
      if (read) messages.push({ role: read.role, text: redactShort(read.text, MAX_MESSAGE_TEXT), ...(read.at ? { timestamp: new Date(read.at).toISOString() } : {}) });
    }
    if (steps.length) await this.check(map);
    return { messages: messages.length > limit ? messages.slice(-limit) : messages, reset, bytes: steps.length, more };
  }

  private startIdx(): number {
    const backlog = this.options.backlogSteps ?? 2000;
    const last = withReadOnlyDb(this.path, db => db.prepare('SELECT MAX(idx) AS idx FROM steps').get() as any);
    return last?.idx == null ? 0 : Math.max(0, Number(last.idx) - backlog + 1);
  }

  /**
   * Whether the map still reads this conversation: it must find the prompts agy recorded as typed
   * in it (those older than a few seconds) and find something once there are a few finished steps.
   * When it does not, a sample goes to `onTrouble`, once per map.
   */
  private async check(map: AgyMap): Promise<void> {
    const { onTrouble, typedPrompts } = this.options;
    if (!onTrouble || this.reported === map) return;
    if (Date.now() - this.checkedAt < (this.options.checkEveryMs ?? 60_000)) return;
    this.checkedAt = Date.now();
    // Only the newest steps, bounded in number and bytes: never the whole conversation at once.
    let all: AgyStep[];
    let older: boolean;
    try {
      const max = this.options.checkSteps ?? 2000;
      ({ steps: all, more: older } = readAgySteps(this.path, 0, { max, maxBytes: this.options.checkBytes ?? 8 * 1024 * 1024, newest: true }));
    } catch { return; }
    const done = all.filter(s => finished(s, map));
    const read = done.map(s => readStep(s, map)).filter(r => !!r);
    const prompts = read.filter(r => r.role === 'user').map(r => r.text.replace(/\s+/g, ' ').trim());
    // With older steps left unread, only prompts typed since the oldest step read can be checked.
    const since = older ? read.reduce((min, r) => Math.min(min, r.at ?? Infinity), Infinity) : 0;
    // A pasted prompt can be recorded as a stand-in ("[Pasted text #1]"), which is no use for checking.
    const known = (typedPrompts ? await typedPrompts() : [])
      .filter(t => t.conversation === this.providerSessionId && t.at >= since && Date.now() - t.at > 10_000 && !/\[(?:pasted|image)\b/i.test(t.text))
      .map(t => t.text);
    const missed = known.filter(k => !prompts.includes(k.replace(/\s+/g, ' ').trim()));
    const reason = missed.length ? `the map does not find ${missed.length} of the ${known.length} prompts agy recorded`
      : done.length >= 3 && !read.length ? `the map finds nothing in ${done.length} finished steps`
      : done.length >= 6 && prompts.length && !read.some(r => r.role === 'assistant') ? 'the map finds prompts but no replies'
      : undefined;
    if (!reason) return;
    this.reported = map;
    const cliVersion = this.options.cliVersion?.();
    onTrouble({ ...(cliVersion ? { cliVersion } : {}), reason, knownPrompts: known.slice(-10), steps: sampleSteps(done), map });
  }
}

/** The models `agy models` lists: one per line, its id and name separated by a tab. */
export function parseAgyModelList(out: string): { id: string; name: string }[] {
  return out.split('\n').flatMap(line => {
    const m = line.trim().match(/^([\w.:/@+-]{1,120})\t(.{1,120})$/);
    return m ? [{ id: m[1]!, name: m[2]!.trim() }] : [];
  });
}

/** agy says it is signed out: 1.4 "Authentication required. Please visit the URL…", 1.5.7 "Please sign in to view available models." */
export const agySaysSignedOut = (out: string): boolean => /Authentication required|Please sign in/i.test(out);

const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const byEffort = (a: string, b: string) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b);

/**
 * agy's models grouped by model with their efforts: it lists each effort as a model of its own
 * ("gemini-4-argon-high", "Gemini 4 Argon (High)") but takes them apart (`--model gemini-4-argon
 * --effort high`). The app's default is Gemini 4 Argon wherever agy offers it, else agy's own
 * (its settings.json names it by name: `ownDefault`).
 */
export function groupAgyModels(listed: { id: string; name: string }[], ownDefault?: unknown): { models?: ModelOption[]; efforts?: string[]; defaultModel?: string } {
  const grouped = new Map<string, ModelOption & { efforts: string[] }>();
  for (const m of listed) {
    const parts = m.name.match(/^(.*?)\s*\((\w+)\)$/);
    // "(Medium)" is an effort where the id ends with it too. "Orchestrator (Argon)" is a model that takes none.
    const said = parts?.[2]?.toLowerCase();
    const effort = said && m.id.endsWith(`-${said}`) ? said : undefined;
    const id = effort ? m.id.slice(0, -effort.length - 1) : m.id;
    if (!modelPattern.test(id)) continue;
    const entry = grouped.get(id) ?? { id, name: effort ? parts![1]! : m.name, efforts: [] };
    if (effort && !entry.efforts.includes(effort)) entry.efforts.push(effort);
    grouped.set(id, entry);
  }
  const models: ModelOption[] = [...grouped.values()].map(m => ({ ...m, efforts: [...m.efforts].sort(byEffort) }));
  const efforts = [...new Set(models.flatMap(m => m.efforts ?? []))].sort(byEffort);
  let defaultModel: string | undefined;
  if (models.some(m => m.id === ARGON)) defaultModel = ARGON;
  else if (typeof ownDefault === 'string') {
    const base = ownDefault.replace(/\s*\(\w+\)$/, '');
    defaultModel = (models.find(m => m.name === ownDefault) ?? models.find(m => m.name === base))?.id;
  }
  return { ...(models.length ? { models, efforts } : {}), ...(defaultModel ? { defaultModel } : {}) };
}
