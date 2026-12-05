// The owner's whole list of claude.ai artifacts, as Claude Code has it: its Artifact tool lists the
// ones published by, or shared with, the claude.ai account it is signed in to. That tool is only
// there in Claude Code's own window, not when it is run headless the way summaries are, so the
// manager starts it briefly in a terminal of its own: on a folder Claude already trusts, with none
// of that folder's set-up (--safe-mode), asked only for the list. The list is read from its
// conversation file, which is removed again afterwards, so nothing of it stays in the history.
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Launch } from '../../shared/executables.ts';
import { CLAUDE_LOCKDOWN, cliEnv } from './assistant.ts';
import { LINK } from '../text/artifacts.ts';

export interface AccountArtifact {
  url: string;
  title: string;
  /** Published by the owner, or shared with them by someone else. */
  owner: 'mine' | 'shared';
  /** When it was last changed, as claude.ai says (a date). */
  updated?: string;
}

// "- (mine) Release notes — https://claude.ai/artifact/AbC123xyz — updated 2026-10-14"; a title can have dashes of its own.
const LINE = /^\s*[-*]\s*\((mine|shared)\)\s+(.+?)\s+[—–-]\s+(https:\/\/claude\.ai\/\S+?)(?:\s+[—–-]\s+updated\s+(\S+?))?\s*$/gm;

const ARTIFACT_URL = new RegExp(`^${LINK.source}$`);

/** At most this many artifacts are taken from the list, each with a title cut to this length. */
const MAX_LISTED = 500;
const MAX_TITLE = 200;

/** The artifacts in the Artifact tool's list, in its order (most recent first). The list is data: only what has this form is kept. */
export function parseArtifactList(text: string): AccountArtifact[] {
  const list: AccountArtifact[] = [];
  for (const m of text.slice(0, 200_000).matchAll(LINE)) {
    // eslint-disable-next-line no-control-regex
    const title = m[2]!.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, MAX_TITLE);
    // Only a link of the exact form a session's artifact has (no query, no other host): what is listed is shown and opened.
    if (!title || !ARTIFACT_URL.test(m[3]!)) continue;
    list.push({ url: m[3]!, title, owner: m[1] as 'mine' | 'shared', ...(m[4] && /^[\d-]{4,12}$/.test(m[4]) ? { updated: m[4] } : {}) });
    if (list.length >= MAX_LISTED) break;
  }
  return list;
}

export interface PtyLike {
  onData(listener: (data: string) => void): unknown;
  kill(): void;
}
export type SpawnPty = (file: string, args: string[], options: { cwd: string; cols: number; rows: number; env: Record<string, string> }) => PtyLike;

export interface ListOptions {
  /** The Claude Code CLI. */
  claude: Launch;
  /** A folder Claude Code trusts: its window asks first in one it does not, and that question is the owner's. */
  cwd: string;
  /** The account's home folder, where Claude keeps its conversations. */
  home: string;
  spawn: SpawnPty;
  timeoutMs?: number;
  pollMs?: number;
  /** How long Claude is given to finish writing after it is ended, before its conversation is removed. */
  settleMs?: number;
  /** Told the conversation's id before it starts, to know it when it is seen running. */
  onStart?: (sessionId: string) => void;
}

const PROMPT = 'Call the Artifact tool once, with action list, scope all and limit 50. Then reply with the single word: done.';

/** Starts programs in a terminal of their own, as Claude Code's window needs one. */
export async function ptySpawner(): Promise<SpawnPty> {
  const pty = await import('node-pty');
  return (file, args, options) => pty.spawn(file, args, { name: 'xterm-256color', ...options });
}

/**
 * What Claude Code is started with for the list: the Artifact tool and no other (--allowedTools
 * would only approve it: Bash, Write and the rest would stay available), anything else refused
 * rather than asked, none of the account's set-up, MCP servers or slash commands, and the one
 * fixed prompt last. The titles it reads are other people's words, so it has nothing to act with.
 */
export function artifactArgs(sessionId: string): string[] {
  return [...CLAUDE_LOCKDOWN, '--tools', 'Artifact', '--allowedTools', 'Artifact', '--model', 'haiku', '--effort', 'low', '--session-id', sessionId, PROMPT];
}

