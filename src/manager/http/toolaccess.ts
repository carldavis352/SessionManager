// What a session's tools reach when the owner gave them less than everything (ToolAccess on its
// token): only the routes the tools call, each needing its parts of the tools; tasks, projects and
// companies of only the companies given; sessions, folders and repositories of only its own
// computer. What it may read is cut down to that. A token without access is not limited here at
// all (as before parts could be chosen). Like remote/inprocess.ts, anything not listed is refused.
import type { DashboardState, DeviceView, QueuedPrompt, RepoBoard, SessionInfo, ToolAccess, ToolArea, Work } from '../../shared/protocol/index.ts';
import { TOOL_AREAS, TOOL_AREA_WORDS } from '../../shared/protocol/index.ts';
import type { Grant } from '../auth/tokens.ts';
import { HubError } from '../hub/errors.ts';
import type { Hub } from '../hub/index.ts';
import type { Request } from './router.ts';

/** A session's tools with access: who they are, and what they reach. */
interface Reach {
  hub: Hub;
  access: ToolAccess;
  /** Its own session. */
  self?: string;
  /** The computer its session is on now. */
  device?: string;
}

interface Rule {
  method: string;
  path: RegExp;
  /** Parts all needed (with what they bring, see checkToolAccess). */
  areas: ToolArea[];
  /** Refuses what the request names beyond its reach (it may read the body: it is read once). */
  check?: (r: Request, reach: Reach) => void | Promise<void>;
  /** Cuts the answer down to its reach. */
  cut?: (value: unknown, reach: Reach) => unknown;
}

const ID = '([\\w.~-]{1,200})';
const re = (pattern: string) => new RegExp(`^${pattern}$`);

const has = (reach: Reach, area: ToolArea) => reach.access.areas.includes(area);
const companyOk = (reach: Reach, id: string | undefined) => !reach.access.companies || (!!id && reach.access.companies.includes(id));
const deviceOk = (reach: Reach, id: unknown) => !reach.access.ownComputer || (typeof id === 'string' && id === reach.device);

function missing(area: ToolArea): HubError {
  return new HubError(`The owner did not give this session's tools "${TOOL_AREA_WORDS[area].label}" (${area}), so it cannot do that. Ask the owner if the work needs it.`, 403);
}

const OTHER_COMPANY = 'The owner gave this session\'s tools only some companies, and this is in another one.';
const otherComputer = (reach: Reach) =>
  `The owner gave this session's tools only sessions, folders and repositories on its own computer (${reach.hub.ctx.deviceName(reach.device ?? '')}).`;

function needCompany(reach: Reach, id: string | undefined): void {
  if (!companyOk(reach, id)) throw new HubError(OTHER_COMPANY, 403);
}

function needDevice(reach: Reach, id: unknown): void {
  if (!deviceOk(reach, id)) throw new HubError(otherComputer(reach), 403);
}

/**
 * With a companies limit, a session working only on tasks of other companies is out of reach (one
 * on no task, or on one of its companies, is not). `linked`: the companies of each session's tasks.
 */
function sessionCompanyOk(reach: Reach, sessionId: string, linked?: Map<string, Set<string>>): boolean {
  if (!reach.access.companies || sessionId === reach.self) return true;
  const companies = linked ? linked.get(sessionId) : reach.hub.ctx.store.work.sessionCompanies().get(sessionId);
  return !companies || [...companies].some(c => companyOk(reach, c));
}

/**
 * A session named in the path: on its own computer when that is all it reaches, and not working only
 * for companies it does not reach (an unknown one is the route's 404).
 */
function sessionOnDevice(reach: Reach, sessionId: unknown): void {
  const s = typeof sessionId === 'string' ? reach.hub.ctx.sessions.get(sessionId) : undefined;
  if (!s) return;
  needDevice(reach, s.deviceId);
  if (!sessionCompanyOk(reach, s.id)) throw new HubError(OTHER_COMPANY, 403);
}

/** Whether access `a` reaches no more than `b`: its parts, companies and computer within b's. Absent: everything. */
export function within(a: ToolAccess | undefined, b: ToolAccess): boolean {
  const areas = a?.areas ?? [...TOOL_AREAS];
  if (!areas.every(x => b.areas.includes(x))) return false;
  if (b.companies && (!a?.companies || !a.companies.every(c => b.companies!.includes(c)))) return false;
  return !b.ownComputer || !!a?.ownComputer;
}

const WIDER = 'That session can do more than the owner gave this session\'s tools (it is the overseer, or its own tools reach further), so these tools cannot drive it.';

/**
 * A session it is to drive (prompt, give skills, restart, resume, move, continue): never one that
 * can do more than it can, the overseer (the dashboard token) or one whose own tools reach further.
 */
function drivable(reach: Reach, sessionId: unknown): void {
  sessionOnDevice(reach, sessionId);
  const s = typeof sessionId === 'string' ? reach.hub.ctx.sessions.get(sessionId) : undefined;
  if (!s || s.id === reach.self) return;
  if (reach.hub.ctx.isOverseerSession(s)) throw new HubError(WIDER, 403);
  const token = reach.hub.ctx.tokens.ofSession(s.id);
  if (token && !within(token.access, reach.access)) throw new HubError(WIDER, 403);
}

