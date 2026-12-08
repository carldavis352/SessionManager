// The session tools in one session: only when the owner gives them to it on its page (a browser's
// sign-in). Then it has a token of its own, which its worker keeps for it and gives its CLI on each
// start and resume. Taking them back (here, under Access, or by removing the session) stops the
// token at once, and the worker is told to drop it. The owner chooses what they reach (`access`):
// parts of the tools, some companies, the session's own computer; none chosen is everything.
import { randomUUID } from 'node:crypto';
import type { ProviderName, SessionInfo, ToolAccess } from '../../shared/protocol/index.ts';
import { checkToolAccess, isFullAccess, isTerminal } from '../../shared/protocol/index.ts';
import { normPath } from '../../shared/transcripts/paths.ts';
import type { HubContext } from './context.ts';
import { HubError } from './errors.ts';
import type { Sessions } from './sessions.ts';
import type { Caller } from './types.ts';

const CLI_NAMES: Partial<Record<ProviderName, string>> = { claude: 'Claude', codex: 'Codex', grok: 'Grok', hermes: 'Hermes', agy: 'Antigravity' };
/** The CLIs a worker can give the session tools for one run. */
const TOOLS_CLIS = new Set<ProviderName>(['claude', 'codex']);

/** A session about to start with the tools: the id it is to have and its token, made before its CLI starts. */
export interface PlannedTools {
  id: string;
  token: string;
}

export class SessionTools {
  private ctx: HubContext;
  private sessions: Sessions;

  constructor(ctx: HubContext, sessions: Sessions) {
    this.ctx = ctx;
    this.sessions = sessions;
    ctx.onDrop.push((_id, s) => this.send(s.deviceId));
  }

  /** What a session is called when it acts through its tools. */
  name(s: Pick<SessionInfo, 'provider' | 'deviceId' | 'cwd' | 'external'>): string {
    const cli = CLI_NAMES[s.provider] ?? s.provider;
    const overseer = this.ctx.isOverseerSession(s as SessionInfo);
    return (overseer ? `${s.provider === 'codex' ? 'ChatGPT' : cli} overseer` : `${cli} on ${this.ctx.deviceName(s.deviceId)}`).slice(0, 40);
  }

  /** Who is asking through a session's tools: that session, whatever the request says. */
  caller(token: { name: string; sessionId?: string; access?: ToolAccess }): Caller {
    const s = token.sessionId ? this.ctx.sessions.get(token.sessionId) : undefined;
    return { ...(s ? { by: this.name(s), from: s.id } : { by: token.name }), ...(token.access ? { limited: true } : {}) };
  }

  /**
   * Access as the owner gave it: absent, null or every part everywhere is undefined (no limit, as
   * before parts could be chosen); else checked, with companies that exist.
   */
  access(value: unknown): ToolAccess | undefined {
    if (value === undefined || value === null) return undefined;
    let access: ToolAccess;
    try { access = checkToolAccess(value); } catch (e) { throw new HubError((e as Error).message); }
    for (const id of access.companies ?? []) if (!this.ctx.store.work.company(id)) throw new HubError('Unknown company', 404);
    return isFullAccess(access) ? undefined : access;
  }

  /** Why a session of this CLI, on this device, in this folder cannot be given the tools; nothing when it can. */
  check(s: Pick<SessionInfo, 'provider' | 'deviceId' | 'cwd'>): void {
    if (isTerminal(s.provider)) throw new HubError('A terminal is a command line, not an AI session: it has no session tools.', 409);
    const device = this.ctx.device(s.deviceId);
    if (!device?.sessionTools) throw new HubError(`The app on ${device?.name ?? 'its computer'} cannot give sessions the tools: it needs an update, or has them switched off in its worker.json.`, 409);
    if (!TOOLS_CLIS.has(s.provider)) throw new HubError(`${CLI_NAMES[s.provider] ?? s.provider} cannot be given the tools for one session: only Claude and Codex can.`, 409);
    const o = this.ctx.overseer;
    if (o && s.deviceId === o.deviceId && normPath(s.cwd) === normPath(o.folder)) throw new HubError('The overseer has the session tools already, from its folder.', 409);
  }

