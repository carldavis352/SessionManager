// What every part of the hub shares: devices, sessions, the workers' links, each session's
// terminal, the store, and the changes the pages are to be told about. Nothing here waits on a
// disk or a device on the output path: sessions are saved in batches, activity rarely.
import type { DeviceInfo, ManagerMessage, MovedTo, OverseerInfo, SessionHead, SessionInfo } from '../../shared/protocol/index.ts';
import { isTerminal } from '../../shared/protocol/index.ts';
import { normPath } from '../../shared/transcripts/paths.ts';
import { DeviceTokens } from '../auth/devices.ts';
import type { Tokens } from '../auth/tokens.ts';
import type { Store } from '../store/index.ts';
import { Changes } from './changes.ts';
import { HubError } from './errors.ts';
import { RemoteControls } from './remote.ts';
import { Requests } from './requests.ts';
import type { RequestBody } from './requests.ts';
import { Terminal } from './terminal.ts';
import type { HubOptions, WorkerLink } from './types.ts';

/** Sessions are saved this soon after a change, together. */
const SAVE_MS = 1_000;
/** Activity times alone are saved at most this often. */
const ACTIVITY_SAVE_MS = 30_000;

export class HubContext {
  readonly store: Store;
  readonly options: HubOptions;
  readonly tokens: Tokens;
  readonly deviceTokens: DeviceTokens;
  readonly changes = new Changes();
  readonly requests: Requests;
  /** Claude's Remote Control: each device's default, and what a start or resume is given. */
  readonly remote: RemoteControls;
  readonly devices = new Map<string, { info: DeviceInfo; lastSeen?: string }>();
  readonly sessions = new Map<string, SessionInfo>();
  readonly workers = new Map<string, WorkerLink>();
  readonly linkDevice = new Map<WorkerLink, string>();
  readonly terminals = new Map<string, Terminal>();
  /** Sessions whose held prompts have waited over a minute for a screen the manager has not seen. */
  readonly waitingForScreen = new Set<string>();
  /** Sessions whose terminal waits for a key, and what for. */
  readonly asking = new Map<string, string>();
  // Kept here because workers report sessions without them.
  readonly names: Map<string, string>;
  readonly given: Map<string, string[]>;
  readonly uploadsTo: Map<string, string>;
  /** The role (id) each session was given. */
  readonly roles: Map<string, string>;
  /** Sessions whose work was moved elsewhere. */
  readonly moved = new Map<string, MovedTo>();
  overseer?: OverseerInfo;
  /** Run when a session is taken off the list, so each part forgets it. */
  readonly onDrop: ((sessionId: string, session: SessionInfo) => void)[] = [];
  /** Run when a session the app runs stops running by itself or is stopped (not when it was found). */
  readonly onEnded: ((session: SessionInfo) => void)[] = [];
  /** Ids of the manager's own Claude Code runs (listing artifacts): the worker on this machine may see one running, and it is not shown. */
  readonly ownRuns = new Set<string>();
  /** Sessions stopped from the dashboard or a tool: their stopping is not news to anyone. */
  readonly stoppedOnPurpose = new Set<string>();

  private unsaved = new Set<string>();
  private activityUnsaved = new Set<string>();
  private saveTimer?: ReturnType<typeof setTimeout>;
  private activityTimer?: ReturnType<typeof setInterval>;

  constructor(store: Store, tokens: Tokens, options: HubOptions) {
    this.store = store;
    this.tokens = tokens;
    this.deviceTokens = new DeviceTokens(store.db);
    this.options = options;
    this.requests = new Requests(this.workers, options.requestTimeoutMs ?? 30_000);
    this.remote = new RemoteControls(this);
    for (const d of store.sessions.devices()) this.devices.set(d.info.id, d);
    this.names = store.sessions.names();
    this.given = store.sessions.skills();
    this.uploadsTo = store.sessions.uploads();
    this.roles = store.roles.sessionRoles();
    const said = store.chat.lastMessageTimes();
    for (const { info, heads } of store.sessions.sessions()) {
      if (info.movedTo) this.moved.set(info.id, info.movedTo);
      this.sessions.set(info.id, this.withOwn(info, info.lastMessageAt ?? said.get(info.id)));
      this.terminals.set(info.id, new Terminal(heads));
    }
    this.activityTimer = setInterval(() => this.saveActivity(), ACTIVITY_SAVE_MS);
    this.activityTimer.unref?.();
  }

