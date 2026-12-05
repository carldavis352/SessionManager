// Finds AI CLI sessions running on this machine that the worker did not start (a person's own
// terminal, an editor, another program's run) and reports them read-only: where they are, whether
// they are working, and their conversation. Nothing here types into, stops or changes them, except
// release() at the owner's explicit request. All of it is asynchronous and paced: one worker
// serves every terminal on its computer.
import type { ChatMessage, ProviderName, SessionHead, SessionInfo, WorkerMessage } from '../../shared/protocol/index.ts';
import { JsonlTail, confined, insideOrEqual, normPath, noteRan, promptTitle } from '../../shared/transcripts/index.ts';
import type { Tail } from '../../shared/transcripts/index.ts';
import { wholeChat } from '../chat.ts';
import { providers as defaultProviders } from '../cli/index.ts';
import type { Provider } from '../cli/index.ts';
import { realRoots } from '../files/roots.ts';
import { sameStart } from '../processes.ts';
import type { ProcessProbe } from '../processes.ts';
import { ChatLog, MAX_HISTORY } from '../sessions/chatlog.ts';
import { CodexFiles } from './codexfiles.ts';
import { ConfigDirs, agyCandidates, claudeCandidates, cliProcess, codexCandidates, grokCandidates } from './sources.ts';
import type { Candidate, CliProcess, SourceContext } from './sources.ts';

export interface DiscoveryOptions {
  deviceId: string;
  home: string;
  roots: string[];
  /** approved: only sessions inside approved folders are read. all: every session found. */
  scope: 'approved' | 'all';
  probe: ProcessProbe;
  /** Sessions this worker started itself; they are never reported as found. */
  managed: () => SessionInfo[];
  emit: (message: WorkerMessage) => void;
  providers?: Record<ProviderName, Provider>;
  /** The first scan, after start: later than the worker's other start-up work. */
  firstScanMs?: number;
  scanMs?: number;
  pollMs?: number;
  /** A found session's activity is told at most this often (an `activity` message, not the whole session). */
  activityMs?: number;
  /** How long an ended session stays listed so its outcome can still be read. */
  keepEndedMs?: number;
  /** The same, for background runs started by another program; shorter, as those come and go. */
  keepEndedBackgroundMs?: number;
  /** A background run is only listed once it has been going this long. */
  backgroundMinMs?: number;
  /** This app's data folder: headless Claude calls made from it are the manager's own. */
  ownDataDir?: string;
  /** Ends a process during a take over. Defaults to process.kill. */
  kill?: (pid: number, signal?: NodeJS.Signals) => void;
}

interface Found {
  info: SessionInfo;
  transcriptRoot?: string;
  tail?: Tail;
  log: ChatLog;
  endedAt?: number;
  /** The title came from the first prompt, which beats the CLI's generated name. */
  promptTitled?: boolean;
  /** Activity newer than the last told to the manager, and when it was last told. */
  activityUnsent?: boolean;
  activityAt: number;
  /** A poll in progress: polls of one conversation never overlap. */
  polling?: Promise<void>;
  /** When its process started, as first seen: a PID is only ever ended while it still says the same. */
  process?: { pid: number; started?: string; registry?: string };
}

/** What makes a found session worth sending again whole: everything but its last activity. */
const signature = (info: SessionInfo) => JSON.stringify({ ...info, lastActivityAt: undefined });

export class ExternalSessions {
  private options: DiscoveryOptions;
  private providers: Record<ProviderName, Provider>;
  private found = new Map<string, Found>();
  private codexProcesses = new Map<number, CliProcess>();
  private agyProcesses = new Map<number, CliProcess>();
  private codexFiles = new CodexFiles();
  private configDirs = new ConfigDirs();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private scanning?: Promise<void>;
  private pollingAll = false;

  constructor(options: DiscoveryOptions) {
    this.options = options;
    this.providers = options.providers ?? defaultProviders;
  }

