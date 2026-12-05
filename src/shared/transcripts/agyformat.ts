// Antigravity CLI (agy) keeps each conversation in a SQLite database of its own
// (conversations/<id>.db), one row per step, and each step is a protobuf message with no
// published schema. Which steps hold the prompts and the replies, and in which fields, was found
// by looking (unchanged from agy 1.1 to 1.4.2). It is kept as data, a map, so that when an update
// moves them the manager can work out a new map (agysample.ts) and send it to the workers without
// new code. A map only says where to read: the worst a wrong one can do is show the wrong text.

/** Where the readable parts of a conversation are. Paths are protobuf field numbers, outermost first. */
export interface AgyMap {
  /** A step the person typed: its type, and where its text is in the step's payload. */
  prompt: { type: number; text: number[] };
  /** A step the AI wrote: its type, and where its answer is (absent in a step that only calls tools). */
  reply: { type: number; text: number[] };
  /** Step statuses that mean it is still being written: a step is shown once it has another. */
  working: number[];
  /** Where a step's time (seconds since 1970) is, in its metadata. */
  time?: number[];
  /** The agy version it was made for, as `agy --version` gives it. */
  cliVersion?: string;
}

export const DEFAULT_AGY_MAP: AgyMap = {
  prompt: { type: 14, text: [19, 2] },
  reply: { type: 15, text: [20, 1] },
  working: [8],
  time: [1, 1],
  cliVersion: '1.4.2',
};

export const fieldNo = (n: unknown): boolean => Number.isInteger(n) && (n as number) > 0 && (n as number) < 1 << 29;
const path = (p: unknown) => Array.isArray(p) && p.length > 0 && p.length <= 12 && p.every(fieldNo);
const stepRule = (r: any) => !!r && typeof r === 'object' && Number.isInteger(r.type) && r.type >= 0 && path(r.text);

/** A map as received (from the manager, from an AI), checked for shape and reduced to its known parts. */
export function asAgyMap(value: unknown): AgyMap | undefined {
  const v = value as any;
  if (!v || typeof v !== 'object' || !stepRule(v.prompt) || !stepRule(v.reply)) return undefined;
  if (!Array.isArray(v.working) || v.working.length > 16 || !v.working.every((s: unknown) => Number.isInteger(s) && (s as number) >= 0)) return undefined;
  if (v.time !== undefined && !path(v.time)) return undefined;
  // The same step and field for both would show every prompt twice.
  if (v.prompt.type === v.reply.type && v.prompt.text.join('.') === v.reply.text.join('.')) return undefined;
  return {
    prompt: { type: v.prompt.type, text: [...v.prompt.text] },
    reply: { type: v.reply.type, text: [...v.reply.text] },
    working: [...v.working],
    ...(v.time ? { time: [...v.time] } : {}),
    ...(typeof v.cliVersion === 'string' && /^[\w.+-]{1,40}$/.test(v.cliVersion) ? { cliVersion: v.cliVersion } : {}),
  };
}

export const sameMap = (a: AgyMap, b: AgyMap): boolean => JSON.stringify(asAgyMap(a)) === JSON.stringify(asAgyMap(b));

// ---- Protobuf, read without a schema -------------------------------------------------

interface Field { no: number; wire: number; start: number; end: number; value?: bigint }

function varint(b: Uint8Array, i: number): [bigint, number] {
  let value = 0n;
  for (let shift = 0n; shift < 70n; shift += 7n) {
    const byte = b[i++];
    if (byte === undefined) throw new RangeError('cut short');
    value |= BigInt(byte & 0x7f) << shift;
    if (!(byte & 0x80)) return [value, i];
  }
  throw new RangeError('varint too long');
}

/** The fields of one message, in order. Throws where the bytes are not a message. */
function* fields(b: Uint8Array): Generator<Field> {
  let i = 0;
  while (i < b.length) {
    let key: bigint;
    [key, i] = varint(b, i);
    const no = Number(key >> 3n);
    const wire = Number(key & 7n);
    if (!fieldNo(no)) throw new RangeError('bad field');
    if (wire === 0) {
      let value: bigint;
      [value, i] = varint(b, i);
      yield { no, wire, start: i, end: i, value };
    } else if (wire === 1 || wire === 5) {
      const end = i + (wire === 1 ? 8 : 4);
      if (end > b.length) throw new RangeError('cut short');
      yield { no, wire, start: i, end };
      i = end;
    } else if (wire === 2) {
      let length: bigint;
      [length, i] = varint(b, i);
      const end = i + Number(length);
      if (end > b.length) throw new RangeError('cut short');
      yield { no, wire, start: i, end };
      i = end;
    } else {
      throw new RangeError('bad wire type');
    }
  }
}