  // ---- Looking things up --------------------------------------------------------------------

  session(id: string): SessionInfo {
    const s = typeof id === 'string' ? this.sessions.get(id) : undefined;
    if (!s) throw new HubError('Unknown session', 404);
    return s;
  }

  /** Sessions the worker only found (it did not start them) can be read, not driven. */
  controllable(id: string): SessionInfo {
    const s = this.session(id);
    if (s.external) throw new HubError('This session was started outside the app, so it can only be read.', 409);
    return s;
  }

  device(id: string): DeviceInfo | undefined {
    return this.devices.get(id)?.info;
  }

  deviceName(id: string): string {
    return this.devices.get(id)?.info.name ?? 'its device';
  }

  online(deviceId: string): boolean {
    return this.workers.has(deviceId);
  }

  /** A device that is known and connected, or why not. */
  onlineDevice(deviceId: string): DeviceInfo {
    const device = this.device(deviceId);
    if (!device) throw new HubError('Unknown device', 404);
    if (!this.online(deviceId)) throw new HubError(`${device.name} is offline`, 409);
    return device;
  }

  terminal(sessionId: string): Terminal {
    let t = this.terminals.get(sessionId);
    if (!t) this.terminals.set(sessionId, t = new Terminal());
    return t;
  }

  /** A session in the overseer's folder: the overseer itself, not work it gave out. */
  isOverseerSession(s: SessionInfo): boolean {
    const o = this.overseer;
    return !!o && s.deviceId === o.deviceId && !s.external && !isTerminal(s.provider) && normPath(s.cwd) === normPath(o.folder);
  }

  /** The overseer's session that work is given to: the newest one running in its folder. */
  overseerSession(): SessionInfo | undefined {
    let found: SessionInfo | undefined;
    for (const s of this.sessions.values()) {
      if (s.status === 'running' && this.isOverseerSession(s) && (!found || s.createdAt > found.createdAt)) found = s;
    }
    return found;
  }

  // ---- Asking workers -----------------------------------------------------------------------

  ask(deviceId: string, body: RequestBody, waitMs?: number) {
    // A session in the answer was taken in already, as the answer arrived (Workers).
    return this.requests.ask(deviceId, body, waitMs);
  }

  /** A request whose answer is a session. */
  async request(deviceId: string, body: RequestBody, waitMs?: number): Promise<SessionInfo | undefined> {
    const reply = await this.ask(deviceId, body, waitMs);
    return reply.session ? this.sessions.get(reply.session.id) ?? reply.session : undefined;
  }

  send(deviceId: string, message: ManagerMessage): boolean {
    const link = this.workers.get(deviceId);
    if (!link) return false;
    link.send(message);
    return true;
  }

  /** A session a worker reports is its own when it is on that worker's device (or new). */
  ownedBy(sessionId: string, deviceId: string, reported?: SessionInfo): boolean {
    const known = this.sessions.get(sessionId);
    return known ? known.deviceId === deviceId : reported?.deviceId === deviceId;
  }

  // ---- Keeping sessions --------------------------------------------------------------------

