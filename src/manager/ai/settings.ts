// The "assistant" part of manager.json, checked where it is used:
//   { "backend": "auto" | "claude-cli" | "api" | "off", "model": "claude-opus-5-5", "timeoutSeconds": 180,
//     "summarizeEvery": 40, "summarizeFoundEvery": 0, "quietSeconds": 60, "keepRecentMessages": 50 }
import { ConfigError } from '../../shared/config.ts';
import { modelPattern } from '../../shared/protocol/index.ts';
import type { AssistantConfig } from './assistant.ts';
import type { SummaryOptions } from './summaries.ts';

const BACKENDS = ['auto', 'claude-cli', 'api', 'off'] as const;

export function assistantSettings(raw: Record<string, unknown>): { assistant: AssistantConfig; summaries: SummaryOptions } {
  const known = new Set(['backend', 'model', 'timeoutSeconds', 'summarizeEvery', 'summarizeFoundEvery', 'quietSeconds', 'keepRecentMessages']);
  const unknown = Object.keys(raw).filter(k => !known.has(k));
  if (unknown.length) throw new ConfigError(`manager.json: "assistant" has no setting "${unknown[0]!.slice(0, 40)}" (it has ${[...known].join(', ')})`);
  const number = (key: string, min: number, max: number): number | undefined => {
    const v = raw[key];
    if (v === undefined) return undefined;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new ConfigError(`manager.json: "assistant.${key}" must be a number from ${min} to ${max}`);
    return v;
  };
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
  };
}
