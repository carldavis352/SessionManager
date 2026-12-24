// The dashboard pages: what each shows, the state as patches, and terminal output only to the pages
// showing that session. A page whose socket backs up stops getting output for its session and
// gets a bounded snapshot once it has caught up; a page out of sight gets nothing until it is back.
import type { BoardWork, BrowserMessage, DashboardMessage, DashboardState, SessionInfo, SessionSummary } from '../../shared/protocol/index.ts';
import type { HubContext } from './context.ts';
import type { StateParts } from './state.ts';
import { snapshotOf } from './terminal.ts';
import type { Terminal } from './terminal.ts';
import type { BrowserLink } from './types.ts';

/** A page with more than this waiting on its socket is behind: its output is dropped until it catches up. */
export const LAG_HIGH = 512 * 1024;
/** Caught up again: it gets a snapshot. */
export const LAG_LOW = 64 * 1024;
/** The messages a page is sent when it opens a session; older ones it fetches if it wants them. */
const REPLAY_MESSAGES = 200;

/** How long a CLI is left one column narrower before it gets its size back (it redraws for each). */
export const REPAINT_BACK_MS = 150;
/** A session's CLI is asked to draw its whole screen again at most this often. */
export const REPAINT_EVERY_MS = 5_000;

interface View {
  sessionId: string | null;
  away: boolean;
  /** It has the state as last sent, so a patch is enough. */
  current: boolean;
  /** Its socket backed up while output came for its session: it is owed a snapshot. */
  lagging: boolean;
  /** Output came for its session while it was out of sight. */
  missed: boolean;
  /** The newest message of its session it was sent. */
  seq: number;
}

export class Dashboards {
  private ctx: HubContext;
  private parts: StateParts;
  private views = new Map<BrowserLink, View>();
  private timer?: ReturnType<typeof setTimeout>;
  private timerSoon = false;
  private drainTimer?: ReturnType<typeof setInterval>;
  private broadcastMs: number;
  /** The companies, projects and tasks as pages get them. */
  work: () => BoardWork = () => ({ companies: [], projects: [], tasks: [], skills: [], overseerSkills: [] });

  /** A session's running summary, for the page that opens it (the AI part sets this). */
  summaryFor: (sessionId: string) => SessionSummary | null = () => null;

  /** Told after keys typed on a page went to a session. */
  readonly onTyped: ((sessionId: string) => void)[] = [];

  constructor(ctx: HubContext, parts: StateParts) {
    this.ctx = ctx;
    this.parts = parts;
    this.broadcastMs = ctx.options.broadcastMs ?? 50;
    ctx.changes.onChange = soon => this.schedule(soon);
  }

  get count(): number {
    return this.views.size;
  }

  add(link: BrowserLink): void {
    this.views.set(link, { sessionId: null, away: false, current: true, lagging: false, missed: false, seq: 0 });
    link.send({ type: 'state', state: this.parts.full() });
    link.send({ type: 'work', work: this.work() });
  }

  remove(link: BrowserLink): void {
    this.views.delete(link);
  }

  /** A sign-in was taken back: every page open with it is closed now. */
  closeGrant(id: string): void {
    for (const link of [...this.views.keys()]) {
      if (link.grantId !== id) continue;
      this.views.delete(link);
      link.close?.();
    }
  }

  private schedule(soon: boolean): void {
    if (this.timer && (this.timerSoon || !soon)) return;
    clearTimeout(this.timer);
    this.timerSoon = soon;
    this.timer = setTimeout(() => this.broadcast(), soon ? this.broadcastMs : Math.max(1_000, this.broadcastMs));
    this.timer.unref?.();
  }

