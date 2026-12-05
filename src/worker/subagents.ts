// The sub-agents an AI session ran (Claude's Agent tool, Grok's subagents), each with its own whole
// conversation, for the Chat tab to show beside the session's own. Read when the page asks, from
// the CLI's files next to the session's conversation:
// - Claude Code: <conversation>/subagents/agent-<id>.jsonl, its records marked as a sidechain, and
//   agent-<id>.meta.json beside it (agentType, description, toolUseId, finished).
// - Grok: <session folder>/subagents/<id>/meta.json (subagent_type, description, status, started_at,
//   completed_at, effective_model_id, child_session_id), and the sub-agent's own conversation as a
//   session of its own beside the parent's (<child_session_id>/chat_history.jsonl).
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { ChatMessage, ProviderName, SubagentInfo, ToolStep } from '../shared/protocol/index.ts';
import { confined } from '../shared/transcripts/index.ts';
import type { Parser } from '../shared/transcripts/index.ts';
import { readAll, wholeFileTail } from './chat.ts';
import type { Provider } from './cli/types.ts';
import { localPath } from './files/roots.ts';

/** The CLIs whose sub-agents can be read. */
export const SUBAGENT_CLIS: ProviderName[] = ['claude', 'grok'];
/** A sub-agent's conversation as sent: its latest messages, as many as Chat shows for a session. */
const MAX_MESSAGES = 500;
/** Claude notes a sub-agent's end in its meta file; one without that note is running while its file is this fresh. */
const FRESH_MS = 120_000;
const idPattern = /^(?!-)[\w-]{1,80}$/;

/** Where a session's conversation is: the place the manager knows, checked to be in its CLI's folder for them. */
export interface SubagentSource {
  provider: Provider;
  home: string;
  transcriptPath: string;
}

async function readMeta(path: string): Promise<any> {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return undefined; }
}
const text = (value: unknown, max = 300) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined);
const time = (value: unknown) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : undefined);
const listOf = (dir: string) => readdir(dir).catch(() => [] as string[]);

async function checked(source: SubagentSource): Promise<string> {
  if (!SUBAGENT_CLIS.includes(source.provider.name)) throw new Error(`${source.provider.name} sessions have no sub-agents to read`);
  return confined(source.provider.transcriptRoot(source.home), localPath(source.transcriptPath, 'Conversation'));
}

/** Claude's folder of sub-agents for a conversation file (…/<id>.jsonl → …/<id>/subagents). */
const claudeFolder = (conversation: string) => join(dirname(conversation), basename(conversation, '.jsonl'), 'subagents');

async function claudeAgents(conversation: string, now: number): Promise<SubagentInfo[]> {
  const folder = claudeFolder(conversation);
  const found = await Promise.all((await listOf(folder)).map(async (name): Promise<SubagentInfo[]> => {
    const m = name.match(/^agent-([\w-]{1,80})\.jsonl$/);
    if (!m) return [];
    let s;
    try { s = await stat(join(folder, name)); } catch { return []; }
    const meta = (await readMeta(join(folder, `agent-${m[1]}.meta.json`))) ?? {};
    const finished = meta.finished === true || (meta.finished === undefined && now - s.mtimeMs > FRESH_MS);
    return [{
      id: m[1]!,
      ...(text(meta.agentType, 80) ? { type: text(meta.agentType, 80) } : {}),
      ...(text(meta.description) ? { description: text(meta.description) } : {}),
      ...(text(meta.pickedEffortModel, 80) ? { model: text(meta.pickedEffortModel, 80) } : {}),
      ...(text(meta.toolUseId, 120) ? { toolUseId: text(meta.toolUseId, 120) } : {}),
      running: !finished,
      startedAt: new Date(s.birthtimeMs || s.ctimeMs).toISOString(),
      ...(finished ? { endedAt: new Date(s.mtimeMs).toISOString() } : {}),
    }];
  }));
  return found.flat();
}

