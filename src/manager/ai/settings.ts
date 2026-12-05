// The "assistant" part of manager.json, checked where it is used:
//   { "backend": "auto" | "claude-cli" | "api" | "off", "model": "claude-opus-5-5", "timeoutSeconds": 180,
//     "summarizeEvery": 40, "summarizeFoundEvery": 0, "quietSeconds": 60, "keepRecentMessages": 50,
//     "limits": { "tokenPerHour": 10, "tokenPerDay": 50, "ownerPerHour": 120, "ownerPerDay": 600,
//                 "systemPerHour": 30, "systemPerDay": 200, "concurrent": 4 } }
// Whether summaries are made on their own, and whether they replace the messages they cover, is the
// owner's choice on the Models page, not a setting here.
import { ConfigError } from '../../shared/config.ts';
import { modelPattern } from '../../shared/protocol/index.ts';
import type { AssistantConfig } from './assistant.ts';
import { DEFAULT_LIMITS } from './limits.ts';
import type { Limits } from './limits.ts';
import type { SummaryOptions } from './summaries.ts';

const BACKENDS = ['auto', 'claude-cli', 'api', 'off'] as const;

/** One number setting of an object, within bounds. */
function numberOf(raw: Record<string, unknown>, where: string, key: string, min: number, max: number): number | undefined {
  const v = raw[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new ConfigError(`manager.json: "${where}.${key}" must be a number from ${min} to ${max}`);
  return v;
}

function limitsOf(value: unknown): Limits {
  if (value === undefined) return DEFAULT_LIMITS;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConfigError('manager.json: "assistant.limits" must be an object');
  const raw = value as Record<string, unknown>;
  const known = ['tokenPerHour', 'tokenPerDay', 'ownerPerHour', 'ownerPerDay', 'systemPerHour', 'systemPerDay', 'concurrent'];
  const unknown = Object.keys(raw).filter(k => !known.includes(k));
  if (unknown.length) throw new ConfigError(`manager.json: "assistant.limits" has no setting "${unknown[0]!.slice(0, 40)}" (it has ${known.join(', ')})`);
  const n = (key: string, fallback: number, min = 0) => numberOf(raw, 'assistant.limits', key, min, 100_000) ?? fallback;
  const d = DEFAULT_LIMITS;
  // At least two at once, so that one is always left for the owner.
  return {
    token: { perHour: n('tokenPerHour', d.token.perHour), perDay: n('tokenPerDay', d.token.perDay) },
    owner: { perHour: n('ownerPerHour', d.owner.perHour), perDay: n('ownerPerDay', d.owner.perDay) },
    system: { perHour: n('systemPerHour', d.system.perHour), perDay: n('systemPerDay', d.system.perDay) },
    concurrent: n('concurrent', d.concurrent, 2),
  };
}

export function assistantSettings(raw: Record<string, unknown>): { assistant: AssistantConfig; summaries: SummaryOptions; limits: Limits } {
  const known = new Set(['backend', 'model', 'timeoutSeconds', 'summarizeEvery', 'summarizeFoundEvery', 'quietSeconds', 'keepRecentMessages', 'limits']);
  const unknown = Object.keys(raw).filter(k => !known.has(k));
  if (unknown.length) throw new ConfigError(`manager.json: "assistant" has no setting "${unknown[0]!.slice(0, 40)}" (it has ${[...known].join(', ')})`);
  const number = (key: string, min: number, max: number) => numberOf(raw, 'assistant', key, min, max);
  const backend = raw.backend;
  if (backend !== undefined && !BACKENDS.includes(backend as typeof BACKENDS[number])) throw new ConfigError(`manager.json: "assistant.backend" must be one of ${BACKENDS.join(', ')}`);
  const model = raw.model;
  if (model !== undefined && (typeof model !== 'string' || !modelPattern.test(model))) throw new ConfigError('manager.json: "assistant.model" must be a model name');
  const timeout = number('timeoutSeconds', 10, 3600);
  const quiet = number('quietSeconds', 0, 86_400);
  return {
    assistant: { ...(backend ? { backend: backend as AssistantConfig['backend'] } : {}), ...(model ? { model: model as string } : {}), ...(timeout ? { timeoutMs: timeout * 1000 } : {}) },
    summaries: { summarizeEvery: number('summarizeEvery', 0, 100_000), summarizeFoundEvery: number('summarizeFoundEvery', 0, 100_000),
      quietMs: quiet === undefined ? undefined : quiet * 1000, keepRecent: number('keepRecentMessages', 1, 2_000) },
    limits: limitsOf(raw.limits),
  };
}