  /** Sends what changed: a patch to pages that have the state, the whole of it to those that do not. */
  broadcast(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.ctx.changes.empty) return;
    const changed = this.ctx.changes.take();
    if (!this.views.size) return;
    const tools = this.ctx.tokens.toolsBySession();
    const set: Record<string, unknown> = {};
    const unset: string[] = [];
    for (const p of changed.parts) {
      const v = this.parts.part(p);
      if (v === undefined) unset.push(p);
      else set[p] = v;
    }
    const sessions = changed.sessions.flatMap(id => {
      const s = this.ctx.sessions.get(id);
      return s ? [this.parts.sessionView(s, tools)] : [];
    });
    const patch: DashboardMessage | undefined = sessions.length || changed.removed.length || changed.parts.length
      ? { type: 'patch', sessions, removed: changed.removed, set: set as Partial<DashboardState>, unset } : undefined;
    const work: DashboardMessage | undefined = changed.work ? { type: 'work', work: this.work() } : undefined;
    let full: DashboardMessage | undefined;
    for (const [link, view] of this.views) {
      if (view.away) continue;
      if (!view.current) {
        full ??= { type: 'state', state: this.parts.full() };
        link.send(full);
        view.current = true;
      } else if (patch) link.send(patch);
      if (work) link.send(work);
    }
  }

  /** To every page in sight. */
  toAll(message: DashboardMessage): void {
    for (const [link, view] of this.views) if (!view.away) link.send(message);
  }

  /** To the pages in sight showing this session. */
  toViewers(sessionId: string, message: DashboardMessage): void {
    for (const [link, view] of this.views) if (view.sessionId === sessionId && !view.away) link.send(message);
  }

  /** Whether any page shows this session (output for sessions nobody watches goes nowhere). */
  watched(sessionId: string): boolean {
    for (const view of this.views.values()) if (view.sessionId === sessionId) return true;
    return false;
  }

  /** Terminal output, to the pages showing the session that are keeping up. */
  output(sessionId: string, data: string): void {
    for (const [link, view] of this.views) {
      if (view.sessionId !== sessionId) continue;
      if (view.away) { view.missed = true; continue; }
      if (view.lagging) continue;
      if ((link.buffered?.() ?? 0) > LAG_HIGH) {
        view.lagging = true;
        this.watchDrain();
        continue;
      }
      if (link.output) link.output(sessionId, data);
      else link.send({ type: 'output', sessionId, data });
    }
  }

  /** New messages of a session, to its pages (each told what it has not had). */
  messages(sessionId: string, message: DashboardMessage, lastSeq: number): void {
    for (const [link, view] of this.views) {
      if (view.sessionId !== sessionId || view.away) continue;
      link.send(message);
      view.seq = Math.max(view.seq, lastSeq);
    }
  }

  private watchDrain(): void {
    this.drainTimer ??= setInterval(() => {
      let behind = false;
      for (const [link, view] of this.views) {
        if (!view.lagging) continue;
        if ((link.buffered?.() ?? 0) > LAG_LOW) { behind = true; continue; }
        view.lagging = false;
        const s = view.sessionId ? this.ctx.sessions.get(view.sessionId) : undefined;
        if (s && !view.away) this.snapshot(link, s);
      }
      if (!behind) {
        clearInterval(this.drainTimer);
        this.drainTimer = undefined;
      }
    }, 50);
    this.drainTimer.unref?.();
  }

  private snapshot(link: BrowserLink, s: SessionInfo): void {
    const t = this.ctx.terminals.get(s.id);
    if (!t?.buffer.length) {
      // Nothing kept (the manager restarted): the worker sends a fresh snapshot, without the CLI redrawing.
      if (!s.external && s.status === 'running') this.ctx.send(s.deviceId, { type: 'redraw', sessionId: s.id });
      return;
    }
    const { data, whole } = snapshotOf(t);
    link.send({ type: 'snapshot', sessionId: s.id, data, ...t.size });
    if (!whole && t.modes.altScreen) this.repaint(s, t);
  }

  /**
   * A full-screen CLI whose kept output is only small changes (a spinner, a counter) to a screen
   * drawn long ago: it is asked to draw the whole screen again, the way resizing a window does,
   * by a terminal one column narrower and back. At most every REPAINT_EVERY_MS for a session.
   * Not while its size is not known: the page says its own (`resize`), which draws it afresh.
   */
  private repaint(s: SessionInfo, t: Terminal): void {
    const now = Date.now();
    if (s.external || s.status !== 'running' || !this.ctx.online(s.deviceId) || !t.size || t.size.cols < 3 || now - t.repaintAt < REPAINT_EVERY_MS) return;
    t.repaintAt = now;
    this.ctx.send(s.deviceId, { type: 'resize', sessionId: s.id, cols: t.size.cols - 1, rows: t.size.rows });
    const back = setTimeout(() => {
      // The size it has by now: a page may have resized it meanwhile.
      if (t.size && this.ctx.terminals.get(s.id) === t && this.ctx.online(s.deviceId)) this.ctx.send(s.deviceId, { type: 'resize', sessionId: s.id, ...t.size });
    }, REPAINT_BACK_MS);
    back.unref?.();
  }

  /** The session a page opens: its screen (a bounded tail), its latest messages and their steps. */
  private show(link: BrowserLink, view: View, s: SessionInfo, what: { screen: boolean; chat: boolean }): void {
    if (what.screen) this.snapshot(link, s);
    if (what.chat) {
      const messages = this.ctx.store.chat.messagesAfter(s.id, 0, REPLAY_MESSAGES);
      link.send({ type: 'messages', sessionId: s.id, messages, replace: true });
      link.send({ type: 'steps', sessionId: s.id, steps: this.ctx.store.chat.stepLines(s.id, messages[0]?.seq ?? 0), replace: true });
      link.send({ type: 'summary', sessionId: s.id, summary: this.summaryFor(s.id) });
      view.seq = messages.at(-1)?.seq ?? 0;
    }
    view.missed = false;
  }

  message(link: BrowserLink, message: BrowserMessage): void {
    const view = this.views.get(link);
    if (!view) return;
    switch (message.type) {
      case 'subscribe': {
        const s = message.sessionId ? this.ctx.sessions.get(message.sessionId) : undefined;
        const same = !!s && view.sessionId === s.id;
        view.sessionId = s ? s.id : null;
        // Already showing it, and kept up to date: nothing to replay.
        if (s && !view.away && !(same && !view.lagging)) {
          view.lagging = false;
          this.show(link, view, s, { screen: true, chat: true });
        }
        return;
      }
      case 'away': {
        if (message.away === view.away) return;
        view.away = message.away;
        if (view.away) return;
        // Back: the state as it is now; its session only as far as it changed meanwhile.
        view.current = false;
        this.ctx.changes.part('devices');
        link.send({ type: 'work', work: this.work() });
        const s = view.sessionId ? this.ctx.sessions.get(view.sessionId) : undefined;
        if (s) this.show(link, view, s, { screen: view.missed || view.lagging, chat: this.ctx.store.chat.lastSeq(s.id) !== view.seq });
        view.lagging = false;
        return;
      }
      case 'input': {
        // Keystrokes go straight to the worker, ahead of anything else.
        const s = this.ctx.sessions.get(message.sessionId);
        if (s && s.status === 'running' && !s.external) {
          this.ctx.send(s.deviceId, { type: 'input', sessionId: s.id, data: message.data });
          for (const listener of this.onTyped) listener(s.id);
        }
        return;
      }
      case 'resize': {
        const s = this.ctx.sessions.get(message.sessionId);
        if (!s || s.external || !this.ctx.online(s.deviceId)) return;
        const size = { cols: Math.min(message.cols, 500), rows: Math.min(message.rows, 200) };
        const t = this.ctx.terminal(s.id);
        const first = !t.size;
        t.size = size;
        // Running since before the manager started: it may have this very size already, and would
        // draw nothing for it, while the page was shown a tail drawn for a size nobody knew.
        if (first && s.status === 'running' && size.cols >= 3) {
          t.repaintAt = 0;
          return this.repaint(s, t);
        }
        this.ctx.send(s.deviceId, { type: 'resize', sessionId: s.id, ...size });
        return;
      }
    }
  }

  close(): void {
    clearTimeout(this.timer);
    clearInterval(this.drainTimer);
  }
}
