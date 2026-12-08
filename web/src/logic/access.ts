// What a session's tools reach, in words: the preset an access matches, a short summary for the page,
// and the tools each part brings. Pure; the pickers and pages use it.
import type { ToolAccess, ToolArea } from '../../../src/shared/protocol/index.ts';
import { ACCESS_PRESETS, TOOL_AREAS, isFullAccess } from '../../../src/shared/protocol/index.ts';

/** The tools each part gives, in the owner's words. */
export const TOOLS_OF: Record<ToolArea, string[]> = {
  'sessions:read': ['list your computers', 'find folders', 'list repositories', 'list sessions', 'read a session'],
  'sessions:control': ['start a session', 'send a prompt', 'stop, restart or resume a session', 'move a session', 'give a session skills'],
  'tasks:read': ['list companies, projects and tasks', 'read a task and its notes'],
  'tasks:write': ['add and update tasks and notes', 'add companies and projects', 'file repositories', 'carry on a task in a session'],
  'skills:write': ['save a new skill'],
};

const SHORT: Record<ToolArea, string> = {
  'sessions:read': 'see sessions', 'sessions:control': 'run sessions', 'tasks:read': 'see tasks', 'tasks:write': 'change tasks', 'skills:write': 'write skills',
};

/** The parts with what each brings: running sessions brings seeing them, changing tasks brings seeing them. */
export function withBrought(areas: readonly ToolArea[]): ToolArea[] {
  const set = new Set(areas);
  if (set.has('sessions:control')) set.add('sessions:read');
  if (set.has('tasks:write')) set.add('tasks:read');
  return TOOL_AREAS.filter(a => set.has(a));
}

const sameAreas = (a: readonly ToolArea[], b: readonly ToolArea[]) => a.length === b.length && a.every(x => b.includes(x));

/** The id of the preset these parts are exactly, or 'custom'. */
export function presetOf(areas: readonly ToolArea[]): string {
  const have = withBrought(areas);
  return ACCESS_PRESETS.find(p => sameAreas(p.areas, have))?.id ?? 'custom';
}

/** "Tasks only · Acme Co · its own computer only", for headers and lists. */
export function accessSummary(access: ToolAccess | undefined, companyName: (id: string) => string): string {
  if (isFullAccess(access)) return 'Everything';
  const a = access!;
  const preset = presetOf(a.areas);
  const parts = [preset === 'custom' ? withBrought(a.areas).map(x => SHORT[x]).join(', ') : ACCESS_PRESETS.find(p => p.id === preset)!.label];
  if (a.companies?.length) parts.push(a.companies.map(companyName).join(', '));
  if (a.ownComputer) parts.push('its own computer only');
  return parts.join(' · ');
}
