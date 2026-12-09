// What a session is started with: the checked model and effort, its documents folder, the session
// tools, and the environment. Everything that becomes an argument is checked here, where it is used.
import type { CliInfo, ModelChoice, ProviderName, SessionInfo, StartRequest } from '../../shared/protocol/index.ts';
import { effortPattern, isTerminal, isTmuxName, modelPattern } from '../../shared/protocol/index.ts';
import { childEnv } from '../../shared/executables.ts';
import { normPath, uuidRegex } from '../../shared/transcripts/index.ts';
import type { LaunchPlan, Provider, SessionTools } from '../cli/types.ts';
import { ClaudeDocsTrust } from '../cli/claudetrust.ts';
import { carryDocs, docsFolder, docsNote } from '../files/docs.ts';
import { approvedFolder } from '../files/roots.ts';
import { remoteArgs, remoteControlOf } from './remote.ts';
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

/**
 * The model and effort a session goes on with: what its conversation last ran with (changed with
 * /model or /effort in its terminal, or by the owner), else what it was started with. A model its
 * conversation names that is not one word the CLI takes is left for what it was started with.
 */
export function runningChoice(info: Pick<SessionInfo, 'model' | 'effort' | 'ran'>): ModelChoice {
  const pick = (ran: string | undefined, started: string | undefined, check: (v: string) => ModelChoice) => {
    if (ran) { try { return check(ran); } catch { /* not one the CLI takes: as started */ } }
    return started ? check(started) : {};
  };
  return {
    ...pick(info.ran?.model, info.model, model => modelChoice({ model })),
    ...pick(info.ran?.effort, info.effort, effort => modelChoice({ effort })),
  };
}

/** The owner's new model and effort for a session: from now on, in place of what it ran with. */
export function chooseModel(info: SessionInfo, asked: { model?: unknown; effort?: unknown }): void {
  const choice = modelChoice(asked);
  if (choice.model) info.model = choice.model; else delete info.model;
  if (choice.effort) info.effort = choice.effort; else delete info.effort;
  delete info.ran;
}

/** Hermes's own conversation IDs ("20261010_175829_e17220"). */
const hermesId = /^\d{8}_\d{6}_[0-9a-f]{4,16}$/;

/** Whether `id` can be this CLI's conversation (or for tmux, a session name): it becomes an argument. */
export function validConversationId(provider: ProviderName, id: string): boolean {
  if (provider === 'tmux') return isTmuxName(id);
  if (provider === 'hermes') return hermesId.test(id) || /^[A-Za-z0-9][\w-]{0,79}$/.test(id);
  if (provider === 'powershell') return true; // never used: a PowerShell is always a new one
  return uuidRegex.test(id) || /^[A-Za-z0-9][\w-]{0,79}$/.test(id);
}

export function checkConversationId(provider: ProviderName, id: string): void {
  if (validConversationId(provider, id)) return;
  throw new Error(provider === 'tmux'
    ? 'A tmux session name may not hold . or : or control characters, or start with -'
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

export interface RestartContext { provider: Provider; cli: CliInfo; home: string; roots: string[]; docsRoot?: string }

/** Each home's and Docs root's trust for Claude Code, kept for the worker's run (claudetrust.ts). */
const docsTrust = new Map<string, ClaudeDocsTrust>();

/** Before Claude Code is given a Docs folder: the folder holding them is trusted, so it does not ask about each one. */
async function trustDocsFor(c: RestartContext): Promise<void> {
  if (c.provider.name !== 'claude' || !c.docsRoot) return;
  const key = JSON.stringify([c.home, c.docsRoot]);
  let trust = docsTrust.get(key);
  if (!trust) docsTrust.set(key, trust = new ClaudeDocsTrust(c.home, c.docsRoot));
  await trust.ensure();
}

/**
 * The arguments to start a session again, with its folders checked again (the other ones kept where
 * still there and approved). Updates info: its folder's real path, and a fresh conversation ID
 * where it never wrote one.
 */
export async function restartArgs(info: SessionInfo, c: RestartContext): Promise<string[]> {
  const terminal = isTerminal(info.provider);
  if (!terminal) info.cwd = await approvedFolder(c.roots, info.cwd);
  if (info.providerSessionId) checkConversationId(info.provider, info.providerSessionId);
  const dirs = (await Promise.all((info.dirs ?? []).map(dir => approvedFolder(c.roots, dir).catch(() => undefined)))).filter(d => d !== undefined);
  const choice = terminal ? {} : runningChoice(info);
  const remote = terminal ? [] : await remoteArgs(c.provider, c.cli, info.remoteControl);
  const docs = await docsFor(c.docsRoot, info.id, c.provider, c.cli);
  if (docs) {
    dirs.push(docs.folder);
    await trustDocsFor(c);
  }
  const plan = resumePlan(c.provider, info, dirs, choice, c.cli);
  if (plan.fresh) info.providerSessionId = plan.providerSessionId;
  return [...remote, ...await finishArgs(c.provider, c.home, plan.args, [info.cwd, ...dirs], docs?.args)];
}

/**
 * What a new session starts with: its other folders (approved, each once, not the one it starts
 * in), model and effort, documents folder, and arguments. The first prompt (already text only) is
 * an argument where it can be one; through a shim, or in a terminal, it is typed instead.
 */
export async function startArgs(request: StartRequest, cwd: string, asked: string | undefined, id: string, c: RestartContext) {
  const { provider, cli } = c;
  const terminal = isTerminal(request.provider);
  if (terminal && request.dirs?.length) throw new Error('A terminal is not started in folders.');
  if ((request.dirs?.length ?? 0) > MAX_DIRS) throw new Error(`At most ${MAX_DIRS} other folders`);
  const approved = await Promise.all((request.dirs ?? []).map(dir => approvedFolder(c.roots, dir)));
  const dirs = [...new Set(approved)].filter(dir => normPath(dir) !== normPath(cwd));
  const choice = modelChoice(request);
  if (terminal && (choice.model || choice.effort)) throw new Error('A terminal has no model or effort.');
  const remoteControl = remoteControlOf(request.remoteControl);
  if (terminal && remoteControl) throw new Error('A terminal has no Remote Control.');
  const remote = await remoteArgs(provider, cli, remoteControl);
  const docs = await docsFor(c.docsRoot, id, provider, cli);
  if (docs) await trustDocsFor(c);
  // A moved session's documents, in the new one's folder before it starts.
  if (docs && request.docs?.length) await carryDocs(docs.folder, request.docs);
  const firstPrompt = asked && docs && !docs.args.length ? `${asked}\n\n${docs.note}` : asked;
  const promptViaArgs = !terminal && !isShim(cli.path);
  const prompt = promptViaArgs ? firstPrompt : undefined;
  const withDocs = docs ? [...dirs, docs.folder] : dirs;
  // Only tmux can open something by name; a PowerShell is always a new one.
  const plan: LaunchPlan = request.resume && request.provider !== 'powershell'
    ? { args: provider.resume(request.resume, prompt, withDocs, choice, cli), providerSessionId: request.resume }
    : provider.launch(prompt, withDocs, choice, cli);
  const args = [...remote, ...await finishArgs(provider, c.home, plan.args, [cwd, ...withDocs], docs?.args)];
  return { dirs, choice, remoteControl, plan, args, firstPrompt, promptViaArgs };
}