  /**
   * Gives a session the tools reaching `access`, or takes them back; `restart` starts a running one
   * again now to take them. Given already, what they reach changes at once (the list of tools its
   * CLI sees, at its next start); with no `access` said at all, it stays as it was (only null or
   * everything, said, makes it everything).
   */
  async set(sessionId: string, on: unknown, restart: unknown, accessGiven?: unknown): Promise<SessionInfo> {
    if (typeof on !== 'boolean') throw new HubError('on is true or false');
    const session = this.ctx.controllable(sessionId);
    if (isTerminal(session.provider)) throw new HubError('A terminal is a command line, not an AI session: it has no session tools.', 409);
    if (on) {
      const access = this.access(accessGiven);
      this.check(session);
      const given = this.ctx.tokens.ofSession(session.id);
      if (given) {
        if (accessGiven !== undefined) this.ctx.tokens.setAccess(given.id, access);
      }
      else this.ctx.tokens.forSession(session.id, session.deviceId, this.name(session), access);
    } else {
      const given = this.ctx.tokens.ofSession(session.id);
      if (given) this.ctx.tokens.revoke(given.id);
    }
    this.send(session.deviceId);
    this.ctx.changes.session(session.id);
    if (on && restart === true && session.status === 'running') await this.sessions.restart(session.id);
    return this.ctx.sessions.get(session.id) ?? session;
  }

  /**
   * For a session about to be started with the tools (a role's): the id it is to have and a token
   * for it, so its worker has them before its CLI starts. Refused as set() would refuse.
   */
  plan(start: Pick<SessionInfo, 'provider' | 'deviceId' | 'cwd'>, access: ToolAccess | undefined): PlannedTools {
    this.check(start);
    const id = randomUUID();
    return { id, token: this.ctx.tokens.forSession(id, start.deviceId, this.name({ ...start, external: undefined }), isFullAccess(access) ? undefined : access) };
  }

  /**
   * After the start: the session the worker made. A worker too old to take the id it was given
   * made another: the planned token goes, and that session is given the tools from its next start.
   */
  settle(planned: PlannedTools, started: SessionInfo | undefined, access: ToolAccess | undefined): void {
    const token = this.ctx.tokens.ofSession(planned.id);
    if (started && started.id !== planned.id) {
      if (token) this.ctx.tokens.revoke(token.id);
      this.ctx.tokens.forSession(started.id, started.deviceId, this.name(started), isFullAccess(access) ? undefined : access);
    } else if (!started && token) {
      this.ctx.tokens.revoke(token.id);
    }
    if (started) {
      this.send(started.deviceId);
      this.ctx.changes.session(started.id);
    }
  }

  /**
   * Puts a session's tools back as they were (`before`: its token's listing then, or none): a change
   * that could not be finished is not left half done. A token made since is taken back.
   */
  restore(sessionId: string, before: { id: string; access?: ToolAccess } | undefined): void {
    const now = this.ctx.tokens.ofSession(sessionId);
    if (!before && now) this.ctx.tokens.revoke(now.id);
    else if (before && now?.id === before.id) this.ctx.tokens.setAccess(before.id, before.access);
    const s = this.ctx.sessions.get(sessionId);
    if (s) {
      this.send(s.deviceId);
      this.ctx.changes.session(s.id);
    }
  }

  /** Tells a device's worker the tokens of its sessions given the tools (it removes the rest). */
  send(deviceId: string): void {
    const device = this.ctx.device(deviceId);
    if (!device?.sessionTools || !this.ctx.online(deviceId)) return;
    const tokens: Record<string, string> = {};
    for (const id of this.ctx.tokens.sessionsWithTools()) {
      const s = this.ctx.sessions.get(id);
      if (s?.deviceId === deviceId) tokens[id] = this.ctx.tokens.forSession(id, deviceId, this.name(s));
    }
    this.ctx.send(deviceId, { type: 'sessionTools', tokens });
  }

  /** Takes a token back; a session's goes from its worker too. */
  takeBack(id: string): boolean {
    const info = this.ctx.tokens.get(id);
    if (!this.ctx.tokens.revoke(id)) return false;
    if (info?.kind === 'session' && info.deviceId) {
      this.send(info.deviceId);
      if (info.sessionId) this.ctx.changes.session(info.sessionId);
    }
    return true;
  }
}
