// The steps AI CLIs take between their words (commands, files read and changed, searches), read
// from their conversations for the chat: each named in a line, with what it was given and what
// came back, shortened. They are redacted the same way as the words.
import { createHash } from 'node:crypto';
import type { ToolKind, ToolStep } from '../protocol/index.ts';
import { idPattern } from '../protocol/index.ts';
import { redactShort } from './text.ts';

const MAX_INPUT = 2_000;
const MAX_OUTPUT = 4_000;
const MAX_TITLE = 200;

/** The first line of text, redacted and cut to a title (only the start of a long line is looked at). */
const firstLine = (text: string) => {
  const trimmed = text.trimStart();
  const end = trimmed.indexOf('\n');
  const line = redactShort(end >= 0 ? trimmed.slice(0, end) : trimmed, MAX_TITLE * 4).split('\n')[0]!.replace(/\s+/g, ' ').trim();
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line;
};
/** Cut first, then redacted: never a regular expression over a whole huge output. */
const clean = (text: string, max: number) => redactShort(text, max);

/** A message's or step's ID as the CLI wrote it, when it is one the protocol takes. */
export const cleanId = (v: unknown): string | undefined => (typeof v === 'string' && idPattern.test(v) ? v : undefined);

/** A step's ID: as written when it fits, else a hash of it, so a call and its result still pair up. */
export const stepId = (v: unknown): string | undefined =>
  typeof v !== 'string' || !v ? undefined : idPattern.test(v) ? v : `h${createHash('sha256').update(v).digest('hex').slice(0, 40)}`;

/** A record's time, kept only when it is short text (an ISO time); anything else is dropped. */
export const cleanTimestamp = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length > 0 && v.length <= 64 && !/[\x00-\x1f\x7f]/.test(v) ? v : undefined;
const at = (timestamp: unknown) => {
  const t = cleanTimestamp(timestamp);
  return t ? { timestamp: t } : {};
};

/**
 * JSON for display, bounded: objects deeper than maxDepth are shown as "…", and writing stops once
 * it is longer than maxLength. Never throws (a cycle or a 20,000-deep nesting included).
 */
export function boundedJson(value: unknown, maxDepth = 12, maxLength = 64 * 1024): string {
  const out: string[] = [];
  let length = 0;
  const put = (s: string) => { out.push(s); length += s.length; };
  const walk = (v: unknown, depth: number, indent: string): void => {
    if (length > maxLength) return;
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return put(String(v));
    if (typeof v === 'string') return put(JSON.stringify(v.length > maxLength ? v.slice(0, maxLength) : v));
    if (typeof v !== 'object') return put('null');
    if (depth >= maxDepth) return put('"…"');
    const inner = `${indent}  `;
    const entries: [string | undefined, unknown][] = Array.isArray(v) ? v.map(x => [undefined, x]) : Object.entries(v);
    if (!entries.length) return put(Array.isArray(v) ? '[]' : '{}');
    put(Array.isArray(v) ? '[' : '{');
    entries.forEach(([key, x], i) => {
      if (length > maxLength) return;
      put(`${i ? ',' : ''}\n${inner}${key === undefined ? '' : `${JSON.stringify(key)}: `}`);
      walk(x, depth + 1, inner);
    });
    put(`\n${indent}${Array.isArray(v) ? ']' : '}'}`);
  };
  walk(value, 0, '');
  return out.join('');
}

/** A diff of text taken out and put in, as lines with - and +, and how many of each. */
function lineChange(before: string, after: string): { diff: string; added: number; removed: number } {
  const old = before ? before.split('\n') : [];
  const put = after ? after.split('\n') : [];
  return { diff: [...old.map(l => `-${l}`), ...put.map(l => `+${l}`)].join('\n'), added: put.length, removed: old.length };
}

/** The lines a patch adds and takes out, and the files it touches (Codex's apply_patch, a unified diff). */
function patchChange(patch: string): { files: string[]; added: number; removed: number } {
  const files = [...patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$|^\+\+\+ (?:b\/)?(.+)$/gm)]
    .map(m => (m[1] ?? m[2])!.trim()).filter(f => f !== '/dev/null');
  const lines = patch.split('\n');
  return {
    files: [...new Set(files)],
    added: lines.filter(l => l.startsWith('+') && !l.startsWith('+++')).length,
    removed: lines.filter(l => l.startsWith('-') && !l.startsWith('---')).length,
  };
}

const EDIT = /edit|write|replace|patch|create|delete|insert|notebook|apply/i;
const READ = /read|view|cat\b|open|list|^ls$|get_file/i;
const SEARCH = /grep|glob|search|find/i;
const WEB = /web|fetch|url|browse/i;
const COMMAND = /bash|shell|powershell|command|exec|terminal|^run/i;

const pick = (a: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) if (typeof a[k] === 'string' && (a[k] as string).trim()) return a[k] as string;
  return undefined;
};