async function grokAgents(conversation: string): Promise<SubagentInfo[]> {
  const folder = join(dirname(conversation), 'subagents');
  const found = await Promise.all((await listOf(folder)).map(async (id): Promise<SubagentInfo[]> => {
    if (!idPattern.test(id)) return [];
    const meta = await readMeta(join(folder, id, 'meta.json'));
    if (!meta) return [];
    const status = text(meta.status, 40);
    const running = status === 'running' || status === 'started' || (!status && !meta.completed_at);
    return [{
      id,
      ...(text(meta.subagent_type, 80) ? { type: text(meta.subagent_type, 80) } : {}),
      ...(text(meta.description) ? { description: text(meta.description) } : {}),
      ...(text(meta.effective_model_id, 80) ? { model: text(meta.effective_model_id, 80) } : {}),
      running,
      ...(time(meta.started_at) ? { startedAt: time(meta.started_at) } : {}),
      ...(!running && time(meta.completed_at) ? { endedAt: time(meta.completed_at) } : {}),
      ...(status && status !== 'completed' && !running ? { status } : {}),
    }];
  }));
  return found.flat();
}

/** The sub-agents a session ran, the first first. */
export async function listSubagents(source: SubagentSource, now = Date.now()): Promise<SubagentInfo[]> {
  const conversation = await checked(source);
  const agents = source.provider.name === 'claude' ? await claudeAgents(conversation, now) : await grokAgents(conversation);
  return agents.sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
}

/** Claude's parser for a sub-agent: its records are not a sidechain here, and its handback is its last word. */
function claudeSubagentParser(parse: Parser): Parser {
  // Claude Code hands a sub-agent's report in through a tool of its own (SubagentHandback, { message }).
  const handbacks = new Set<string>();
  return r => {
    if (!r || typeof r !== 'object') return safely(parse)(r);
    const content = r.message?.content;
    const record = !Array.isArray(content) ? r : {
      ...r,
      message: {
        ...r.message,
        content: content.flatMap((c: any) => {
          if (c?.type === 'tool_use' && c.name === 'SubagentHandback') {
            handbacks.add(c.id);
            return typeof c.input?.message === 'string' ? [{ type: 'text', text: c.input.message }] : [];
          }
          return c?.type === 'tool_result' && handbacks.has(c.tool_use_id) ? [] : [c];
        }),
      },
    };
    // All of a sub-agent's records are marked as a sidechain, which a session's conversation leaves out.
    return safely(parse)({ ...record, isSidechain: false });
  };
}

/** A parser that takes a record it cannot read as nothing, so one bad record does not stop the rest. */
const safely = (parse: Parser): Parser => r => {
  try { return parse(r); } catch { return null; }
};

/**
 * One sub-agent's conversation, its latest messages, with each step whole as the CLI wrote it down
 * (shortened): what it was given and what came back, which the page shows when one is opened.
 */
export async function subagentChat(source: SubagentSource, agentId: string): Promise<{ messages: ChatMessage[]; cut: boolean }> {
  if (!idPattern.test(agentId)) throw new Error('That is not a sub-agent\'s ID');
  const conversation = await checked(source);
  const root = source.provider.transcriptRoot(source.home);
  let file: string;
  let parse: Parser;
  if (source.provider.name === 'claude') {
    file = join(claudeFolder(conversation), `agent-${agentId}.jsonl`);
    parse = claudeSubagentParser(source.provider.parse);
  } else {
    const child = text((await readMeta(join(dirname(conversation), 'subagents', agentId, 'meta.json')))?.child_session_id, 80);
    if (!child || !idPattern.test(child)) throw new Error('That sub-agent has no conversation of its own');
    file = join(dirname(dirname(conversation)), child, 'chat_history.jsonl');
    parse = safely(source.provider.parse);
  }
  try { await stat(file); } catch { throw new Error('That sub-agent\'s conversation is not on this device'); }
  await confined(root, file);
  // A call and its result come as two steps with the same ID, the result later: one step for both.
  const byId = new Map<string, ToolStep>();
  const all = (await readAll(wholeFileTail(file, parse, root))).flatMap(m => {
    const steps: ToolStep[] = [];
    for (const step of m.steps ?? []) {
      const had = byId.get(step.id);
      if (had) { Object.assign(had, Object.fromEntries(Object.entries(step).filter(([, v]) => v !== undefined))); continue; }
      const own = { ...step };
      byId.set(step.id, own);
      steps.push(own);
    }
    if (!m.text && !steps.length) return [];
    return [{ role: m.role, text: m.text, ...(m.timestamp ? { timestamp: m.timestamp } : {}), ...(steps.length ? { steps } : {}) }];
  });
  return { messages: all.slice(-MAX_MESSAGES), cut: all.length > MAX_MESSAGES };
}
