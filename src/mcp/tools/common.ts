// What every group of session tools shares: how a tool is described, how it calls the manager, and
// how devices, sessions and models are found by the names an agent gives and put into words.
import type { CliInfo, DashboardState, DeviceView, ModelChoice, RepoBoard, SessionInfo } from '../../shared/protocol/index.ts';

/** One call to the manager's API: the answer's JSON, or an error whose message is meant for the agent. */
export type Api = (method: string, path: string, body?: unknown, options?: CallOptions) => Promise<any>;

export interface CallOptions {
  /** Stops the call (the agent cancelled the tool call). */
  signal?: AbortSignal;
  /** How long this call may take, when shorter than the usual. */
  timeoutMs?: number;
}

/** The manager refused or failed a call: its own words, and the HTTP status (0: it did not answer). */
export class ApiError extends Error {
  override name = 'ApiError';
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Tool {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  /** `signal`: the agent cancelled the call (notifications/cancelled). */
  run(args: Record<string, any>, api: Api, signal?: AbortSignal): Promise<string>;
}

export const text = { type: 'string' };
export const sessionId = {
  type: 'string',
  description: 'A session ID from list_sessions, or its CLI\'s own conversation ID (what Copy ID on the dashboard gives). Its first eight characters are enough when no other session\'s ID starts with them.',
};
/** For tools that change a session: more of its ID, so a slip cannot name another. */
export const actingId = {
  type: 'string',
  description: 'A session ID from list_sessions (or its CLI\'s own conversation ID): whole, or at least its first eight characters when no other session\'s ID starts with them.',
};
export const deviceName = { type: 'string', description: 'A device name from list_devices.' };
/** The CLIs these tools start sessions with (agy too: it is never the overseer, but any session can be one). */
export const AI_CLIS = ['claude', 'codex', 'grok', 'hermes', 'agy'];
export const cli = { type: 'string', enum: AI_CLIS };

export const clip = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max)} [… shortened]`);

export function ago(iso: string | undefined): string {
  if (!iso) return 'unknown';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

export function findDevice(state: DashboardState, name: unknown): DeviceView {
  const wanted = String(name ?? '').trim().toLowerCase();
  const device = state.devices.find(d => d.id === name || d.name.toLowerCase() === wanted);
  if (!device) throw new Error(`No device named "${name}". Devices: ${state.devices.map(d => d.name).join(', ') || 'none'}`);
  return device;
}

// A terminal is the owner's own command line on a device, with everything that account may do.
// An agent may see that one exists; reading it or typing into it stays with the owner.
export const TERMINAL = 'That is one of the owner\'s terminals. It is not available through these tools.';
export const isAi = (provider: string): boolean => AI_CLIS.includes(provider);

/** The CLI to start a session with, refusing unknown ones in words. */
export function startable(name: unknown): string {
  if (!AI_CLIS.includes(String(name))) throw new Error(`cli must be one of ${AI_CLIS.join(', ')}.`);
  return String(name);
}

/** How much of an ID is enough to name a session by its start, to read it. */
export const SHORTEST_ID = 6;
/** ... and to change it (stop, restart, resume, move, prompt): a slip names no other session. */
export const SHORTEST_ID_TO_ACT = 8;

/** Its CLI's conversation ID; a terminal's tmux name is not one. */
const conversationOf = (s: SessionInfo) => (isAi(s.provider) ? s.providerSessionId : undefined);

/** Of the listings of one conversation (found running outside the app, and run by it), the app's one. */
const preferred = (same: SessionInfo[]) =>
  same.find(x => !x.external && x.status === 'running') ?? same.find(x => !x.external) ?? same[0];

/**
 * The session with this ID: the app's own, or the conversation ID of its CLI (Copy ID on the
 * dashboard gives that one), whole or a start of either that only one conversation has. Agents
 * shorten IDs to their first eight characters or cut them with "…", so an exact match alone is not
 * enough. A conversation can be listed twice, once found running outside the app and once run by
 * it: the one the app runs is meant.
 */
export function findSession(state: DashboardState, id: unknown, shortest = SHORTEST_ID): SessionInfo {
  const given = typeof id === 'string' ? id : '';
  const wanted = given.trim().replace(/^[`'"]+|[`'"]+$/g, '').replace(/(…|\.{2,})$/, '').replace(/-+$/, '');
  if (!wanted) throw new Error('session_id is missing: give an ID as list_sessions shows it.');
  const exact = state.sessions.find(x => x.id === wanted) ?? preferred(state.sessions.filter(x => conversationOf(x) === wanted));
  if (exact) return exact;
  const starts = wanted.length >= shortest ? state.sessions.filter(x =>
    x.id.startsWith(wanted) || x.id.replace(/^ext-[a-z]+-/, '').startsWith(wanted) || conversationOf(x)?.startsWith(wanted)) : [];
  const conversations = new Set(starts.map(x => conversationOf(x) ?? x.id));
  if (conversations.size === 1) return preferred(starts)!;
  if (conversations.size > 1) {
    throw new Error(`"${given}" is the start of more than one session's ID (${starts.map(x => x.id).join(', ')}): give more of it.`);
  }
  throw new Error(`No session has the ID "${given}". Give its whole ID as list_sessions shows it` +
    (wanted.length < shortest ? `, or at least its first ${shortest} characters.` : ', or the start of it.'));
}

