// When agy is updated and the map no longer reads its conversations, a worker sends the manager a
// sample: the readable fields of some steps, and the prompts agy itself recorded. The manager
// searches it for a new map, or asks an AI, and keeps only a map that reads the sample.
import { asAgyMap, finished, readableFields } from './agyformat.ts';
import type { AgyMap, AgyStep } from './agyformat.ts';

export interface AgySampleStep {
  idx: number;
  type: number;
  status: number;
  /** The step's readable fields: path and text, cut short. */
  fields: [string, string][];
}

/** What a worker sends when its map no longer reads a conversation. */
export interface AgySample {
  cliVersion?: string;
  /** Why the worker thinks the map no longer fits. */
  reason: string;
  /** Prompts agy's own history says were typed in this conversation: what the prompt field must hold. */
  knownPrompts: string[];
  steps: AgySampleStep[];
  /** The map that did not fit. */
  map: AgyMap;
}

const MAX_SAMPLE_STEPS = 40;
const MAX_FIELDS = 40;
const MAX_FIELD_TEXT = 400;
/** Fields that are only an ID are no help in telling prompts from replies. */
const idLike = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{32}|-?\d+|[\w-]{16,30})$/i;

export function sampleSteps(steps: AgyStep[]): AgySampleStep[] {
  return steps.slice(0, MAX_SAMPLE_STEPS).map(s => ({
    idx: s.idx, type: s.type, status: s.status,
    fields: readableFields(s.payload).filter(([, t]) => t.trim() && !idLike.test(t.trim()))
      .slice(0, MAX_FIELDS).map(([p, t]) => [p, t.length > MAX_FIELD_TEXT ? `${t.slice(0, MAX_FIELD_TEXT)}…` : t] as [string, string]),
  }));
}

/** A sample as received, checked for shape and size. */
export function asAgySample(value: unknown): AgySample | undefined {
  const v = value as any;
  const map = asAgyMap(v?.map);
  if (!map || typeof v.reason !== 'string' || !Array.isArray(v.knownPrompts) || !Array.isArray(v.steps)) return undefined;
  const str = (s: unknown, max: number) => (typeof s === 'string' ? s.slice(0, max) : undefined);
  const steps = v.steps.slice(0, MAX_SAMPLE_STEPS).flatMap((s: any) => {
    if (!Number.isInteger(s?.idx) || !Number.isInteger(s.type) || !Number.isInteger(s.status) || !Array.isArray(s.fields)) return [];
    const fieldsOk = s.fields.slice(0, MAX_FIELDS).flatMap((f: any) =>
      Array.isArray(f) && typeof f[0] === 'string' && /^\d+(\.\d+){0,11}$/.test(f[0]) && typeof f[1] === 'string' ? [[f[0], f[1].slice(0, MAX_FIELD_TEXT + 1)]] : []);
    return [{ idx: s.idx, type: s.type, status: s.status, fields: fieldsOk }];
  });
  return {
    ...(str(v.cliVersion, 40) ? { cliVersion: str(v.cliVersion, 40) } : {}),
    reason: v.reason.slice(0, 300),
    knownPrompts: v.knownPrompts.flatMap((p: unknown) => (typeof p === 'string' && p.trim() ? [p.slice(0, 2000)] : [])).slice(0, 10),
    steps,
    map,
  };
}

const plain = (s: string) => s.replace(/\s+/g, ' ').trim();
/** A sample's fields are cut short; a prompt matches its field when it starts the same way. */
const sameText = (field: string, full: string) => {
  const f = plain(field.replace(/…$/, ''));
  const p = plain(full);
  return field.endsWith('…') ? p.startsWith(f) : f === p;
};

/** The prompts and replies a map finds in a sample. */
export function readSample(map: AgyMap, sample: AgySample): { prompts: string[]; replies: string[] } {
  const prompts: string[] = [];
  const replies: string[] = [];
  const pick = (step: AgySampleStep, rule: AgyMap['prompt']) => step.fields.find(([p]) => p === rule.text.join('.'))?.[1]?.trim();
  for (const step of sample.steps) {
    if (!finished(step, map)) continue;
    if (step.type === map.prompt.type) { const t = pick(step, map.prompt); if (t) prompts.push(t); }
    else if (step.type === map.reply.type) { const t = pick(step, map.reply); if (t) replies.push(t); }
  }
  return { prompts, replies };
}

/** Why a map does not read a sample, or undefined when it does. */
export function mapProblem(value: unknown, sample: AgySample): string | undefined {
  const map = asAgyMap(value);
  if (!map) return 'it is not a map of the expected shape';
  const { prompts, replies } = readSample(map, sample);
  if (!prompts.length) return 'it finds no prompts';
  const missed = sample.knownPrompts.filter(known => !prompts.some(p => sameText(p, known)));
  if (missed.length) return `it does not find ${missed.length === 1 ? 'a prompt' : `${missed.length} prompts`} agy recorded`;
  if (!replies.length) return 'it finds no replies';
  if (replies.some(r => prompts.some(p => plain(p) === plain(r)))) return 'it reads prompts as replies';
  return undefined;
}

/**
 * A new map found without AI: the step type and field that hold every prompt agy recorded, with
 * the reply rule kept if it still finds replies. Undefined when that does not settle it.
 */
export function searchMap(sample: AgySample, current: AgyMap): AgyMap | undefined {
  if (!sample.knownPrompts.length) return undefined;
  const holding = new Map<string, Set<number>>();
  for (const step of sample.steps) {
    for (const [p, t] of step.fields) {
      sample.knownPrompts.forEach((known, i) => {
        if (!sameText(t, known)) return;
        const key = `${step.type}|${p}`;
        if (!holding.has(key)) holding.set(key, new Set());
        holding.get(key)!.add(i);
      });
    }
  }
  // Every recorded prompt, in the shortest path (agy has kept a second copy deeper in).
  const best = [...holding].filter(([, found]) => found.size === sample.knownPrompts.length)
    .map(([key]) => { const [type, p] = key.split('|'); return { type: Number(type), text: p!.split('.').map(Number) }; })
    .sort((a, b) => a.text.length - b.text.length)[0];
  if (!best) return undefined;
  const map: AgyMap = { ...current, prompt: best, ...(sample.cliVersion ? { cliVersion: sample.cliVersion } : {}) };
  return mapProblem(map, sample) ? undefined : map;
}
