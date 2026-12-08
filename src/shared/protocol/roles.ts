// What a session given the session tools may reach with them, and roles: the owner's standing
// instructions for how a session works, with the access to the tools that work needs.

/**
 * What a session's tools reach, in parts the owner gives one by one:
 * - sessions:read: list the computers, folders, repositories and sessions, and read sessions.
 * - sessions:control: start, prompt, stop, restart, resume and move sessions, and give them skills.
 * - tasks:read: list companies, projects and tasks, and read tasks.
 * - tasks:write: add and change tasks and their notes, add companies and projects, file repositories.
 * - skills:write: save new skills (changing or deleting one stays the owner's).
 * Reading skills comes with any of them.
 */
export const TOOL_AREAS = ['sessions:read', 'sessions:control', 'tasks:read', 'tasks:write', 'skills:write'] as const;
export type ToolArea = typeof TOOL_AREAS[number];
export const isToolArea = (value: unknown): value is ToolArea => TOOL_AREAS.includes(value as ToolArea);

/** Each part in the owner's words, for the page. */
export const TOOL_AREA_WORDS: Record<ToolArea, { label: string; hint: string }> = {
  'sessions:read': { label: 'See sessions', hint: 'List your computers, their folders and repositories, and the sessions, and read what a session said.' },
  'sessions:control': { label: 'Run sessions', hint: 'Start, prompt, stop, restart, resume and move sessions, and give them skills.' },
  'tasks:read': { label: 'See tasks', hint: 'List companies, projects and tasks, and read a task with its notes.' },
  'tasks:write': { label: 'Change tasks', hint: 'Add and update tasks and their notes, add companies and projects, and file repositories into them.' },
  'skills:write': { label: 'Write skills', hint: 'Save new skills. Changing or deleting a skill stays yours.' },
};

/**
 * What a session's tools may reach. A session given the tools before this existed has every part,
 * on every computer, for every company (no `access` on its token).
 */
export interface ToolAccess {
  /** The parts given; sessions:control brings sessions:read, tasks:write brings tasks:read. */
  areas: ToolArea[];
  /** Tasks, projects and companies of only these companies (ids); absent: every company. */
  companies?: string[];
  /** Sessions, folders and repositories on only the computer the session itself runs on. */
  ownComputer?: boolean;
}

/** Every part, everywhere: what the session tools reached before parts could be chosen. */
export const FULL_ACCESS: ToolAccess = { areas: [...TOOL_AREAS] };

/** The choices the page offers first; any other mix is "Custom". */
export const ACCESS_PRESETS: { id: string; label: string; hint: string; areas: ToolArea[] }[] = [
  { id: 'everything', label: 'Everything', hint: 'Sessions, tasks and skills, as the tools always gave.', areas: [...TOOL_AREAS] },
  { id: 'lead', label: 'Tasks and sessions', hint: 'Plan and keep tasks, and start and run sessions for them.', areas: ['sessions:read', 'sessions:control', 'tasks:read', 'tasks:write'] },
  { id: 'tasks', label: 'Tasks only', hint: 'See and change tasks; no other sessions.', areas: ['tasks:read', 'tasks:write'] },
  { id: 'read', label: 'Look only', hint: 'See sessions and tasks, change nothing.', areas: ['sessions:read', 'tasks:read'] },
];

/** Access as given: parts known and each once (with what they bring), companies as ids. Throws a message for the owner. */
export function checkToolAccess(value: unknown): ToolAccess {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('access is { areas, companies?, ownComputer? }');
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.areas) || !v.areas.every(isToolArea)) throw new Error(`areas is a list of ${TOOL_AREAS.join(', ')}`);
  const areas = new Set<ToolArea>(v.areas);
  if (areas.has('sessions:control')) areas.add('sessions:read');
  if (areas.has('tasks:write')) areas.add('tasks:read');
  if (!areas.size) throw new Error('Give it at least one part of the tools, or take the tools back.');
  const access: ToolAccess = { areas: TOOL_AREAS.filter(a => areas.has(a)) };
  if (v.companies !== undefined && v.companies !== null) {
    if (!Array.isArray(v.companies) || !v.companies.every(c => typeof c === 'string' && /^[\w.~-]{1,200}$/.test(c))) throw new Error('companies is a list of company ids');
    if (!v.companies.length) throw new Error('Choose at least one company, or every company.');
    access.companies = [...new Set(v.companies as string[])];
  }
  if (v.ownComputer !== undefined && typeof v.ownComputer !== 'boolean') throw new Error('ownComputer is true or false');
  if (v.ownComputer === true) access.ownComputer = true;
  return access;
}

/** Whether this access is every part, everywhere (as tokens without one). */
export const isFullAccess = (a: ToolAccess | undefined): boolean =>
  !a || (TOOL_AREAS.every(x => a.areas.includes(x)) && !a.companies && !a.ownComputer);

/**
 * A role: how a session works (the owner's instructions, sent to it as it starts or when given),
 * with the skills and the session tools that work needs. "Project lead", "Reviewer", "Docs writer".
 */
export interface Role {
  id: string;
  name: string;
  /** What it is for, in a sentence. */
  description: string;
  /** The instructions themselves (Markdown). */
  instructions: string;
  /** The session tools it gives, with this access; absent: none (a role can be instructions only). */
  tools?: ToolAccess;
  /** Skills (ids) it gives too. */
  skills: string[];
  createdAt: string;
  updatedAt: string;
}

export const MAX_ROLES = 100;
export const MAX_ROLE_NAME = 60;
export const MAX_ROLE_DESCRIPTION = 300;
export const MAX_ROLE_INSTRUCTIONS = 32 * 1024;

/** What GET /api/me answers: who the token is, and for a session's tools what they reach. */
export interface WhoAmI {
  kind: 'master' | 'browser' | 'ai' | 'session' | 'remote';
  name?: string;
  /** A session's tools: which session. */
  sessionId?: string;
  /** A session's tools: what they reach (every part when absent). */
  access?: ToolAccess;
}
