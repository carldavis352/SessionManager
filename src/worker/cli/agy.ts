// Antigravity CLI (agy): like Hermes it names each conversation itself, so a session started here
// learns its ID afterwards; it keeps each conversation as a database of steps, read with a map the
// manager may replace after an agy update (shared/transcripts/agyformat.ts).
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelChoice } from '../../shared/protocol/index.ts';
import { readJson } from '../../shared/files.ts';
import {
  ARGON, AgyTail, DEFAULT_AGY_MAP, agyConversations, agyHome, asAgyMap, latestByFolder, normPath, readAgySteps, readStep,
  readTypedPrompts, sameMap, uuidRegex,
} from '../../shared/transcripts/index.ts';
import type { AgyMap, AgySample } from '../../shared/transcripts/index.ts';
import { agyVersion } from '../models.ts';
import { exists } from './common.ts';
import type { CliDefaults, Provider } from './types.ts';

// ---- The map, as the manager last sent it ------------------------------------------------------

let map: AgyMap = DEFAULT_AGY_MAP;
let reportTrouble: ((sample: AgySample) => void) | undefined;

/** The map in use. */
export const agyMap = (): AgyMap => map;

/** A map from the manager (worked out after an agy update); followed conversations are read again with it. */
export function setAgyMap(value: unknown): boolean {
  const next = asAgyMap(value);
  if (!next || sameMap(next, map)) return false;
  map = next;
  return true;
}

/** Where a conversation the map does not read is reported: the worker sends it to the manager. */
export function onAgyTrouble(report: ((sample: AgySample) => void) | undefined): void {
  reportTrouble = report;
}

/** Whether agy has been used here at all (its folder exists): only then are its files looked at. */
export const agyUsed = (home: string): Promise<boolean> => exists(agyHome(home));

// ---- Finding a session's conversation ----------------------------------------------------------

/** When a conversation began: its file's birth, or where the file system keeps none, its first step's time. */
async function createdAt(path: string): Promise<number> {
  try {
    const s = await stat(path);
    if (s.birthtimeMs > 0) return s.birthtimeMs;
    const first = readAgySteps(path, 0, { max: 1 }).steps[0];
    return (first && readStep(first, map)?.at) ?? s.mtimeMs;
  } catch {
    return 0;
  }
}

/** When a conversation was last written to. SQLite writes to the -wal file beside it first. */
async function lastWritten(path: string): Promise<number> {
  const mtime = (p: string) => stat(p).then(s => s.mtimeMs, () => 0);
  return Math.max(await mtime(path), await mtime(`${path}-wal`));
}

/** Whether a conversation was had in this folder: agy notes the folder it may read in its first step. */
function inFolder(path: string, cwd: string): boolean {
  try {
    const first = readAgySteps(path, 0, { max: 1 }).steps[0];
    if (!first) return false;
    const words = Buffer.from(first.payload).toString('utf8').replaceAll('\\', '/').toLowerCase();
    return words.includes(`(${normPath(cwd)})`) || words.includes(`(${normPath(cwd)}/`);
  } catch {
    return false;
  }
}

export interface AgyFind {
  home: string;
  cwd: string;
  /** Epoch ms the process was launched. */
  since: number;
  /** Conversations other sessions are already on. */
  claimedIds: Set<string>;
  /** created: the conversation began after since (a new session). written: written to since (resumed outside the app). */
  by?: 'created' | 'written';
}

/**
 * The conversation an agy started at `since` in `cwd` is on, once it has one (agy makes it with the
 * first prompt). agy's own note of the latest conversation in each folder settles it, unless another
 * session has that one; then the conversations made since are looked through.
 */
export async function findAgyConversation(options: AgyFind): Promise<string | undefined> {
  const dir = agyConversations(options.home);
  const when = (id: string) => (options.by === 'written' ? lastWritten : createdAt)(join(dir, `${id}.db`));
  const fresh = async (id: string) => !options.claimedIds.has(id) && (await when(id)) >= options.since - 5_000;
  const notes = await readJson(join(agyHome(options.home), 'cache', 'last_conversations.json'));
  const noted = latestByFolder(notes).get(normPath(options.cwd));
  if (noted && await fresh(noted)) return noted;
  let names: string[];
  try { names = (await readdir(dir)).filter(n => n.endsWith('.db') && uuidRegex.test(n.slice(0, -3))); } catch { return undefined; }
  const candidates: { id: string; at: number }[] = [];
  for (const id of names.map(n => n.slice(0, -3))) {
    if (options.claimedIds.has(id)) continue;
    const at = await when(id);
    if (at >= options.since - 5_000) candidates.push({ id, at });
  }
  if (!candidates.length) return undefined;
  const typedHere = new Set((await readTypedPrompts(options.home)).filter(t => normPath(t.folder) === normPath(options.cwd)).map(t => t.conversation));
  return candidates.sort((a, b) => a.at - b.at).find(c => typedHere.has(c.id) || inFolder(join(dir, `${c.id}.db`), options.cwd))?.id;
}

// ---- Launching ---------------------------------------------------------------------------------

// agy takes the model and the effort apart. With no model chosen it is given Gemini 4 Argon where it
// offers it (the app's default); with none on offer, its own default stands.
function agyChoice(choice: ModelChoice = {}, cli?: CliDefaults): string[] {
  const model = choice.model ?? (cli?.defaultModel === ARGON ? ARGON : undefined);
  return [...(model ? ['--model', model] : []), ...(choice.effort ? ['--effort', choice.effort] : [])];
}
const agyDirs = (dirs: string[] = []) => dirs.flatMap(dir => ['--add-dir', dir]);
// agy reads its options the Go way: as one argument, a prompt that starts with '-' is not taken for one.
const agyPrompt = (prompt?: string) => (prompt ? [`--prompt-interactive=${prompt}`] : []);

export const agy: Provider = {
  name: 'agy',
  command: 'agy',
  launch: (prompt, dirs, choice, cli) => ({ args: [...agyChoice(choice, cli), ...agyDirs(dirs), ...agyPrompt(prompt)] }),
  resume: (id, prompt, dirs, choice, cli) => ['--conversation', id, ...agyChoice(choice, cli), ...agyDirs(dirs), ...agyPrompt(prompt)],
  transcriptRoot: home => agyConversations(home),
  async findTranscript({ home, cwd, providerSessionId, since, claimedIds }) {
    if (providerSessionId) {
      if (!uuidRegex.test(providerSessionId)) return undefined;
      const path = join(agyConversations(home), `${providerSessionId}.db`);
      return (await exists(path)) ? { path, providerSessionId } : undefined;
    }
    const id = await findAgyConversation({ home, cwd, since, claimedIds });
    return id ? { path: join(agyConversations(home), `${id}.db`), providerSessionId: id } : undefined;
  },
  parse: () => null,
  tail: (match, home) => new AgyTail(match.path, match.providerSessionId, {
    map: agyMap,
    onTrouble: sample => reportTrouble?.(sample),
    typedPrompts: () => readTypedPrompts(home),
    cliVersion: agyVersion,
  }),
};
