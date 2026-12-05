// The session tools in one session: only when the owner gives them to it on its page (a browser's
// sign-in). Then it has a token of its own, which its worker keeps for it and gives its CLI on each
// start and resume. Taking them back (here, under Access, or by removing the session) stops the
// token at once, and the worker is told to drop it.
import type { ProviderName, SessionInfo } from '../../shared/protocol/index.ts';
import { isTerminal } from '../../shared/protocol/index.ts';
import type { HubContext } from './context.ts';
import { HubError } from './errors.ts';
import type { Sessions } from './sessions.ts';
import type { Caller } from './types.ts';

const CLI_NAMES: Partial<Record<ProviderName, string>> = { claude: 'Claude', codex: 'Codex', grok: 'Grok', hermes: 'Hermes', agy: 'Antigravity' };
/** The CLIs a worker can give the session tools for one run. */
const TOOLS_CLIS = new Set<ProviderName>(['claude', 'codex']);

export class SessionTools {
  private ctx: HubContext;
  private sessions: Sessions;

  constructor(ctx: HubContext, sessions: Sessions) {
    this.ctx = ctx;
    this.sessions = sessions;
    ctx.onDrop.push((_id, s) => this.send(s.deviceId));
  }

  /** What a session is called when it acts through its tools. */
  name(s: SessionInfo): string {
    const cli = CLI_NAMES[s.provider] ?? s.provider;
    return (this.ctx.isOverseerSession(s) ? `${s.provider === 'codex' ? 'ChatGPT' : cli} overseer` : `${cli} on ${this.ctx.deviceName(s.deviceId)}`).slice(0, 40);
  }

  /** Who is asking through a session's tools: that session, whatever the request says. */
  caller(token: { name: string; sessionId?: string }): Caller {
    const s = token.sessionId ? this.ctx.sessions.get(token.sessionId) : undefined;
    return s ? { by: this.name(s), from: s.id } : { by: token.name };
  }

  /** Gives a session the tools, or takes them back; `restart` starts a running one again now to take them. */
  async set(sessionId: string, on: unknown, restart: unknown): Promise<SessionInfo> {
    if (typeof on !== 'boolean') throw new HubError('on is true or false');
    const session = this.ctx.controllable(sessionId);
    if (isTerminal(session.provider)) throw new HubError('A terminal is a command line, not an AI session: it has no session tools.', 409);
    if (on) {
      const device = this.ctx.device(session.deviceId);
      if (!device?.sessionTools) throw new HubError(`The app on ${device?.name ?? 'its computer'} cannot give sessions the tools: it needs an update, or has them switched off in its worker.json.`, 409);
      if (!TOOLS_CLIS.has(session.provider)) throw new HubError(`${CLI_NAMES[session.provider] ?? session.provider} cannot be given the tools for one session: only Claude and Codex can.`, 409);
      if (this.ctx.isOverseerSession(session)) throw new HubError('The overseer has the session tools already, from its folder.', 409);
      this.ctx.tokens.forSession(session.id, session.deviceId, this.name(session));
    } else {
      const given = this.ctx.tokens.ofSession(session.id);
      if (given) this.ctx.tokens.revoke(given.id);
    }
    this.send(session.deviceId);
    this.ctx.changes.session(session.id);
    if (on && restart === true && session.status === 'running') await this.sessions.restart(session.id);
    return this.ctx.sessions.get(session.id) ?? session;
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