const taskCompany = (reach: Reach, id: unknown) => {
  const n = Number(id);
  return Number.isSafeInteger(n) && n > 0 ? reach.hub.ctx.store.work.task(n)?.companyId : undefined;
};
const projectCompany = (reach: Reach, id: unknown) => (typeof id === 'string' ? reach.hub.ctx.store.work.project(id)?.companyId : undefined);

/** A task named in the path: in a company it reaches (an unknown one is the route's 404). */
function taskInReach(reach: Reach, id: unknown): void {
  const company = taskCompany(reach, id);
  if (company) needCompany(reach, company);
}

/** Where a task is to go (`companyId`, `projectId`): companies it reaches. */
function placeInReach(reach: Reach, body: Record<string, unknown>): void {
  if (body.projectId) {
    const company = projectCompany(reach, body.projectId);
    if (company) needCompany(reach, company);
  } else if (typeof body.companyId === 'string' && reach.hub.ctx.store.work.company(body.companyId)) {
    needCompany(reach, body.companyId);
  }
}

// ---- What it may read, cut down -----------------------------------------------------------------

/** Its own session always; others' with sessions:read, of its own computer when that is all. */
function cutState(value: unknown, reach: Reach): DashboardState {
  const state = value as DashboardState;
  const linked = reach.access.companies ? reach.hub.ctx.store.work.sessionCompanies() : undefined;
  const seen = (s: SessionInfo) => s.id === reach.self || (has(reach, 'sessions:read') && deviceOk(reach, s.deviceId) && sessionCompanyOk(reach, s.id, linked));
  const sessions = state.sessions.filter(seen);
  const ids = new Set(sessions.map(s => s.id));
  const devices: DeviceView[] = has(reach, 'sessions:read') ? state.devices.filter(d => deviceOk(reach, d.id)) : [];
  const queued: QueuedPrompt[] = state.queued.filter(q => ids.has(q.sessionId));
  // Only what the tools use: no other computers on the network, groups, storage or the owner's settings.
  return { devices, sessions, queued, tailnet: [], models: state.models, assistant: { available: false } };
}

/** Companies, projects and tasks with tasks:read, of only its companies; skills always. */
function cutWork(value: unknown, reach: Reach): Work {
  const work = value as Work;
  if (!has(reach, 'tasks:read')) return { ...work, companies: [], projects: [], tasks: [] };
  if (!reach.access.companies) return work;
  return {
    ...work,
    companies: work.companies.filter(c => companyOk(reach, c.id)),
    projects: work.projects.filter(p => companyOk(reach, p.companyId)),
    tasks: work.tasks.filter(t => companyOk(reach, t.companyId)),
  };
}

/** Copies on its own computer when that is all; repositories of companies it does not see are listed under Other. */
function cutRepos(value: unknown, reach: Reach): RepoBoard {
  const board = value as RepoBoard;
  const named = (id?: string) => !!id && has(reach, 'tasks:read') && companyOk(reach, id);
  const companies: RepoBoard['companies'] = [];
  const other: RepoBoard['companies'][number] = { name: 'Other', repos: [] };
  for (const c of board.companies) {
    const repos = c.repos.map(r => ({ ...r, copies: r.copies.filter(copy => deviceOk(reach, copy.deviceId)) })).filter(r => r.copies.length);
    if (named(c.id)) companies.push({ ...c, repos });
    else other.repos.push(...repos);
  }
  return { companies: other.repos.length ? [...companies, other] : companies, devices: board.devices.filter(d => deviceOk(reach, d.deviceId)) };
}

// ---- The routes the tools call -----------------------------------------------------------------

const R: ToolArea = 'sessions:read';
const C: ToolArea = 'sessions:control';
const TR: ToolArea = 'tasks:read';
const TW: ToolArea = 'tasks:write';