/** The session an agent is about to act on (by its whole ID or 8 or more of its first characters), refusing unknown ones and terminals. */
export async function aiSession(api: Api, id: unknown, options?: CallOptions): Promise<{ session: SessionInfo; state: DashboardState }> {
  const state: DashboardState = await api('GET', '/api/state', undefined, options);
  const session = findSession(state, id, SHORTEST_ID_TO_ACT);
  if (!isAi(session.provider)) throw new Error(TERMINAL);
  return { session, state };
}

/** A session as a reply names what was done to it: its whole ID, its name and its device. */
export function sessionLabel(s: SessionInfo, state: DashboardState): string {
  return `${s.id} "${s.name ?? s.title ?? '(untitled)'}" (${s.provider} on ${state.devices.find(d => d.id === s.deviceId)?.name ?? 'unknown device'})`;
}

/** "model opus, effort high" for a session given them; nothing for one on its CLI's own. */
const chosenWords = (s: ModelChoice) => [s.model ? `model ${s.model}` : '', s.effort ? `effort ${s.effort}` : ''].filter(Boolean).join(', ');
export const modelOf = (s: ModelChoice): string => (chosenWords(s) ? ` (${chosenWords(s)})` : '');

/** The models a CLI offers on a device and the efforts they take, for choosing them in start_session. */
export function modelsLine(c: CliInfo): string {
  const each = (c.models ?? []).map(m => {
    // A model that takes fewer efforts than the CLI's others says which.
    const fewer = m.efforts && c.efforts && m.efforts.length < c.efforts.length ? ` [effort ${m.efforts.join(', ')}]` : '';
    return `${m.id}${fewer}`;
  });
  return [
    `  ${c.provider}: models ${each.join(', ') || '(it lists none: only its own default)'}`,
    c.efforts?.length ? `; effort ${c.efforts.join(', ')}` : '',
    c.defaultModel ? `; its default ${c.defaultModel}` : '',
  ].join('');
}

/** A session in three lines: its ID and name; its CLI, model, device and folder; its status and who started it. */
export function describe(s: SessionInfo, state: DashboardState): string {
  const device = state.devices.find(d => d.id === s.deviceId);
  const movedTo = s.movedTo && (state.devices.find(d => d.id === s.movedTo!.deviceId)?.name ?? 'another device');
  const kind = !isAi(s.provider) ? 'the owner\'s terminal, not available to you'
    : s.external?.background ? 'background run of another program, read-only'
      : s.external ? 'started outside the app, read-only'
        : `started by ${s.startedBy}`;
  return [
    `${s.id}  "${s.name ?? s.title ?? '(untitled)'}"${s.name && s.title ? ` (named by the owner; its own title "${s.title}")` : ''}`,
    // What it really runs with, where its conversation says; else what it was given.
    `  ${s.provider}${modelOf({ model: s.ran?.model ?? s.model, effort: s.ran?.effort ?? s.effort })} on ${device?.name ?? 'unknown device'}${device?.connected ? '' : ' (device offline)'}, folder ${s.cwd}` +
      (s.dirs?.length ? `, also ${s.dirs.join(', ')}` : '') + (s.remoteControl ? (s.remoteRefused ? ', Remote Control asked for but its Claude Code is too old for it' : ', Remote Control on (the owner can follow it in the Claude app)') : ''),
    `  status ${s.status}${s.external?.busy ? ', working' : ''}${s.asking ? `, its terminal waits for the owner to answer ${s.asking} (a prompt sent now is held until then)` : ''}, last activity ${ago(s.lastActivityAt ?? s.createdAt)}, ${kind}` +
      (movedTo ? `, moved to ${movedTo}` : ''),
  ].join('\n');
}

const NO_REPOS: RepoBoard = { companies: [], devices: [] };

/**
 * The repositories, where they only help name things (list_companies, read_task): a manager that
 * cannot list them yet (503), or a token that does not reach them (403), leaves their keys in place of names rather than failing the tool.
 */
export async function reposIfAny(api: Api): Promise<RepoBoard> {
  try {
    return await api('GET', '/api/repos');
  } catch (e) {
    // 403: a session's tools not given sessions:read see no repositories.
    if (e instanceof ApiError && (e.status === 503 || e.status === 403)) return NO_REPOS;
    throw e;
  }
}