  start(): void {
    const unref = <T extends ReturnType<typeof setTimeout>>(t: T) => { t.unref?.(); this.timers.push(t); return t; };
    unref(setTimeout(() => {
      void this.scan();
      unref(setInterval(() => void this.scan(), this.options.scanMs ?? 20_000));
    }, this.options.firstScanMs ?? 3_000));
    unref(setInterval(() => void this.poll(), this.options.pollMs ?? 2_000));
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  has(sessionId: string): boolean {
    return this.found.has(sessionId);
  }

  list(): SessionInfo[] {
    return [...this.found.values()].map(f => this.copy(f));
  }

  get(sessionId: string): SessionInfo | undefined {
    const f = this.found.get(sessionId);
    return f && this.copy(f);
  }

  /** How far each found session's conversation has got, for hello. */
  heads(): Record<string, SessionHead> {
    return Object.fromEntries([...this.found].map(([id, f]) => [id, { messages: f.log.seq, output: 0 }]));
  }

  /** After a reconnect: the messages the manager lacks of a found session. */
  resend(sessionId: string, messagesAfter = 0): void {
    const update = this.found.get(sessionId)?.log.since(messagesAfter);
    if (update) this.options.emit({ type: 'messages', sessionId, ...update });
  }

  /** All of a found session's conversation, read again from its CLI's own files; undefined when it is not one of these. */
  async wholeChat(sessionId: string): Promise<ChatMessage[] | undefined> {
    const f = this.found.get(sessionId);
    if (!f?.info.transcriptPath) return undefined;
    return wholeChat(this.providers[f.info.provider], this.options.home, {
      provider: f.info.provider, path: f.info.transcriptPath, providerSessionId: f.info.providerSessionId, root: f.transcriptRoot,
    }, true);
  }

  /**
   * Hands a found session over so the worker can reopen its conversation in a terminal it owns. If
   * it is still running in its own window it is closed there first, which the caller must have asked
   * for explicitly: two programs must not write to one conversation.
   */
  async release(sessionId: string, endOriginal: boolean): Promise<SessionInfo> {
    const f = this.found.get(sessionId);
    if (!f) throw new Error('Unknown session');
    if (f.info.external?.background) {
      throw new Error('This is a background run another program started. It can be watched, but taking it over would break that run.');
    }
    if (!f.info.providerSessionId) throw new Error('This session has no saved conversation to resume yet.');
    if (f.info.status === 'running') {
      if (!endOriginal) throw new Error('This session is still open in its own window. Taking it over closes it there first.');
      await this.end(f);
    }
    await this.pollOne(f);
    this.found.delete(sessionId);
    this.options.emit({ type: 'gone', sessionId });
    return this.copy(f);
  }

  private async end(f: Found): Promise<void> {
    const pid = f.info.pid;
    const isCli = cliProcess[f.info.provider];
    const noted = f.process?.pid === pid ? f.process : undefined;
    const named = async () => !!pid && isCli.test((await this.options.probe.names()).get(pid) ?? '');
    // Only ever end a process that is still that CLI, started when the one found was (and, for
    // Claude, when its own registry says it started): a PID can be reused by something else, even by
    // another run of the same CLI.
    const alive = async () => {
      if (!(await named())) return false;
      const now = await this.options.probe.startTime(pid!);
      return sameStart(noted?.started, now) && (!noted?.registry || sameStart(noted.registry, now, 5_000));
    };
    if (!pid || !(await named())) return;
    if (!(await alive())) throw new Error('Its process could not be confirmed to be the session found, so nothing was closed. Close it in its own window first.');
    const kill = this.options.kill ?? ((p, signal) => { process.kill(p, signal); });
    kill(pid);
    for (let waited = 0; waited < 5_000; waited += 250) {
      await new Promise(resolve => setTimeout(resolve, 250));
      if (!(await alive())) return;
    }
    if (process.platform !== 'win32') {
      kill(pid, 'SIGKILL');
      await new Promise(resolve => setTimeout(resolve, 500));
      if (!(await alive())) return;
    }
    throw new Error('Could not close the session in its original window.');
  }

  /** Notes when a found session's process started, the first time it is known (the probe may pace itself). */
  private async noteStart(f: Found, pid: number, known?: string, registry?: string): Promise<void> {
    if (f.process?.pid === pid && f.process.started) return;
    const started = known ?? (await this.options.probe.details([pid]).catch(() => undefined))?.get(pid)?.started ?? undefined;
    f.process = { pid, ...(started ? { started } : {}), ...(registry ? { registry } : {}) };
  }

  /** Looks for sessions; resolves when done. A scan already running is waited for, not repeated. */
  scan(): Promise<void> {
    this.scanning ??= this.scanOnce().finally(() => { this.scanning = undefined; });
    return this.scanning;
  }

  private async scanOnce(): Promise<void> {
    try {
      const names = await this.options.probe.names();
      const managed = this.options.managed();
      const managedIds = new Set(managed.flatMap(s => (s.providerSessionId ? [s.providerSessionId] : [])));
      const managedPids = new Set(managed.flatMap(s => (s.pid ? [s.pid] : [])));
      const managedTranscripts = new Set(managed.flatMap(s => (s.transcriptPath ? [s.transcriptPath] : [])));
      const ctx: SourceContext = {
        home: this.options.home, probe: this.options.probe, names, managedPids,
        ownDataDir: this.options.ownDataDir, backgroundMinMs: this.options.backgroundMinMs ?? 30_000,
      };
      const candidates = [
        ...await claudeCandidates(ctx, await this.configDirs.of(ctx)),
        ...await grokCandidates(ctx),
        ...await codexCandidates(ctx, this.codexProcesses, this.codexFiles, this.providers.codex.transcriptRoot(this.options.home), managedTranscripts),
        ...await agyCandidates(ctx, this.agyProcesses, managedIds),
      ].filter(c => !managedPids.has(c.pid) && !(c.providerSessionId && managedIds.has(c.providerSessionId)))
        // The worker's own one-off runs are made from its data folder: never show those.
        .filter(c => !(this.options.ownDataDir && c.cwd && normPath(c.cwd) === normPath(this.options.ownDataDir)));
      // The approved folders as set and as they really are: a CLI reports its folder in long form
      // where the owner may have set a short (8.3) one, a mapped drive or a link.
      const roots = [...this.options.roots, ...await realRoots(this.options.roots)];
      await this.reconcile(candidates.filter(c => this.inScope(c.cwd, roots)));
    } catch {
      // A failed scan (process list unavailable, say) keeps the previous picture.
    }
  }

  private inScope(cwd: string | undefined, roots: string[]): boolean {
    if (this.options.scope === 'all') return true;
    return !!cwd && roots.some(root => insideOrEqual(root, cwd));
  }

  private async reconcile(candidates: Candidate[]): Promise<void> {
    const now = Date.now();
    const seen = new Set<string>();
    for (const c of candidates) {
      const id = `ext-${c.provider}-${c.key}`;
      seen.add(id);
      let f = this.found.get(id);
      const isNew = !f;
      if (!f) {
        f = {
          log: new ChatLog(), activityAt: 0,
          info: {
            id, deviceId: this.options.deviceId, provider: c.provider, cwd: c.cwd ?? '', status: 'running',
            createdAt: c.startedAt ?? new Date(now).toISOString(), startedBy: 'outside the app', external: { match: c.match },
          },
        };
        this.found.set(id, f);
      }
      const before = isNew ? '' : signature(f.info);
      const sameConversation = f.info.providerSessionId === c.providerSessionId;
      f.endedAt = undefined;
      Object.assign(f.info, { status: 'running', pid: c.pid, cwd: c.cwd ?? f.info.cwd, providerSessionId: c.providerSessionId });
      await this.noteStart(f, c.pid, c.processStarted, c.registryStarted);
      delete f.info.exitCode;
      f.info.external = {
        match: c.match,
        ...(c.busy === undefined ? {} : { busy: c.busy }),
        ...(c.source ? { source: c.source } : {}),
        ...(c.background ? { background: true } : {}),
      };
      f.transcriptRoot = c.transcriptRoot;
      const transcript = await this.transcriptOf(f, c, sameConversation);
      const opened = !!transcript && transcript !== f.info.transcriptPath ? await this.open(f, transcript) : undefined;
      if (!f.info.title) f.info.title = c.name;
      if (signature(f.info) !== before) this.announce(f);
      // After the announcement: the manager ignores messages for a session it has not heard of.
      if (opened) this.options.emit({ type: 'messages', sessionId: f.info.id, ...opened });
    }
    for (const [id, f] of this.found) {
      if (seen.has(id)) continue;
      if (f.info.status === 'running') {
        await this.pollOne(f);
        f.info.status = 'exited';
        delete f.info.pid;
        if (f.info.external) delete f.info.external.busy;
        f.endedAt = now;
        this.announce(f);
      } else if (now - (f.endedAt ?? 0) > (f.info.external?.background
        ? this.options.keepEndedBackgroundMs ?? 10 * 60_000
        : this.options.keepEndedMs ?? 2 * 3600_000)) {
        this.found.delete(id);
        this.options.emit({ type: 'gone', sessionId: id });
      }
    }
  }

  /** Where a candidate's conversation is: as its source says, as found before, or looked for now. */
  private async transcriptOf(f: Found, c: Candidate, sameConversation: boolean): Promise<string | undefined> {
    if (c.transcriptPath) return c.transcriptPath;
    if (sameConversation && f.info.transcriptPath) return f.info.transcriptPath;
    try {
      if (c.findTranscript) return await c.findTranscript();
      if (!c.providerSessionId) return undefined;
      return (await this.providers[c.provider].findTranscript({
        home: this.options.home, cwd: c.cwd ?? '', providerSessionId: c.providerSessionId, since: 0, claimed: new Set(), claimedIds: new Set(),
      }))?.path;
    } catch {
      return undefined;
    }
  }

  /** Loads the latest of the conversation. Returns what to send, or undefined when it cannot be read yet (the next scan retries). */
  private async open(f: Found, path: string) {
    const provider = this.providers[f.info.provider];
    try {
      const root = f.transcriptRoot ?? provider.transcriptRoot(this.options.home);
      const tail = provider.tail && f.info.providerSessionId
        ? provider.tail({ path, providerSessionId: f.info.providerSessionId }, this.options.home)
        : new JsonlTail(path, provider.parse, { validate: async () => { await confined(root, path); } });
      const first = await tail.poll(MAX_HISTORY);
      const update = f.log.open(first);
      noteRan(f.info, first.ran);
      f.tail = tail;
      f.info.transcriptPath = path;
      this.retitle(f);
      return update;
    } catch {
      return undefined;
    }
  }

  /** Picks up new conversation messages for every running found session. */
  async poll(): Promise<void> {
    if (this.pollingAll) return;
    this.pollingAll = true;
    try {
      for (const f of [...this.found.values()]) if (f.info.status === 'running') await this.pollOne(f);
    } finally {
      this.pollingAll = false;
    }
  }

  private pollOne(f: Found): Promise<void> {
    f.polling ??= this.pollNow(f).finally(() => { f.polling = undefined; });
    return f.polling;
  }

  private async pollNow(f: Found): Promise<void> {
    const tail = f.tail;
    if (!tail) return;
    let batch: Awaited<ReturnType<Tail['poll']>>;
    try { batch = await tail.poll(); } catch { return; }
    // The conversation was replaced while this was read: what was read belongs to the old one.
    if (f.tail !== tail) return;
    // A change of model or effort is news like a new title.
    let changed = noteRan(f.info, batch.ran);
    const update = f.log.add(batch);
    if (update) {
      this.options.emit({ type: 'messages', sessionId: f.info.id, ...update });
      if (batch.messages.length) changed = this.retitle(f) || changed;
    }
    if (batch.bytes) {
      f.info.lastActivityAt = new Date().toISOString();
      f.activityUnsent = true;
    }
    if (changed) this.announce(f);
    else if (f.activityUnsent && Date.now() - f.activityAt >= (this.options.activityMs ?? 10_000)) this.activity(f);
  }

  /** Uses the first readable prompt as the title once there is one. Returns true if it changed. */
  private retitle(f: Found): boolean {
    if (f.promptTitled) return false;
    for (const m of f.log.history) {
      if (m.role !== 'user') continue;
      const title = promptTitle(m.text);
      if (!title) continue;
      f.promptTitled = true;
      if (f.info.title === title) return false;
      f.info.title = title;
      return true;
    }
    return false;
  }

  private copy(f: Found): SessionInfo {
    return { ...f.info, external: f.info.external && { ...f.info.external } };
  }

  /** The whole session, for a real change; it carries its last activity too. */
  private announce(f: Found): void {
    f.activityAt = Date.now();
    f.activityUnsent = false;
    this.options.emit({ type: 'session', session: this.copy(f) });
  }

  /** Only that it was active, and when. */
  private activity(f: Found): void {
    f.activityAt = Date.now();
    f.activityUnsent = false;
    const busy = f.info.external?.busy;
    this.options.emit({ type: 'activity', sessionId: f.info.id, at: f.info.lastActivityAt!, ...(busy === undefined ? {} : { busy }) });
  }
}
