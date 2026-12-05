// Hermes Agent: it names each conversation itself and keeps them all in one database. A session
// started here learns its conversation from Hermes's note for its terminal (Linux), the banner it
// opens with (any platform), a fresh note for the same folder, or, where there is nothing better,
// the first command-line conversation started since.
import { readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  HermesTail, bannerSession, hermesDb, hermesHome, hermesNoteFile, hermesNotesDir, normPath, readHermesNote, withReadOnlyDb,
} from '../../shared/transcripts/index.ts';
import type { HermesNote } from '../../shared/transcripts/index.ts';
import { choiceArgs, exists } from './common.ts';
import type { Provider } from './types.ts';

const hermesChoice = choiceArgs('-m', level => ['--reasoning', level]);
// As one argument, so a prompt that starts with '-' is not read as a flag.
const hermesPrompt = (prompt?: string) => (prompt ? [`--query=${prompt}`] : []);

/** The terminal a process runs in, where it can be read (Linux). */
export async function terminalOfProcess(pid: number): Promise<string | undefined> {
  try {
    const target = await readlink(`/proc/${pid}/fd/0`);
    return target.startsWith('/dev/') ? target : undefined;
  } catch {
    return undefined; // not Linux, or the process is gone
  }
}

/** The note Hermes keeps for the terminal a process runs in, where that terminal is known. */
export async function noteFileOf(home: string, pid: number | undefined, terminalOf = terminalOfProcess): Promise<string | undefined> {
  const terminal = pid === undefined ? undefined : await terminalOf(pid);
  return terminal ? hermesNoteFile(home, terminal) : undefined;
}

export interface HermesFind {
  home: string;
  cwd: string;
  /** Epoch ms the process was launched. */
  since: number;
  pid?: number;
  /** Conversations other sessions are already on. */
  claimedIds: Set<string>;
  terminalOf?: (pid: number) => Promise<string | undefined>;
  platform?: string;
  /** What the session's terminal has shown so far. */
  output?: string;
}

/** The conversation a Hermes started at `since` is on, once it has one; and the note to follow it by. */
export async function findHermesSession(options: HermesFind): Promise<{ sessionId: string; crumb?: string } | undefined> {
  const fresh = (c: HermesNote | undefined): c is HermesNote => !!c && c.at >= options.since - 5_000 && !options.claimedIds.has(c.sessionId);
  const own = await noteFileOf(options.home, options.pid, options.terminalOf);
  // The terminal's note can be left over from an earlier program on the same terminal: only a new one counts.
  const noted = own ? await readHermesNote(own) : undefined;
  if (fresh(noted)) return { sessionId: noted.sessionId, crumb: own };
  const shown = options.output ? bannerSession(options.output) : undefined;
  if (shown && !options.claimedIds.has(shown)) return { sessionId: shown, crumb: own };
  // Its own terminal is known but says nothing yet: any other terminal's note is someone else's.
  if (own) return undefined;
  const dir = hermesNotesDir(options.home);
  let names: string[] = [];
  try { names = (await readdir(dir)).filter(n => !n.startsWith('.')); } catch { /* none written yet */ }
  const notes = await Promise.all(names.map(async name => ({ file: join(dir, name), note: await readHermesNote(join(dir, name)) })));
  const here = notes.filter(c => fresh(c.note) && c.note.cwd !== undefined && normPath(c.note.cwd) === normPath(options.cwd))
    .sort((a, b) => a.note!.at - b.note!.at)[0];
  if (here) return { sessionId: here.note!.sessionId, crumb: here.file };
  // Going by time alone could pick up a Hermes the owner started at the same moment, so it is only
  // done where there is nothing better: on Windows, or when no terminal has a note at all.
  const db = hermesDb(options.home);
  if ((names.length && (options.platform ?? process.platform) !== 'win32') || !(await exists(db))) return undefined;
  try {
    return withReadOnlyDb(db, d => {
      const rows = d.prepare("SELECT * FROM sessions WHERE source = 'cli' AND started_at >= ? ORDER BY started_at LIMIT 50")
        .all((options.since - 5_000) / 1000) as any[];
      const row = rows.find(r => !options.claimedIds.has(r.id) && (typeof r.cwd !== 'string' || !r.cwd || normPath(r.cwd) === normPath(options.cwd)));
      return row ? { sessionId: String(row.id) } : undefined;
    });
  } catch {
    return undefined;
  }
}

export const hermes: Provider = {
  name: 'hermes',
  command: 'hermes',
  launch: (prompt, _dirs, choice) => ({ args: ['chat', ...hermesChoice(choice), ...hermesPrompt(prompt)] }),
  // It would otherwise change to the folder the conversation was last in; the session's folder is the approved one.
  resume: (id, prompt, _dirs, choice) => ['chat', ...hermesChoice(choice), '--resume', id, '--no-restore-cwd', ...hermesPrompt(prompt)],
  transcriptRoot: home => hermesHome(home),
  async findTranscript({ home, cwd, providerSessionId, since, claimedIds, pid, output }) {
    const path = hermesDb(home);
    if (!(await exists(path))) return undefined;
    const found = await findHermesSession({ home, cwd, since, pid, claimedIds, output });
    // A resumed conversation is known already; the note only adds where to watch for it moving on.
    if (providerSessionId) return { path, providerSessionId, crumb: found?.crumb };
    return found ? { path, providerSessionId: found.sessionId, crumb: found.crumb } : undefined;
  },
  parse: () => null,
  tail: match => new HermesTail(match.path, match.providerSessionId, match.crumb),
};
