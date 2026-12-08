// What each CLI that keeps a file of JSON lines (Claude, Codex, Grok) writes, read as messages.
// Pure functions of one record: finding and following the file is the worker's job.
import type { Parser } from './records.ts';
import { ranRecord } from './records.ts';
import { claudeSteps, cleanId, cleanTimestamp, codexStep, grokSteps } from './steps.ts';
import { MAX_MESSAGE_TEXT, redactShort, textParts } from './text.ts';

/** A message's words, cut to MAX_MESSAGE_TEXT and then redacted. */
const words = (text: string) => redactShort(text, MAX_MESSAGE_TEXT);

/** Only text IDs and times that fit the protocol are kept; others are dropped (the tail then tells messages apart by content). */
const idAndTime = (id: unknown, timestamp: unknown) => {
  const i = cleanId(id);
  const t = cleanTimestamp(timestamp);
  return { ...(t ? { timestamp: t } : {}), ...(i ? { id: i } : {}) };
};

export const parseClaude: Parser = r => {
  // Each request it sends notes the model and effort it went out with (Claude Code 2.1.3xx).
  if (r?.type === 'api-request') return r.isSidechain ? null : ranRecord(r.params?.model, r.params?.output_config?.effort);
  if (!r || r.isMeta || r.isSidechain || !['user', 'assistant'].includes(r.type)) return null;
  const role = r.message?.role;
  if (role !== 'user' && role !== 'assistant') return null;
  // The tools it called, and their results (recorded as user turns).
  const steps = claudeSteps(r);
  let text = textParts(r.message?.content);
  // What /effort printed: the effort it runs with from now on, for a Claude Code that does not note its requests.
  const effortSet = role === 'user' ? /<local-command-stdout>Set effort level to (\w+)/.exec(text) : null;
  if (effortSet) return ranRecord(undefined, effortSet[1]);
  // Notices Claude Code inserts itself (background task results, reminders, slash-command echoes)
  // are recorded as user turns but were not typed by anyone.
  if (role === 'user' && /^\s*<(task-notification|system-reminder|local-command-\w+|command-name)\b/.test(text)) text = '';
  // Its replies name their model too, for a Claude Code that does not note its requests.
  const ran = role === 'assistant' ? ranRecord(r.message?.model, undefined)?.ran : undefined;
  if (!text && !steps.length) return ran ? { role, text: '', ran } : null;
  return { role, text: text ? words(text) : '', ...idAndTime(r.uuid, r.timestamp), ...(steps.length ? { steps } : {}), ...(ran ? { ran } : {}) };
};

export const parseCodex: Parser = r => {
  // Each turn notes the model and effort it runs with.
  if (r?.type === 'turn_context') return ranRecord(r.payload?.model, r.payload?.effort ?? r.payload?.collaboration_mode?.settings?.reasoning_effort);
  if (r?.type !== 'response_item') return null;
  if (r.payload?.type !== 'message') {
    const step = codexStep(r);
    return step ? { role: 'assistant', text: '', steps: [step] } : null;
  }
  const role = r.payload.role;
  if (role !== 'user' && role !== 'assistant') return null;
  const text = textParts(r.payload.content);
  if (!text) return null;
  return { role, text: words(text), ...idAndTime(r.payload.id, r.timestamp) };
};

export const parseGrok: Parser = r => {
  if (!r || r.synthetic_reason) return null;
  const steps = grokSteps(r);
  if (r.type === 'tool_result') return steps.length ? { role: 'assistant', text: '', steps } : null;
  if (r.type !== 'user' && r.type !== 'assistant') return null;
  const text = textParts(r.content);
  // Its replies name the model and effort they came from.
  const ran = r.type === 'assistant' ? ranRecord(r.model_id, r.reasoning_effort)?.ran : undefined;
  if (!text && !steps.length) return ran ? { role: 'assistant', text: '', ran } : null;
  return { role: r.type, text: text ? words(text) : '', ...idAndTime(r.id, r.timestamp), ...(steps.length ? { steps } : {}), ...(ran ? { ran } : {}) };
};

/** The parsers for the CLIs whose transcripts are files of JSON lines. */
export const jsonlParsers = { claude: parseClaude, codex: parseCodex, grok: parseGrok } as const;
