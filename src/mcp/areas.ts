// Which parts of the session tools (ToolArea) each tool needs, for a session the owner gave less than
// everything: it is offered only the tools its parts cover. The manager refuses the rest anyway
// (src/manager/http/toolaccess.ts); this keeps an agent from seeing tools it cannot use. A tool not
// listed here is never offered to such a session: a new tool has to be placed here on purpose.
import type { ToolAccess, ToolArea, WhoAmI } from '../shared/protocol/index.ts';
import type { Api, Tool } from './tools/common.ts';

const READ: readonly ToolArea[] = ['sessions:read'];
const CONTROL: readonly ToolArea[] = ['sessions:control'];
const TASKS_READ: readonly ToolArea[] = ['tasks:read'];
const TASKS: readonly ToolArea[] = ['tasks:write'];

export const TOOL_AREAS_NEEDED: Readonly<Record<string, readonly ToolArea[]>> = {
  list_devices: READ, find_folders: READ, list_repos: READ, list_sessions: READ, read_session: READ,
  start_session: CONTROL, send_prompt: CONTROL, stop_session: CONTROL, restart_session: CONTROL, resume_session: CONTROL,
  move_session: CONTROL, give_skills: CONTROL,
  list_companies: TASKS_READ, list_tasks: TASKS_READ, read_task: TASKS_READ,
  add_task: TASKS, update_task: TASKS, add_company: TASKS, add_project: TASKS,
  // Filing repositories finds them in the list of repositories (GET /api/repos needs sessions:read).
  file_repos: ['tasks:write', 'sessions:read'],
  // Continuing a task prompts or starts a session for it.
  continue_task: ['tasks:write', 'sessions:control'],
  // Reading skills comes with any part.
  list_skills: [], read_skill: [],
  save_skill: ['skills:write'],
};

/** The tools this access covers. */
export function toolsForAccess(all: Tool[], access: ToolAccess): Tool[] {
  return all.filter(t => Object.hasOwn(TOOL_AREAS_NEEDED, t.name) && TOOL_AREAS_NEEDED[t.name]!.every(a => access.areas.includes(a)));
}

/**
 * The tools to offer, from who the token is (GET /api/me): a session's tools with access only those
 * its parts cover; every tool otherwise, and when the manager cannot say (an older one, or not
 * reachable now: it refuses what the token does not reach anyway).
 */
export async function offeredTools(api: Api, all: Tool[]): Promise<{ tools: Tool[]; known: boolean }> {
  try {
    const me = await api('GET', '/api/me', undefined, { timeoutMs: 15_000 }) as WhoAmI;
    return { tools: me?.kind === 'session' && me.access ? toolsForAccess(all, me.access) : all, known: true };
  } catch {
    return { tools: all, known: false };
  }
}
