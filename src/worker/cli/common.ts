// Small pieces the CLIs' launch rules share, and asynchronous folder listings for finding transcripts.
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelChoice } from '../../shared/protocol/index.ts';

/** A prompt as its own argument; one that starts with '-' would be read as a flag, so it gets a space first. */
export const promptArg = (prompt?: string): string[] => (prompt ? [prompt.startsWith('-') ? ` ${prompt}` : prompt] : []);

/** The model and effort as a CLI is given them: its model option, and its effort option (or setting). */
export const choiceArgs = (modelFlag: string, effort: (level: string) => string[]) => (choice: ModelChoice = {}): string[] => [
  ...(choice.model ? [modelFlag, choice.model] : []),
  ...(choice.effort ? effort(choice.effort) : []),
];

/** The folders directly inside `dir`; none when it cannot be read. */
export async function subdirs(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => join(dir, e.name));
  } catch {
    return [];
  }
}

/** The files directly inside `dir`; none when it cannot be read. */
export async function filesIn(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter(e => e.isFile()).map(e => join(dir, e.name));
  } catch {
    return [];
  }
}

export const isFile = (path: string): Promise<boolean> => stat(path).then(s => s.isFile(), () => false);
export const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/** The first of `dirs` that holds `name`, looked at in parallel. */
export async function findInDirs(dirs: string[], name: string): Promise<string | undefined> {
  const hits = await Promise.all(dirs.map(async dir => ((await isFile(join(dir, name))) ? join(dir, name) : undefined)));
  return hits.find(Boolean);
}

/** A conversation ID as CLIs write them: safe to put in a file name. */
export const conversationIdPattern = /^[\w.-]{1,120}$/;
export const safeConversationId = (id: string | undefined): id is string => !!id && conversationIdPattern.test(id) && !id.includes('..');
