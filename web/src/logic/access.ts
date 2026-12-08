// What a session's tools reach, in words: the preset an access matches, a short summary for the page,
// and the tools each part brings. Pure; the pickers and pages use it.
import type { ToolAccess, ToolArea } from '../../../src/shared/protocol/index.ts';
import { ACCESS_PRESETS, TOOL_AREAS, isFullAccess } from '../../../src/shared/protocol/index.ts';

/**
 * The tools each part gives, in the owner's words, with any other part a tool needs too (as the
 * manager's own table says: filing repositories reads them, carrying on a task runs a session).
 */
export const TOOLS_OF: Record<ToolArea, { what: string; needs?: ToolArea[]; notLimited?: boolean }[]> = {
  'sessions:read': [{ what: 'list your computers' }, { what: 'find folders' }, { what: 'list repositories' }, { what: 'list sessions' }, { what: 'read a session' }],
  'sessions:control': [{ what: 'start a session' }, { what: 'send a prompt' }, { what: 'stop, restart or resume a session' }, { what: 'move a session' }, { what: 'give a session skills' }],
  'tasks:read': [{ what: 'list companies, projects and tasks' }, { what: 'read a task and its notes' }],
  'tasks:write': [{ what: 'add and update tasks and notes' }, { what: 'add companies', notLimited: true }, { what: 'add projects' },
    { what: 'file repositories', needs: ['sessions:read'] }, { what: 'carry on a task in a session', needs: ['sessions:control'] }],
  'skills:write': [{ what: 'save a new skill' }],
};

/** The tools these parts give, as "Change tasks: add projects" lines. */
export function toolsGiven(access: ToolAccess): { area: ToolArea; what: string }[] {
  const given = withBrought(access.areas);
  return given.flatMap(area => TOOLS_OF[area]
    .filter(t => (t.needs ?? []).every(n => given.includes(n)) && !(t.notLimited && access.companies?.length))
    .map(t => ({ area, what: t.what })));
}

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

/** A sentence ends with a full stop, so the next one does not run into it. */
export const sentence = (text: string): string => (text && !/[.!?]$/.test(text.trim()) ? `${text.trim()}.` : text.trim());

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
