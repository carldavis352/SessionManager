// What a session is started with: the checked model and effort, its documents folder, the session
// tools, and the environment. Everything that becomes an argument is checked here, where it is used.
import type { CliInfo, ModelChoice, ProviderName, SessionInfo } from '../../shared/protocol/index.ts';
import { effortPattern, isTerminal, modelPattern } from '../../shared/protocol/index.ts';
import { childEnv } from '../../shared/executables.ts';
import { uuidRegex } from '../../shared/transcripts/index.ts';
import { tmuxName } from '../cli/terminals.ts';
import type { LaunchPlan, Provider, SessionTools } from '../cli/types.ts';
import { docsFolder, docsNote } from '../files/docs.ts';
import { isShim } from './shim.ts';

export const MAX_PROMPT = 100_000;
/** Folders a session works in besides its own: a project's other repositories. */
export const MAX_DIRS = 20;
export const NO_TERMINALS = 'Terminals are not switched on for this device';

/** The model and effort asked for, each a single word the CLI is given as it is. */
export function modelChoice(asked: { model?: unknown; effort?: unknown }): ModelChoice {
  const word = (value: unknown, pattern: RegExp, what: string) => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'string' || !pattern.test(value) || value.startsWith('-')) throw new Error(`That is not ${what}.`);
    return value;
  };
  const model = word(asked.model, modelPattern, 'a model name');
  const effort = word(asked.effort, effortPattern, 'an effort level');
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

/** Hermes's own conversation IDs ("20261010_175829_e17220"). */
const hermesId = /^\d{8}_\d{6}_[0-9a-f]{4,16}$/;

/** Whether `id` can be this CLI's conversation (or for tmux, a session name): it becomes an argument. */
export function validConversationId(provider: ProviderName, id: string): boolean {
  if (provider === 'tmux') return tmuxName.test(id);
  if (provider === 'hermes') return hermesId.test(id) || /^[A-Za-z0-9][\w-]{0,79}$/.test(id);
  if (provider === 'powershell') return true; // never used: a PowerShell is always a new one
  return uuidRegex.test(id) || /^[A-Za-z0-9][\w-]{0,79}$/.test(id);
}

export function checkConversationId(provider: ProviderName, id: string): void {
  if (validConversationId(provider, id)) return;
  throw new Error(provider === 'tmux'
    ? 'A tmux session name may only use letters, digits, - and _ (up to 40)'
    : 'That is not a conversation this CLI could continue.');
}

/** A session's documents folder (made now), and how it is told of it: as standing instructions or after its first prompt. */
export async function docsFor(root: string | undefined, id: string, provider: Provider, cli: CliInfo): Promise<{ folder: string; note: string; args: string[] } | undefined> {
  if (!root || isTerminal(provider.name)) return undefined;
  try {
    const folder = await docsFolder(root, id);
    const note = docsNote(folder);
    // Not through a shim that ends up in cmd.exe: the note is read as words.
    return { folder, note, args: provider.instructions && !isShim(cli.path) ? provider.instructions(note) : [] };
  } catch {
    return undefined; // a folder that cannot be made: the session starts without one
  }
}

/** The arguments with what lets the CLI edit in its folders, and its documents' instructions first. */
export async function finishArgs(provider: Provider, home: string, args: string[], folders: string[], docsArgs: string[] = []): Promise<string[]> {
  const edits = provider.canEdit ? await provider.canEdit(home, args, folders) : args;
  return [...docsArgs, ...edits];
}

/** The arguments with the session tools, for a CLI that takes them for one run and a session given them. */
export function withTools(provider: Provider, args: string[], tools: SessionTools | undefined, sessionId: string): string[] {
  return tools && provider.withTools && !isTerminal(provider.name) ? provider.withTools(args, tools, sessionId) : args;
}

/**
 * The environment a session's CLI starts with: no worker settings or secrets (SM_* are stripped),
 * no parent-session markers; then its own: which session it is and where its documents go.
 */
export function sessionEnv(provider: Provider, choice: ModelChoice, sessionId: string, docs?: string): Record<string, string> {
  return {
    ...childEnv(),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    ...(provider.env?.(choice) ?? {}),
    ...(docs ? { SM_DOCS: docs } : {}),
    SM_SESSION_ID: sessionId,
  };
}

/**
 * How a session goes on: a tmux terminal is reattached by name (a PowerShell died with its window,
 * so a fresh one starts); an AI CLI continues its conversation, or starts fresh when it never wrote
 * one (fresh: its providerSessionId replaces the old one).
 */
export function resumePlan(provider: Provider, info: SessionInfo, dirs: string[], choice: ModelChoice, cli: CliInfo): LaunchPlan & { fresh?: boolean } {
  if (isTerminal(info.provider)) return { args: provider.resume(info.providerSessionId ?? '') };
  if (info.transcriptPath && info.providerSessionId) return { args: provider.resume(info.providerSessionId, undefined, dirs, choice, cli) };
  const plan = provider.launch(undefined, dirs, choice, cli);
  return { ...plan, fresh: true };
}