/** Lists the owner's claude.ai artifacts through Claude Code. Rejects with what stood in the way. */
export async function listAccountArtifacts(o: ListOptions): Promise<AccountArtifact[]> {
  const sessionId = randomUUID();
  const projects = join(o.home, '.claude', 'projects');
  o.onStart?.(sessionId);
  let screen = '';
  // --allowedTools takes several names: the prompt comes after a flag of one value, or it would be taken as one.
  const pty = o.spawn(o.claude.command, [...o.claude.args, ...artifactArgs(sessionId)],
    { cwd: o.cwd, cols: 160, rows: 48, env: cliEnv() });
  pty.onData(data => { screen = (screen + data).slice(-20_000); });
  try {
    const deadline = Date.now() + (o.timeoutMs ?? 120_000);
    let answeredAt = 0;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, o.pollMs ?? 1000));
      const read = readConversation(projects, sessionId);
      if (read.result !== undefined) {
        const list = parseArtifactList(read.result);
        if (!list.length && !/^\s*(?:<[^>]*>\s*)*0 artifacts|no artifacts/i.test(read.result)) {
          throw new Error(`Claude Code's list was not in the form expected: ${read.result.trim().slice(0, 200)}`);
        }
        return list;
      }
      const words = screen.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, ' ').replace(/\s+/g, ' ');
      if (/trust (?:this|the files in this) folder|do you trust|quick safety check/i.test(words)) {
        throw new Error(`Claude Code asks whether to trust ${o.cwd}. That is yours to answer: open Claude there once and trust it, or set artifactsFolder in manager.json to a folder it trusts.`);
      }
      if (/please run \/login|not logged in|invalid api key|\/login to sign in/i.test(words)) {
        throw new Error('Claude Code on the manager machine is not signed in to claude.ai: run "claude /login" there.');
      }
      // It answered without the tool: this Claude Code has none (another account, or artifacts off for it).
      if (read.answered && !read.asked) {
        answeredAt ||= Date.now();
        if (Date.now() - answeredAt > 20_000) throw new Error('Claude Code on the manager machine has no Artifact tool, so it cannot list claude.ai artifacts.');
      }
    }
    throw new Error('Claude Code did not list the artifacts in time.');
  } finally {
    try { pty.kill(); } catch { /* already gone */ }
    // It writes the last of its conversation as it ends.
    await new Promise(resolve => setTimeout(resolve, o.settleMs ?? 1500));
    forget(o.home, projects, sessionId);
  }
}

/** What the conversation holds so far: the list the tool returned, whether it was called, whether Claude replied. */
function readConversation(projects: string, sessionId: string): { result?: string; asked: boolean; answered: boolean } {
  const path = findConversation(projects, sessionId);
  if (!path) return { asked: false, answered: false };
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch { return { asked: false, answered: false }; }
  const calls = new Set<string>();
  let answered = false;
  for (const line of text.split('\n')) {
    let record: any;
    try { record = JSON.parse(line); } catch { continue; }
    const content = record?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (record.type === 'assistant' && part?.type === 'tool_use' && part.name === 'Artifact') calls.add(part.id);
      if (record.type === 'assistant' && part?.type === 'text' && String(part.text ?? '').trim()) answered = true;
      if (record.type === 'user' && part?.type === 'tool_result' && calls.has(part.tool_use_id)) {
        const result = typeof part.content === 'string' ? part.content
          : Array.isArray(part.content) ? part.content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('\n') : '';
        if (part.is_error) throw new Error(`Claude Code's Artifact tool said: ${result.trim().slice(0, 200)}`);
        return { result, asked: true, answered };
      }
    }
  }
  return { asked: calls.size > 0, answered };
}

function findConversation(projects: string, sessionId: string): string | undefined {
  let dirs: string[] = [];
  try { dirs = readdirSync(projects); } catch { return undefined; }
  for (const dir of dirs) {
    try {
      if (readdirSync(join(projects, dir)).includes(`${sessionId}.jsonl`)) return join(projects, dir, `${sessionId}.jsonl`);
    } catch { /* not a folder */ }
  }
  return undefined;
}

/** Removes what the run left in Claude's history: the conversation, and what Claude keeps beside it by its id. */
function forget(home: string, projects: string, sessionId: string): void {
  const conversation = findConversation(projects, sessionId);
  const paths = [
    ...(conversation ? [conversation, conversation.replace(/\.jsonl$/, '')] : []),
    join(home, '.claude', 'session-env', sessionId), join(home, '.claude', 'file-history', sessionId),
  ];
  for (const path of paths) {
    try { rmSync(path, { recursive: true, force: true }); } catch { /* not there */ }
  }
}
