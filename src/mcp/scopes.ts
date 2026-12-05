// Which remote access scopes each session tool needs. Over stdio a tool's reach is its token's;
// over remote access a connection also has scopes, and sees and runs only the tools they cover.
// A tool not listed here is never offered remotely: a new tool has to be placed here on purpose.
import type { RemoteScope } from '../shared/protocol/index.ts';
import type { Tool } from './tools/common.ts';

const READ: readonly RemoteScope[] = ['sessions:read'];
const CONTROL: readonly RemoteScope[] = ['sessions:control'];
const TASKS: readonly RemoteScope[] = ['tasks:write'];

export const TOOL_SCOPES: Readonly<Record<string, readonly RemoteScope[]>> = {
  list_devices: READ, find_folders: READ, list_repos: READ, list_companies: READ, list_tasks: READ, read_task: READ,
  list_sessions: READ, read_session: READ, list_skills: READ, read_skill: READ,
  start_session: CONTROL, send_prompt: CONTROL, stop_session: CONTROL, restart_session: CONTROL, resume_session: CONTROL,
  move_session: CONTROL, give_skills: CONTROL,
  add_task: TASKS, update_task: TASKS, file_repos: TASKS, add_company: TASKS, add_project: TASKS, save_skill: TASKS,
  // Continuing a task prompts or starts a session for it.
  continue_task: ['tasks:write', 'sessions:control'],
};

/** The scopes a tool needs that these do not include; undefined for a tool never offered remotely. */
export function missingScopes(tool: string, scopes: readonly RemoteScope[]): RemoteScope[] | undefined {
  const needed = Object.hasOwn(TOOL_SCOPES, tool) ? TOOL_SCOPES[tool] : undefined;
  return needed?.filter(s => !scopes.includes(s));
}

/** The tools these scopes cover. */
export const toolsFor = (all: Tool[], scopes: readonly RemoteScope[]): Tool[] => all.filter(t => missingScopes(t.name, scopes)?.length === 0);