/** "mcp__claude-in-chrome__navigate" as "claude-in-chrome: navigate"; other names as they are. */
const toolName = (name: string) => {
  const m = name.match(/^mcp__(.+?)__(.+)$/);
  return m ? `${m[1]}: ${m[2]!.replace(/_/g, ' ')}` : name;
};

/** A call to a tool, named for the chat from the tool's name and what it was given. */
export function describeCall(name: string, args: unknown): Omit<ToolStep, 'id'> {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
  const command = Array.isArray(a.command) ? a.command.filter(x => typeof x === 'string').join(' ') : pick(a, 'command', 'cmd');
  const file = pick(a, 'file_path', 'target_file', 'notebook_path', 'filePath', 'path', 'file', 'target_directory', 'directory');
  const query = pick(a, 'pattern', 'query', 'regex', 'search');
  const url = pick(a, 'url');
  const rest = typeof args === 'string' ? args : Object.keys(a).length ? boundedJson(a) : '';
  const withRest = rest ? { input: clean(rest, MAX_INPUT) } : {};
  const base = { tool: name };
  const as = (kind: ToolKind, title: string) => ({ ...base, kind, title: firstLine(title), ...withRest });
  // Claude Code loading the descriptions of more tools: not a search of the owner's files.
  if (name === 'ToolSearch') return as('other', 'Loaded tools');
  if (command && (COMMAND.test(name) || !file)) {
    return { ...base, kind: 'command', title: firstLine(pick(a, 'description') ?? command), input: clean(command, MAX_INPUT) };
  }
  if (file && EDIT.test(name)) {
    const before = pick(a, 'old_string', 'old_str', 'oldText') ?? '';
    const after = pick(a, 'new_string', 'new_str', 'newText', 'content', 'contents', 'code_edit', 'new_source') ?? '';
    const change = Array.isArray(a.edits)
      ? (a.edits as any[]).map(e => lineChange(typeof e?.old_string === 'string' ? e.old_string : '', typeof e?.new_string === 'string' ? e.new_string : ''))
        .reduce((all, c) => ({ diff: all.diff ? `${all.diff}\n${c.diff}` : c.diff, added: all.added + c.added, removed: all.removed + c.removed }), { diff: '', added: 0, removed: 0 })
      : lineChange(before, after);
    return { ...base, kind: 'edit', title: firstLine(file), ...(change.diff ? { input: clean(change.diff, MAX_INPUT) } : {}), added: change.added, removed: change.removed };
  }
  if (/^(task|agent)$/i.test(name) || /subagent|spawn_agent/i.test(name)) return as('agent', pick(a, 'description', 'prompt', 'task') ?? toolName(name));
  if (file && READ.test(name)) return as('read', file);
  if ((url || query) && WEB.test(name)) return as('web', (url ?? query)!);
  if (query && SEARCH.test(name)) return as('search', query + (file ? ` in ${file}` : ''));
  if (file && !name.startsWith('mcp__')) return as(READ.test(name) || !EDIT.test(name) ? 'read' : 'edit', file);
  const hint = pick(a, 'description', 'url', 'query', 'action', 'name');
  return as('other', toolName(name) + (hint ? ` (${hint})` : ''));
}

/** What a tool's result holds, as text: Claude's string or text blocks, Codex's output items. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content === undefined || content === null ? '' : boundedJson(content);
  return content.map(c => (typeof c?.text === 'string' ? c.text : c?.type === 'image' || c?.type === 'input_image' ? '[picture]' : '')).filter(Boolean).join('\n');
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function result(id: string, output: string, failed: boolean, timestamp: unknown): ToolStep {
  return { id, done: true, ...(failed ? { failed: true } : {}), ...(output.trim() ? { output: clean(output, MAX_OUTPUT) } : {}), ...at(timestamp) };
}

/** Claude: the tools an assistant record calls, or the results a user record carries. */
export function claudeSteps(r: any): ToolStep[] {
  const content = r?.message?.content;
  if (!Array.isArray(content)) return [];
  const steps: ToolStep[] = [];
  for (const b of content) {
    const callId = stepId(b?.id);
    const resultId = stepId(b?.tool_use_id);
    if (b?.type === 'tool_use' && callId && typeof b.name === 'string') {
      steps.push({ id: callId, ...describeCall(b.name.slice(0, 200), b.input), ...at(r.timestamp) });
    } else if (b?.type === 'tool_result' && resultId) {
      const step = result(resultId, resultText(b.content), !!b.is_error, r.timestamp);
      // A change to a file, as Claude Code worked it out: its hunks with the lines around them.
      const patch = content.length === 1 ? r.toolUseResult?.structuredPatch : undefined;
      const hunks = Array.isArray(patch) ? patch.filter((h: unknown) => !!h && typeof h === 'object') : [];
      if (hunks.length && !b.is_error) {
        const lines: string[] = hunks.flatMap((h: any) => [`@@ -${num(h.oldStart)},${num(h.oldLines)} +${num(h.newStart)},${num(h.newLines)} @@`, ...(Array.isArray(h.lines) ? h.lines.filter((l: unknown) => typeof l === 'string') : [])]);
        step.output = clean(lines.join('\n'), MAX_OUTPUT);
        step.added = lines.filter(l => l.startsWith('+')).length;
        step.removed = lines.filter(l => l.startsWith('-')).length;
      }
      steps.push(step);
    }
  }
  return steps;
}

