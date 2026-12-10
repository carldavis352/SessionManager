// Work is organised as companies, each with projects, each with tasks; skills are instructions the
// owner keeps for a kind of work. Which repositories belong where is the owner's list (or one an AI
// suggested and the owner accepted), never worked out from folders.
import type { SkillFiles } from './skillfiles.ts';
import type { RepoChangeKind } from './repos.ts';
import type { ProviderName } from './sessions.ts';

export interface Company {
  id: string;
  name: string;
  /** The repositories added to it (RepoGroup keys), in the order they were added. */
  repos: string[];
  /** The email commits in its repositories are made with; set in each copy's own git config. */
  commitEmail?: string;
}

/** Something a company is working on: a set of its repositories, worked on together, and the tasks for them. */
export interface Project {
  id: string;
  companyId: string;
  name: string;
  description: string;
  /** Repositories of its company (RepoGroup keys); the first is where a session for it starts. */
  repos: string[];
}

/** Where an AI suggests putting a repository that is in no company yet. Nothing is filed until the owner accepts. */
export interface RepoSuggestion {
  /** The repository's key. */
  repo: string;
  /** Its name as listed, for showing. */
  name: string;
  /** An existing company's id, or none when it suggests a new company called `company`. */
  companyId?: string;
  company: string;
  /** One of that company's projects, when one fits. */
  projectId?: string;
  project?: string;
  /** Why, in a few words. */
  why?: string;
}

export type TaskStatus = 'todo' | 'doing' | 'review' | 'done';
export const taskStatuses: readonly TaskStatus[] = ['todo', 'doing', 'review', 'done'];

export interface TaskNote {
  id: number;
  at: string;
  by: string;
  text: string;
  /** A heading the owner gave it. */
  title?: string;
  /** Given to every session for the task in its prompt, as context for the work. */
  context?: boolean;
  /** When it was last changed, and by whom when not by whoever wrote it. */
  editedAt?: string;
  editedBy?: string;
  /** For a session's report: the files with changes where it works, as they were when it reported. */
  files?: TaskFile[];
}

/** A file a task's session changed, at its place in the Repos view. */
export interface TaskFile {
  deviceId: string;
  /** The repository's folder on that device. */
  repo: string;
  /** Below the repository, with forward slashes. */
  path: string;
  kind: RepoChangeKind;
  /** In this commit; uncommitted when absent. */
  commit?: string;
  /** The report names it. */
  named?: boolean;
}

export interface Task {
  id: number;
  companyId: string;
  projectId?: string;
  title: string;
  description: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  /** The sessions working on it, oldest first. */
  sessionIds: string[];
  /** What was found out or done along the way, oldest first. */
  notes: TaskNote[];
  /** The repositories it needs (RepoGroup keys); empty: its project's. */
  repos: string[];
  /** The overseer session the owner gave it to run, kept told when the task's session reports or stops. */
  overseer?: string;
  /** Skills (ids) every session for it is given. */
  skills: string[];
  /** Keep its session working until it reports: when it goes quiet without one, it is told to carry on. */
  keepGoing: boolean;
  /** Set by the manager while a session for it needs the owner in its terminal (an approval, say). */
  attention?: string;
  /** When the owner archived it (a done task kept off the board). Moving it out of done unarchives it. */
  archivedAt?: string;
}

/**
 * Instructions the owner keeps for a kind of work ("how we deploy", "our code style"), given to a
 * session in its prompt, at its start or later. Works with every CLI, as it is only words.
 */
export interface Skill {
  id: string;
  name: string;
  /** When it applies, in a sentence. */
  description: string;
  /** The instructions themselves (Markdown), for any CLI; empty when only for the CLIs it has versions for. */
  body: string;
  /** Instructions written for one CLI, which its sessions get in place of `body`. */
  versions?: Partial<Record<SkillCli, string>>;
  /** An AI app or a session's tools that wrote it; absent: the owner's own (or saved by the owner since). */
  createdBy?: string;
  /** The files it brings (imported as a zip), put in each session's folder when it is given; only the owner adds them. */
  files?: SkillFiles;
  createdAt: string;
  updatedAt: string;
}

/** The CLIs a skill can have a version of its own for: the AI ones. */
export type SkillCli = 'claude' | 'codex' | 'grok' | 'agy' | 'hermes';
export const skillClis: readonly SkillCli[] = ['claude', 'codex', 'grok', 'agy', 'hermes'];

/** A skill's instructions as a session of this CLI gets them: its own version, else the one for any CLI. */
export function skillText(skill: Pick<Skill, 'body' | 'versions'>, provider: ProviderName): string | undefined {
  return skill.versions?.[provider as SkillCli]?.trim() || skill.body.trim() || undefined;
}

/** A skill as lists show it, without its instructions. `clis`: those it has a version for; `anyCli`: it has one for the rest. */
export type SkillInfo = Pick<Skill, 'id' | 'name' | 'description' | 'updatedAt' | 'createdBy'> & { size: number; clis?: SkillCli[]; anyCli: boolean; /** How many files it brings. */ files?: number };

export interface Work {
  companies: Company[];
  projects: Project[];
  tasks: Task[];
  skills: SkillInfo[];
  /** The skills (ids) the overseer is given whenever it starts, and when they are added. */
  overseerSkills: string[];
}

/** A task without its notes (reports make them large), with what the board shows of them. */
export interface BoardTask extends Omit<Task, 'notes'> {
  noteCount: number;
  /** Changes whenever its notes do, so a page showing them knows to fetch them again. */
  notesKey: string;
  /** Its latest note is a session's report that stopped to ask the owner. */
  blocked?: boolean;
}

export interface BoardWork extends Omit<Work, 'tasks'> {
  tasks: BoardTask[];
}

/**
 * The files with changes where a session works, for its Files panel: uncommitted, and committed
 * since it started. For the overseer's session, where the sessions it runs work.
 */
export interface SessionFiles {
  at: string;
  /** Whose files these are: the session itself, or the sessions the overseer's session runs (newest first). */
  sessionIds: string[];
  /** By repository: the sessions working in it, and its files with changes. */
  repos: { deviceId: string; repo: string; sessionIds: string[]; files: TaskFile[]; error?: string }[];
  /** Sessions whose device cannot say now. */
  unknown: string[];
  /** For the overseer's session: sessions only guessed to be its own, left out unless asked for. */
  guessed?: string[];
  guessedShown?: boolean;
}
