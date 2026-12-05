// The steps AI CLIs take between their words (commands, files read and changed, searches), read
// from their conversations for the chat: each named in a line, with what it was given and what
// came back, shortened. They are redacted the same way as the words.
import type { ToolKind, ToolStep } from '../protocol/index.ts';
import { redact, shorten } from './text.ts';

const MAX_INPUT = 2_000;
const MAX_OUTPUT = 4_000;
const MAX_TITLE = 200;

const firstLine = (text: string) => {
  const line = text.trim().split('\n')[0]!.replace(/\s+/g, ' ');
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line;
};
const clean = (text: string, max: number) => shorten(redact(text), max);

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
  const command = Array.isArray(a.command) ? a.command.map(String).join(' ') : pick(a, 'command', 'cmd');
  const file = pick(a, 'file_path', 'target_file', 'notebook_path', 'filePath', 'path', 'file', 'target_directory', 'directory');
  const query = pick(a, 'pattern', 'query', 'regex', 'search');
  const url = pick(a, 'url');
  const rest = typeof args === 'string' ? args : Object.keys(a).length ? JSON.stringify(a, null, 2) : '';
  const withRest = rest ? { input: clean(rest, MAX_INPUT) } : {};
  const base = { tool: name };
  const as = (kind: ToolKind, title: string) => ({ ...base, kind, title: firstLine(title), ...withRest });
  // Claude Code loading the descriptions of more tools: not a search of the owner's files.
  if (name === 'ToolSearch') return as('other', 'Loaded tools');
  if (command && (COMMAND.test(name) || !file)) {
    return { ...base, kind: 'command', title: firstLine(redact(pick(a, 'description') ?? command)), input: clean(command, MAX_INPUT) };
  }
  if (file && EDIT.test(name)) {
    const before = pick(a, 'old_string', 'old_str', 'oldText') ?? '';
    const after = pick(a, 'new_string', 'new_str', 'newText', 'content', 'contents', 'code_edit', 'new_source') ?? '';
    const change = Array.isArray(a.edits)
      ? (a.edits as any[]).map(e => lineChange(String(e?.old_string ?? ''), String(e?.new_string ?? '')))
        .reduce((all, c) => ({ diff: all.diff ? `${all.diff}\n${c.diff}` : c.diff, added: all.added + c.added, removed: all.removed + c.removed }), { diff: '', added: 0, removed: 0 })
      : lineChange(before, after);
    return { ...base, kind: 'edit', title: firstLine(file), ...(change.diff ? { input: clean(change.diff, MAX_INPUT) } : {}), added: change.added, removed: change.removed };
  }
  if (/^(task|agent)$/i.test(name) || /subagent|spawn_agent/i.test(name)) return as('agent', redact(pick(a, 'description', 'prompt', 'task') ?? toolName(name)));
  if (file && READ.test(name)) return as('read', file);
  if ((url || query) && WEB.test(name)) return as('web', redact((url ?? query)!));
  if (query && SEARCH.test(name)) return as('search', redact(query + (file ? ` in ${file}` : '')));
  if (file && !name.startsWith('mcp__')) return as(READ.test(name) || !EDIT.test(name) ? 'read' : 'edit', file);
  const hint = pick(a, 'description', 'url', 'query', 'action', 'name');
  return as('other', redact(toolName(name) + (hint ? ` (${hint})` : '')));
}

/** What a tool's result holds, as text: Claude's string or text blocks, Codex's output items. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content === undefined || content === null ? '' : JSON.stringify(content);
  return content.map(c => (typeof c?.text === 'string' ? c.text : c?.type === 'image' || c?.type === 'input_image' ? '[picture]' : '')).filter(Boolean).join('\n');
}

function result(id: string, output: string, failed: boolean, timestamp?: string): ToolStep {
  return { id, done: true, ...(failed ? { failed: true } : {}), ...(output.trim() ? { output: clean(output, MAX_OUTPUT) } : {}), ...(timestamp ? { timestamp } : {}) };
}

/** Claude: the tools an assistant record calls, or the results a user record carries. */
export function claudeSteps(r: any): ToolStep[] {
  const content = r?.message?.content;
  if (!Array.isArray(content)) return [];
  const steps: ToolStep[] = [];
  for (const b of content) {
    if (b?.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
      steps.push({ id: b.id, ...describeCall(b.name, b.input), ...(r.timestamp ? { timestamp: r.timestamp } : {}) });
    } else if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string') {
      const step = result(b.tool_use_id, resultText(b.content), !!b.is_error, r.timestamp);
      // A change to a file, as Claude Code worked it out: its hunks with the lines around them.
      const patch = content.length === 1 ? r.toolUseResult?.structuredPatch : undefined;
      if (Array.isArray(patch) && patch.length && !b.is_error) {
        const lines = patch.flatMap((h: any) => [`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...(Array.isArray(h.lines) ? h.lines.map(String) : [])]);
        step.output = clean(lines.join('\n'), MAX_OUTPUT);
        step.added = lines.filter((l: string) => l.startsWith('+')).length;
        step.removed = lines.filter((l: string) => l.startsWith('-')).length;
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
  for (const m of script.matchAll(/\bcmd["']?\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/g)) {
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
  const at = r.timestamp ? { timestamp: r.timestamp } : {};
  const id = typeof p.call_id === 'string' ? p.call_id : typeof p.id === 'string' ? p.id : undefined;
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
    const command = Array.isArray(p.action?.command) ? p.action.command.join(' ') : String(p.action?.command ?? '');
    return { id, ...describeCall('shell', { command }), ...at };
  }
  if (p.type === 'web_search_call') return { id, ...describeCall('web_search', { query: p.action?.query ?? '' }), done: true, ...at };
  if (p.type !== 'function_call' && p.type !== 'custom_tool_call') return undefined;
  const name = String(p.name ?? 'tool');
  const input = p.type === 'function_call' ? parseJson(p.arguments) : p.input;
  if (typeof input === 'string' && /apply_patch|\*\*\* Begin Patch/.test(input)) {
    const change = patchChange(input);
    if (change.files.length) {
      const title = change.files.length === 1 ? change.files[0]! : `${change.files[0]} and ${change.files.length - 1} more`;
      return { id, tool: name, kind: 'edit', title: firstLine(title), input: clean(input, MAX_INPUT), added: change.added, removed: change.removed, ...at };
    }
  }
  if (name === 'exec' && typeof input === 'string') {
    const commands = scriptCommands(input);
    const title = commands.length ? commands[0]! + (commands.length > 1 ? ` (and ${commands.length - 1} more)` : '') : 'Ran a script';
    return { id, tool: name, kind: commands.length ? 'command' : 'other', title: firstLine(redact(title)), input: clean(input, MAX_INPUT), ...at };
  }
  return { id, ...describeCall(name, input), ...at };
}

/** Grok: the tools an assistant record calls, or a tool_result record. */
export function grokSteps(r: any): ToolStep[] {
  const at = r?.timestamp ? { timestamp: r.timestamp } : {};
  if (r?.type === 'tool_result' && typeof r.tool_call_id === 'string') {
    const text = resultText(r.content);
    return [result(r.tool_call_id, text, /^\s*(?:error|failed)\b/i.test(text.slice(0, 200)), r.timestamp)];
  }
  if (r?.type !== 'assistant' || !Array.isArray(r.tool_calls)) return [];
  return r.tool_calls.flatMap((c: any) => {
    const fn = c?.function ?? c;
    if (typeof c?.id !== 'string' || typeof fn?.name !== 'string') return [];
    return [{ id: c.id, ...describeCall(fn.name, parseJson(fn.arguments)), ...at }];
  });
}