/**
 * The first value at a path: the bytes of a length-delimited field, or the number of a varint.
 * Every occurrence of a field on the way is tried in turn, since repeated fields are common.
 */
export function fieldAt(b: Uint8Array, at: number[]): Uint8Array | bigint | undefined {
  const [head, ...rest] = at;
  if (head === undefined) return undefined;
  try {
    for (const f of fields(b)) {
      if (f.no !== head) continue;
      if (!rest.length) return f.wire === 2 ? b.subarray(f.start, f.end) : f.wire === 0 ? f.value : undefined;
      if (f.wire !== 2) continue;
      const hit = fieldAt(b.subarray(f.start, f.end), rest);
      if (hit !== undefined) return hit;
    }
  } catch { /* not a message where one was expected: what was found before it stands */ }
  return undefined;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
function decode(bytes: Uint8Array): string | undefined {
  try { return utf8.decode(bytes); } catch { return undefined; }
}
const readable = (s: string) => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s);

/** The text at a path, when there is text there. */
export function textAt(b: Uint8Array, at: number[]): string | undefined {
  const v = fieldAt(b, at);
  if (!(v instanceof Uint8Array)) return undefined;
  const s = decode(v);
  return s !== undefined && readable(s) ? s : undefined;
}

function isMessage(b: Uint8Array): boolean {
  try { for (const _ of fields(b)) { /* parses to the end */ } return true; } catch { return false; }
}

/**
 * Every field that reads as text, with its path ("19.2"), in order. A length-delimited field is
 * taken for a message when its bytes parse as one with text inside; plain words seldom do.
 */
export function readableFields(b: Uint8Array, prefix = '', depth = 0, out: [string, string][] = []): [string, string][] {
  try {
    for (const f of fields(b)) {
      if (f.wire !== 2) continue;
      const bytes = b.subarray(f.start, f.end);
      const here = prefix ? `${prefix}.${f.no}` : String(f.no);
      const inner: [string, string][] = [];
      let message = false;
      if (depth < 10 && bytes.length > 1) {
        try { readableFields(bytes, here, depth + 1, inner); message = isMessage(bytes); } catch { message = false; }
      }
      const s = decode(bytes);
      if (message && inner.length) out.push(...inner);
      else if (s !== undefined && readable(s)) out.push([here, s]);
      if (out.length > 400) break;
    }
  } catch { /* the rest is not a message */ }
  return out;
}

// ---- Steps ------------------------------------------------------------------------------

/** One row of a conversation's steps table, as far as reading it goes. */
export interface AgyStep {
  idx: number;
  type: number;
  status: number;
  payload: Uint8Array;
  metadata?: Uint8Array;
}

export interface AgyRead {
  role: 'user' | 'assistant';
  text: string;
  /** Epoch ms. */
  at?: number;
}

/** Whether a step is final: not still being written. */
export const finished = (step: Pick<AgyStep, 'status'>, map: AgyMap): boolean => !map.working.includes(step.status);

/** What a step says, by the map: a prompt, a reply, or nothing (tool calls, progress and the like). */
export function readStep(step: AgyStep, map: AgyMap): AgyRead | undefined {
  const rule = step.type === map.prompt.type ? map.prompt : step.type === map.reply.type ? map.reply : undefined;
  if (!rule) return undefined;
  const said = textAt(step.payload, rule.text)?.trim();
  if (!said) return undefined;
  const seconds = map.time && step.metadata ? fieldAt(step.metadata, map.time) : undefined;
  const at = typeof seconds === 'bigint' && seconds > 1_000_000_000n && seconds < 10_000_000_000n ? Number(seconds) * 1000 : undefined;
  return { role: rule === map.prompt ? 'user' : 'assistant', text: said, ...(at ? { at } : {}) };
}