const RULES: Rule[] = [
  { method: 'GET', path: re('/api/me'), areas: [] },
  { method: 'GET', path: re('/api/state'), areas: [], cut: cutState },
  { method: 'GET', path: re('/api/work'), areas: [], cut: cutWork },
  { method: 'GET', path: re('/api/skills'), areas: [] },
  // Asked afresh, every device lists its repositories again: not for a limited token.
  { method: 'GET', path: re('/api/repos'), areas: [R], check: r => { r.url.searchParams.delete('fresh'); }, cut: cutRepos },
  { method: 'GET', path: re(`/api/devices/${ID}/folders`), areas: [R], check: (r, reach) => needDevice(reach, r.params[0]) },
  // Reading a session: itself always; others with sessions:read.
  {
    method: 'GET', path: re(`/api/sessions/${ID}/(?:messages|summary|screen|chat)`), areas: [],
    check: (r, reach) => {
      if (r.params[0] === reach.self) return;
      if (!has(reach, R)) throw missing(R);
      sessionOnDevice(reach, r.params[0]);
    },
  },
  {
    method: 'POST', path: re('/api/sessions'), areas: [C],
    check: async (r, reach) => {
      const body = await r.body();
      needDevice(reach, body.deviceId);
      const taskIds = [...(Array.isArray(body.taskIds) ? body.taskIds : []), ...(body.taskId === undefined || body.taskId === null ? [] : [body.taskId])];
      if (taskIds.length && !has(reach, TW)) throw missing(TW);
      for (const id of taskIds) taskInReach(reach, id);
    },
  },
  {
    method: 'POST', path: re(`/api/sessions/${ID}/stop`), areas: [C],
    check: (r, reach) => sessionOnDevice(reach, r.params[0]),
  },
  {
    method: 'POST', path: re(`/api/sessions/${ID}/(?:prompt|resume|restart|skills)`), areas: [C],
    check: (r, reach) => drivable(reach, r.params[0]),
  },
  {
    method: 'POST', path: re(`/api/sessions/${ID}/move`), areas: [C],
    check: async (r, reach) => {
      drivable(reach, r.params[0]);
      needDevice(reach, (await r.body()).deviceId);
      // Its tasks go with it: they have to be ones it may change.
      const tasks = reach.hub.ctx.store.work.taskIdsOf(r.params[0]!);
      if (tasks.length && !has(reach, TW)) throw missing(TW);
      for (const id of tasks) taskInReach(reach, id);
    },
  },
  {
    method: 'POST', path: re('/api/tasks'), areas: [TW],
    check: async (r, reach) => {
      const body = await r.body();
      if (!body.projectId && !body.companyId) return;
      placeInReach(reach, body);
    },
  },
  {
    method: 'PATCH', path: re(`/api/tasks/${ID}`), areas: [TW],
    check: async (r, reach) => {
      taskInReach(reach, r.params[0]);
      placeInReach(reach, await r.body());
    },
  },
  { method: 'POST', path: re(`/api/tasks/${ID}/notes`), areas: [TW], check: (r, reach) => taskInReach(reach, r.params[0]) },
  {
    method: 'POST', path: re(`/api/tasks/${ID}/continue`), areas: [TW, C],
    check: async (r, reach) => {
      taskInReach(reach, r.params[0]);
      drivable(reach, (await r.body(64 * 1024)).sessionId);
    },
  },
  {
    method: 'POST', path: re('/api/companies'), areas: [TW],
    check: (_r, reach) => { if (reach.access.companies) throw new HubError('The owner gave this session\'s tools only some companies: it cannot add another.', 403); },
  },
  { method: 'POST', path: re('/api/projects'), areas: [TW], check: async (r, reach) => needCompany(reach, String((await r.body()).companyId ?? '')) },
  {
    method: 'POST', path: re(`/api/companies/${ID}/repos`), areas: [TW],
    check: (r, reach) => { if (reach.hub.ctx.store.work.company(r.params[0]!)) needCompany(reach, r.params[0]); },
  },
  {
    method: 'POST', path: re(`/api/projects/${ID}/repos`), areas: [TW],
    check: (r, reach) => { const c = projectCompany(reach, r.params[0]); if (c) needCompany(reach, c); },
  },
  { method: 'POST', path: re('/api/skills'), areas: ['skills:write'] },
];

/**
 * For a session's tools with access: refuses what is beyond it, and returns how to cut the answer
 * down (identity for a route that needs no cutting). Undefined for any other grant: not limited here.
 */
export async function limitTo(r: Request, grant: Grant): Promise<((value: unknown) => unknown) | undefined> {
  if (grant.kind !== 'session' || !grant.access) return undefined;
  try {
    return await limit(r, grant, grant.access);
  } catch (e) {
    if (e instanceof HubError && e.status === 403) noteRefused(r, grant.id);
    throw e;
  }
}

/** Refusals noted in the audit log, per token, in the current minute: at most REFUSALS_NOTED a minute. */
const refusals = new Map<string, { minute: number; count: number }>();
const REFUSALS_NOTED = 20;

function noteRefused(r: Request, tokenId: string): void {
  const minute = Math.floor(Date.now() / 60_000);
  const seen = refusals.get(tokenId);
  const count = seen?.minute === minute ? seen.count + 1 : 1;
  if (refusals.size > 1000 && !seen) refusals.clear();
  refusals.set(tokenId, { minute, count });
  if (count <= REFUSALS_NOTED) r.hub.ctx.store.audit.note(r.caller.by, `${r.req.method ?? 'GET'} refused`, r.url.pathname);
}

async function limit(r: Request, grant: { sessionId?: string; deviceId?: string }, access: ToolAccess): Promise<(value: unknown) => unknown> {
  const method = r.req.method ?? 'GET';
  const rule = RULES.find(x => x.method === method && x.path.test(r.url.pathname));
  if (!rule) throw new HubError('The session tools do not reach that.', 403);
  const self = grant.sessionId;
  const reach: Reach = { hub: r.hub, access, ...(self ? { self } : {}), device: (self ? r.hub.ctx.sessions.get(self)?.deviceId : undefined) ?? grant.deviceId };
  for (const area of rule.areas) if (!has(reach, area)) throw missing(area);
  await rule.check?.(r, reach);
  return value => (rule.cut ? rule.cut(value, reach) : value);
}