const parseJson = (text: unknown) => {
  if (typeof text !== 'string') return text;
  try { return JSON.parse(text); } catch { return text; }
};

/** The commands a Codex script runs (its `exec` tool runs JavaScript that calls exec_command({ cmd })). */
function scriptCommands(script: string): string[] {
  const out: string[] = [];
  // Only the start of a long script, and quoted commands of a bounded length: the pattern stays linear.
  for (const m of script.slice(0, 64 * 1024).matchAll(/\bcmd["']?[ \t]*:[ \t]*("(?:[^"\\\n]|\\.){0,4096}"|'(?:[^'\\\n]|\\.){0,4096}'|`(?:[^`\\]|\\.){0,4096}`)/g)) {
    const quoted = m[1]!;
    if (quoted[0] === '"') {
      try { out.push(JSON.parse(quoted)); continue; } catch { /* as it is, below */ }
    }
    out.push(quoted.slice(1, -1).replace(/\\(["'`\\])/g, '$1'));
  }
  return out;
}

/** Codex: a call or a result in its rollout (response_item records). */
export function codexStep(r: any): ToolStep | undefined {
  if (r?.type !== 'response_item') return undefined;
  const p = r.payload ?? {};
  const when = at(r.timestamp);
  const id = stepId(typeof p.call_id === 'string' ? p.call_id : p.id);
  if (!id) return undefined;
  if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
    // Older versions put {output, metadata: {exit_code}} as JSON in it.
    const raw = typeof p.output === 'string' ? parseJson(p.output) : p.output;
    const text = raw && typeof raw === 'object' && !Array.isArray(raw) && 'output' in raw ? String((raw as any).output ?? '') : resultText(raw);
    const code = raw && typeof raw === 'object' ? (raw as any).metadata?.exit_code : undefined;
    const failed = (typeof code === 'number' && code !== 0) || /^\s*Script (?:failed|errored)|\b(?:Process exited with code|Exit code:?)\s*[1-9]/i.test(text.slice(0, 400));
    return result(id, text, failed, r.timestamp);
  }
  if (p.type === 'local_shell_call') {
    const command = Array.isArray(p.action?.command) ? p.action.command.filter((x: unknown) => typeof x === 'string').join(' ')
      : typeof p.action?.command === 'string' ? p.action.command : '';
    return { id, ...describeCall('shell', { command }), ...when };
  }
  if (p.type === 'web_search_call') return { id, ...describeCall('web_search', { query: typeof p.action?.query === 'string' ? p.action.query : '' }), done: true, ...when };
  if (p.type !== 'function_call' && p.type !== 'custom_tool_call') return undefined;
  const name = typeof p.name === 'string' && p.name ? p.name.slice(0, 200) : 'tool';
  const input = p.type === 'function_call' ? parseJson(p.arguments) : p.input;
  if (typeof input === 'string' && /apply_patch|\*\*\* Begin Patch/.test(input)) {
    const change = patchChange(input);
    if (change.files.length) {
      const title = change.files.length === 1 ? change.files[0]! : `${change.files[0]} and ${change.files.length - 1} more`;
      return { id, tool: name, kind: 'edit', title: firstLine(title), input: clean(input, MAX_INPUT), added: change.added, removed: change.removed, ...when };
    }
  }
  if (name === 'exec' && typeof input === 'string') {
    const commands = scriptCommands(input);
    const title = commands.length ? commands[0]! + (commands.length > 1 ? ` (and ${commands.length - 1} more)` : '') : 'Ran a script';
    return { id, tool: name, kind: commands.length ? 'command' : 'other', title: firstLine(title), input: clean(input, MAX_INPUT), ...when };
  }
  return { id, ...describeCall(name, input), ...when };
}

/** Grok: the tools an assistant record calls, or a tool_result record. */
export function grokSteps(r: any): ToolStep[] {
  const when = at(r?.timestamp);
  const resultId = stepId(r?.tool_call_id);
  if (r?.type === 'tool_result' && resultId) {
    const text = resultText(r.content);
    return [result(resultId, text, /^\s*(?:error|failed)\b/i.test(text.slice(0, 200)), r.timestamp)];
  }
  if (r?.type !== 'assistant' || !Array.isArray(r.tool_calls)) return [];
  return r.tool_calls.flatMap((c: any) => {
    const fn = c?.function ?? c;
    const id = stepId(c?.id);
    if (!id || typeof fn?.name !== 'string') return [];
    return [{ id, ...describeCall(fn.name.slice(0, 200), parseJson(fn.arguments)), ...when }];
  });
}