  /** A session as reported, with what the manager keeps about it on top (workers report none of it). */
  private withOwn(info: SessionInfo, lastMessageAt: string | undefined): SessionInfo {
    const { name: _n, uploadsTo: _u, skills: _s, asking: _a, tools: _t, toolAccess: _ta, role: _r, movedTo: _m, lastMessageAt: _l, ...rest } = info;
    const name = this.names.get(info.id);
    const uploadsTo = this.uploadsTo.get(info.id);
    const skills = this.given.get(info.id);
    const movedTo = this.moved.get(info.id);
    if (rest.pid === undefined) delete rest.pid;
    return {
      ...rest, ...(name ? { name } : {}), ...(uploadsTo ? { uploadsTo } : {}), ...(skills?.length ? { skills } : {}),
      ...(movedTo ? { movedTo } : {}), ...(lastMessageAt ? { lastMessageAt } : {}),
    };
  }

  /** Takes a worker's report of a session (or the manager's own change to one), saves it soon and tells the pages. */
  upsertSession(reported: SessionInfo): SessionInfo {
    if (reported.external && this.ownRuns.has(reported.providerSessionId ?? reported.id)) return reported;
    const before = this.sessions.get(reported.id);
    const next = this.withOwn(reported, before?.lastMessageAt);
    // Reported again as it was (workers repeat themselves): nothing to save or tell the pages.
    if (before && JSON.stringify(before) === JSON.stringify(next)) return before;
    this.sessions.set(next.id, next);
    if (next.status !== 'running' && this.asking.delete(next.id)) this.changes.session(next.id);
    this.markUnsaved(next.id);
    this.changes.session(next.id);
    const ended = before?.status === 'running' && !next.external && (next.status === 'exited' || next.status === 'stopped');
    if (ended) for (const hook of this.onEnded) hook(next);
    return next;
  }

  /** The owner's own fields changed (name, skills, uploads folder): the session is shown with them again. */
  refresh(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (s) this.upsertSession(s);
  }

  /** Notes the role a session was given (none: forgotten), and shows it. */
  setRole(sessionId: string, roleId: string | undefined): void {
    if (roleId) this.roles.set(sessionId, roleId);
    else this.roles.delete(sessionId);
    this.store.roles.setSessionRole(sessionId, roleId);
    this.changes.session(sessionId);
  }

  /** Activity: memory only, saved with the next batch at most every half a minute. */
  noteActivity(sessionId: string, at: string): void {
    const s = this.sessions.get(sessionId);
    if (!s || s.lastActivityAt === at) return;
    s.lastActivityAt = at;
    this.activityUnsaved.add(sessionId);
    this.changes.activity(sessionId);
  }

  markUnsaved(sessionId: string): void {
    this.unsaved.add(sessionId);
    this.saveTimer ??= setTimeout(() => this.save(), SAVE_MS);
    this.saveTimer.unref?.();
  }

  /** Writes every changed session in one transaction. */
  save(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const ids = [...this.unsaved, ...this.activityUnsaved];
    this.unsaved.clear();
    this.activityUnsaved.clear();
    this.store.sessions.saveSessions(ids.flatMap(id => {
      const info = this.sessions.get(id);
      return info ? [{ info, heads: this.terminals.get(id)?.head as SessionHead | undefined }] : [];
    }));
  }

  private saveActivity(): void {
    if (this.activityUnsaved.size) this.save();
  }

  /** Takes a session off the list and out of the database, and every part forgets it. */
  dropSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    this.terminals.delete(sessionId);
    this.asking.delete(sessionId);
    this.waitingForScreen.delete(sessionId);
    this.names.delete(sessionId);
    this.given.delete(sessionId);
    this.uploadsTo.delete(sessionId);
    this.roles.delete(sessionId);
    this.moved.delete(sessionId);
    this.unsaved.delete(sessionId);
    this.activityUnsaved.delete(sessionId);
    this.stoppedOnPurpose.delete(sessionId);
    const tools = this.tokens.ofSession(sessionId);
    if (tools) this.tokens.revoke(tools.id);
    for (const hook of this.onDrop) hook(sessionId, session);
    this.store.sessions.deleteSession(sessionId);
    this.changes.removedSession(sessionId);
  }

  close(): void {
    clearInterval(this.activityTimer);
    this.save();
    this.requests.close();
  }
}
