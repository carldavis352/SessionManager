// The owner's work as the manager last sent it (companies, projects, tasks without their notes,
// skills), and the repositories on the devices for pickers that need them. The manager sends the
// work whole whenever it changes; the parts that show it are told once a frame at most.
import type { BoardTask, BoardWork, RepoBoard, Task, Work } from '../../../src/shared/protocol/index.ts';
import { api, ApiError } from '../lib/api.ts';

const empty: BoardWork = { companies: [], projects: [], tasks: [], skills: [], overseerSkills: [] };

export const work = {
  now: empty,
  /** The manager has sent it at least once. */
  loaded: false,
};

type Listener = () => void;
const listeners: Listener[] = [];
let frame = 0;

/** Called (once a frame at most) after the work changed. */
export function onWork(listener: Listener): void {
  listeners.push(listener);
}

/** The work as a page holds it: tasks without their notes (the manager sends it so to pages). */
function board(next: Work | BoardWork): BoardWork {
  const tasks = (next.tasks as (Task | BoardTask)[]).map(t => {
    if (!('notes' in t)) return t;
    const { notes, ...rest } = t;
    return { ...rest, noteCount: notes.length, notesKey: String(notes.length) };
  });
  return { ...next, tasks };
}

export function setWork(next: Work | BoardWork): void {
  work.now = board(next);
  work.loaded = true;
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    for (const listener of listeners) {
      try { listener(); } catch (e) { console.error(e); }
    }
  });
}

// ---- The repositories on the devices (the Repos part's list, where this manager has it) ----

let repos: RepoBoard | null = null;
let asking: Promise<RepoBoard | null> | null = null;
/** This manager has no Repos part (or none of its devices said): pickers offer what is filed. */
let unavailable = false;

/** The repositories on the connected devices, asked for once (again with `fresh`); null where there are none to ask for. */
export function repoBoard(fresh = false): Promise<RepoBoard | null> {
  if (unavailable && !fresh) return Promise.resolve(null);
  if (repos && !fresh) return Promise.resolve(repos);
  asking ??= api<RepoBoard>('GET', '/api/repos').then(b => { repos = b; unavailable = false; return b; }, (e: unknown) => {
    if (e instanceof ApiError && (e.status === 503 || e.status === 404)) unavailable = true;
    return repos;
  }).finally(() => { asking = null; });
  return asking;
}

/** A device's repositories changed: the list is asked for again when next wanted. */
export function reposChanged(): void {
  repos = null;
  unavailable = false;
}

/** The list asked for last, if any. */
export const knownRepos = (): RepoBoard | null => repos;
