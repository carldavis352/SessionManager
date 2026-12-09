// The sessions this worker runs: AI CLIs and terminals in PTYs it owns. Starts, stops and resumes
// them (after a worker restart too), streams them, and keeps the list (the store debounces writes).
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChatMessage, CliInfo, DocFile, SkillFile, PromptSource, ProviderName, RemoteControl, SessionHead, SessionInfo, StartRequest, WorkerMessage } from '../../shared/protocol/index.ts';
import { isAppSessionId, isTerminal } from '../../shared/protocol/index.ts';
import { promptTitle } from '../../shared/transcripts/index.ts';
import { wholeChat } from '../chat.ts';
import { providers as defaultProviders } from '../cli/index.ts';
import type { Provider, SessionTools } from '../cli/types.ts';
import { approvedFolder, isLocalPath } from '../files/roots.ts';
import { docsPath, readDoc, removeDocs } from '../files/docs.ts';
import { dropSkillFiles, placeSkillFiles } from '../files/skillfiles.ts';
import { saveUpload } from '../files/uploads.ts';
import type { UploadKind } from '../files/uploads.ts';
import { MAX_SESSIONS, adoptable } from './adopt.ts';
import type { ChatUpdate } from './chatlog.ts';
import { scanDocs, watchDocs } from './docswatch.ts';
import { forkConversation, runCli as defaultRunCli } from './fork.ts';
import type { ForkRequest, RunCli } from './fork.ts';
import { MAX_PROMPT, NO_TERMINALS, checkConversationId, chooseModel, restartArgs, startArgs } from './launch.ts';
import { remoteControlOf } from './remote.ts';
import { blank } from './live.ts';
import type { Live } from './live.ts';
import { checkPromptSource, promptText, promptTiming, typePrompt } from './prompt.ts';
import type { SpawnPty } from './pty.ts';
import { REPAINT_MS, Runner } from './runner.ts';
import { TranscriptFollower } from './transcript.ts';

/** save keeps the list; it may write it later (debounced). */
export interface SessionStore { load(): Promise<SessionInfo[]>; save(sessions: SessionInfo[]): void }

export interface SessionManagerOptions {
  deviceId: string;
  roots: string[];
  clis: CliInfo[];
  home: string;
  /** Where pictures and files from the dashboard are saved; the home's Downloads unless given. */
  uploadFolder?: string;
  /** Where each AI session gets a folder for documents for the owner; none without it. */
  docsRoot?: string;
  docsPollMs?: number;
  spawn: SpawnPty;
  store: SessionStore;
  /** Sends to the manager when connected; dropped otherwise (the manager asks again after reconnecting). */
  emit: (message: WorkerMessage) => void;
  providers?: Record<ProviderName, Provider>;
  transcriptPollMs?: number;
  transcriptFindMs?: number;
  transcriptFindMaxMs?: number;
  outputFlushMs?: number;
  readyQuietMs?: number;
  readyMaxMs?: number;
  typedMsPerChar?: number;
  enterAgainMs?: number;
  activityMs?: number;
  runCli?: RunCli;
  sessionTools?: (sessionId: string) => SessionTools | undefined;
}

export class SessionManager {
  private sessions = new Map<string, Live>();
  private options: SessionManagerOptions;
  private providers: Record<ProviderName, Provider>;
  private follower: TranscriptFollower;
  private runner: Runner;

  constructor(options: SessionManagerOptions) {
    this.options = options;
    this.providers = options.providers ?? defaultProviders;
    this.follower = new TranscriptFollower({
      providers: this.providers,
      home: options.home,
      sessions: () => this.sessions.values(),
      messages: (live, update) => this.sendMessages(live, update),
      changed: (live, save) => this.changed(live, save),
      findMs: options.transcriptFindMs ?? options.transcriptPollMs,
      findMaxMs: options.transcriptFindMaxMs,
      pollMs: options.transcriptPollMs,
    });
    this.runner = new Runner({
      providers: this.providers,
      spawn: options.spawn,
      emit: options.emit,
      sessionTools: options.sessionTools,
      docsOf: id => { try { return options.docsRoot ? docsPath(options.docsRoot, id) : undefined; } catch { return undefined; } },
      readyQuietMs: options.readyQuietMs,
      readyMaxMs: options.readyMaxMs,
      activityMs: options.activityMs,
      changed: live => this.changed(live, true),
      started: live => {
        this.follower.watch(live);
        watchDocs(options.docsRoot, live, options.docsPollMs ?? 5_000, () => this.changed(live, false));
      },
      ended: live => this.settle(live),
    });
  }

  /** Loads saved sessions. Anything that was running died with the previous worker process. */
  async restore(): Promise<void> {
    for (const saved of await this.options.store.load()) {
      const info: SessionInfo = { ...saved, deviceId: this.options.deviceId };
      if (info.status === 'running') {
        info.status = 'interrupted';
        delete info.pid;
      }
      const live = this.blank(info);
      this.sessions.set(info.id, live);
      if (info.transcriptPath && !isTerminal(info.provider)) await this.follower.open(live, info.transcriptPath, false);
      await scanDocs(this.options.docsRoot, live);
    }
    this.persist();
  }

  list(): SessionInfo[] {
    return [...this.sessions.values()].map(l => ({ ...l.info }));
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /** CLIs installed after the worker started become usable without a restart. */
  updateClis(clis: CliInfo[]): void {
    this.options.clis = clis;
  }

  /** How far each session's streams have got, for hello: the manager asks for what it lacks. */
  heads(): Record<string, SessionHead> {
    return Object.fromEntries([...this.sessions.values()].map(l => [l.info.id, { messages: l.log.seq, output: l.out.end }]));
  }

  /** What a manager that reconnected lacks of a session: messages after a count, and a fresh snapshot. */
  resend(sessionId: string, messagesAfter?: number, snapshot = false): void {
    const live = this.sessions.get(sessionId);
    if (!live) return;
    if (messagesAfter !== undefined) {
      const update = live.log.since(messagesAfter);
      if (update) this.sendMessages(live, update);
    }
    if (snapshot) this.redraw(sessionId);
  }

  /** A bounded snapshot of a session's terminal (for a link that dropped output it could not send). */
  snapshot(sessionId: string): { data: string; end: number } | undefined {
    const live = this.sessions.get(sessionId);
    return live && { data: live.out.snapshotNow(), end: live.out.end };
  }

  /** Throws for the reasons start() would refuse, without starting anything. */
  async check(request: Pick<StartRequest, 'provider' | 'cwd' | 'resume'>): Promise<string> {
    const terminal = isTerminal(request.provider);
    if (!this.providers[request.provider] || !this.options.clis.some(c => c.provider === request.provider)) {
      throw new Error(terminal ? NO_TERMINALS : `${request.provider} is not installed on this device`);
    }
    if (request.resume) checkConversationId(request.provider, request.resume);
    if (request.resume && [...this.sessions.values()].some(l => l.pty && l.info.providerSessionId === request.resume)) {
      throw new Error('That conversation is already open in the app.');
    }
    // A command line can go anywhere its account can, so it is not tied to an approved folder; that
    // is why a device has to switch terminals on.
    return terminal ? this.options.home : approvedFolder(this.options.roots, request.cwd);
  }

  /** `given`: the id the manager chose for it (to have made its session tools' token first); else a new one. */
  async start(request: StartRequest, given?: string): Promise<SessionInfo> {
    if (given !== undefined && (!isAppSessionId(given) || this.sessions.has(given))) throw new Error('That session id is not one a new session can have');
    const cwd = await this.check(request);
    const provider = this.providers[request.provider];
    const cli = this.options.clis.find(c => c.provider === request.provider)!;
    if (request.prompt && request.prompt.length > MAX_PROMPT) throw new Error('Prompt is too long');
    const terminal = isTerminal(request.provider);
    // Text only (prompt.ts), and from a tool never a shell command.
    const asked = request.prompt ? promptText(request.prompt) : undefined;
    if (asked && !terminal) checkPromptSource(asked, request.source ?? 'tool');
    const id = given ?? randomUUID();
    const { home, roots, docsRoot } = this.options;
    const { dirs, choice, remoteControl, plan, args, firstPrompt, promptViaArgs } = await startArgs(request, cwd, asked, id, { provider, cli, home, roots, docsRoot });
    const info: SessionInfo = {
      id,
      deviceId: this.options.deviceId,
      provider: request.provider,
      providerSessionId: plan.providerSessionId,
      cwd,
      ...(dirs.length ? { dirs } : {}),
      ...choice,
      ...(remoteControl ? { remoteControl } : {}),
      // A resumed conversation is titled from its own first prompt once it is read.
      title: terminal ? `Terminal: ${plan.providerSessionId ?? 'PowerShell'}` : asked && !request.resume ? promptTitle(asked) : undefined,
      status: 'running',
      createdAt: new Date().toISOString(),
      startedBy: request.startedBy,
    };
    const live = this.blank(info, request.cols, request.rows);
    this.sessions.set(id, live);
    try {
      await this.runner.run(live, cli.path, args);
    } catch (e) {
      this.sessions.delete(id);
      this.persist();
      throw e;
    }
    if (!promptViaArgs && firstPrompt) void this.prompt(id, firstPrompt, { whenFree: true, source: request.source }).catch(() => {});
    return { ...info };
  }

  /**
   * A skill's files for a session (skillfiles.ts): one this worker runs (an AI session), or one the
   * manager is about to start with this id.
   */
  async skillFiles(sessionId: string, skillId: string, hash: string, files?: SkillFile[]): Promise<{ folder?: string; missing?: true }> {
    const live = this.sessions.get(sessionId);
    if (live && isTerminal(live.info.provider)) throw new Error('A terminal has no skills');
    if (!this.options.docsRoot) throw new Error('This device keeps no folders for its sessions');
    return placeSkillFiles(this.options.docsRoot, sessionId, skillId, hash, files);
  }

  /** The skills' files put for a session that then did not start: removed (and its folder, if nothing else is in it). */
  async dropUnstarted(sessionId: string): Promise<void> {
    if (this.sessions.has(sessionId) || !this.options.docsRoot) return;
    await dropSkillFiles(this.options.docsRoot, sessionId);
  }

  /** One of a session's documents, read for the page. */
  async readDoc(sessionId: string, path: unknown): Promise<DocFile> {
    const live = this.require(sessionId);
    if (!this.options.docsRoot || isTerminal(live.info.provider)) throw new Error('This session has no documents');
    return readDoc(this.options.docsRoot, live.info.id, path);
  }

  /** All of a session's conversation, read again from its CLI's own files; undefined when it has none. */
  async wholeChat(sessionId: string): Promise<ChatMessage[] | undefined> {
    const info = this.sessions.get(sessionId)?.info;
    if (!info?.transcriptPath || isTerminal(info.provider)) return undefined;
    return wholeChat(this.providers[info.provider], this.options.home, { provider: info.provider, path: info.transcriptPath, providerSessionId: info.providerSessionId }, true);
  }

  /** Keystrokes go straight to the terminal, never queued behind output or other work. */
  input(sessionId: string, data: string): void {
    this.sessions.get(sessionId)?.pty?.write(data);
  }

  /**
   * Types a prompt (text only) and presses Enter once the CLI has settled (see prompt.ts). source:
   * who it is from; without one it is from a tool, which may not start a shell command with "!".
   */
  async prompt(sessionId: string, raw: string, options: { whenFree?: boolean; source?: PromptSource } = {}): Promise<void> {
    const live = this.require(sessionId);
    const text = promptText(raw);
    if (!text.trim()) throw new Error('Prompt is empty');
    if (text.length > MAX_PROMPT) throw new Error('Prompt is too long');
    if (!isTerminal(live.info.provider)) checkPromptSource(text, options.source ?? 'tool');
    if (!live.pty) throw new Error('Session is not running');
    await typePrompt(live, text, promptTiming(this.options), { whenFree: options.whenFree, source: options.source ?? 'tool' });
    if (!live.info.title) {
      live.info.title = promptTitle(text);
      this.changed(live, true);
    }
  }

  resize(sessionId: string, cols: number, rows: number): void {
    const live = this.sessions.get(sessionId);
    if (!live || !(cols > 1 && rows > 1)) return;
    const next = { cols: Math.min(cols, 500), rows: Math.min(rows, 200) };
    if (next.cols === live.cols && next.rows === live.rows) return;
    live.cols = next.cols;
    live.rows = next.rows;
    live.repaintUntil = Date.now() + REPAINT_MS;
    live.pty?.resize(live.cols, live.rows);
  }

  /** A fresh snapshot for a new viewer: the bounded tail of the terminal, without making the CLI repaint. */
  redraw(sessionId: string): void {
    const live = this.sessions.get(sessionId);
    if (!live) return;
    this.options.emit({ type: 'snapshot', sessionId, data: live.out.snapshotNow(), end: live.out.end });
  }

  /** A new Claude conversation holding `from` up to `at` (see fork.ts); returns its ID. */
  async fork(request: ForkRequest): Promise<string> {
    if (typeof request.cwd !== 'string') throw new Error('Folder is required');
    const cwd = await this.check({ provider: 'claude', cwd: request.cwd });
    const cli = this.options.clis.find(c => c.provider === 'claude')!;
    return forkConversation(request, cli.path, cwd, this.options.runCli ?? defaultRunCli, this.providers.claude, this.options.home);
  }

  stop(sessionId: string): SessionInfo {
    const live = this.require(sessionId);
    const pty = live.pty;
    if (pty) {
      // Detach first: on Windows the exit event can arrive late or never.
      live.out.flush();
      live.pty = undefined;
      this.settle(live);
      try { pty.kill(); } catch { /* gone already */ }
    }
    live.info.status = 'stopped';
    delete live.info.pid;
    this.changed(live, true);
    return { ...live.info };
  }

  /** Starts a session again. `known`: the manager's record of one this worker lost (adopt.ts). */
  /** choice: the owner's new model and effort, from now on. remote: Remote Control from now on (null: off; absent: as it was). */
  async resume(sessionId: string, known?: SessionInfo, choice?: { model?: string; effort?: string }, remote?: RemoteControl | null): Promise<SessionInfo> {
    let adopted = false;
    if (!this.sessions.has(sessionId) && known?.id === sessionId) {
      if (this.sessions.size >= MAX_SESSIONS) throw new Error('This device keeps too many sessions to take another back.');
      const info = await adoptable(known, this.providers, this.options.home, this.options.deviceId);
      // Another resume may have taken it back meanwhile.
      if (!this.sessions.has(sessionId)) {
        this.sessions.set(sessionId, this.blank(info));
        adopted = true;
      }
    }
    const live = this.require(sessionId);
    if (live.pty || live.starting) throw new Error('Session is already running');
    if (choice && !isTerminal(live.info.provider)) chooseModel(live.info, choice);
    if (remote !== undefined && !isTerminal(live.info.provider)) {
      const on = remote ? remoteControlOf(remote) : undefined;
      if (on) live.info.remoteControl = on; else delete live.info.remoteControl;
    }
    live.starting = true;
    try {
      return await this.restart(live);
    } catch (e) {
      // One taken back that could not start is not kept: the manager still has it.
      if (adopted && this.sessions.get(sessionId) === live && !live.pty) {
        this.dispose(live);
        this.sessions.delete(sessionId);
        this.persist();
      }
      throw e;
    } finally {
      live.starting = false;
    }
  }

  private async restart(live: Live): Promise<SessionInfo> {
    const provider = this.providers[live.info.provider];
    const cli = this.options.clis.find(c => c.provider === live.info.provider);
    const terminal = isTerminal(live.info.provider);
    if (!provider || !cli) throw new Error(terminal ? NO_TERMINALS : `${live.info.provider} is not installed on this device`);
    const kept = live.info.transcriptPath;
    if (kept && !(isLocalPath(kept) && (await stat(kept).then(() => true, () => false)))) {
      delete live.info.transcriptPath;
      live.tail = undefined;
    }
    const { home, roots, docsRoot } = this.options;
    const args = await restartArgs(live.info, { provider, cli, home, roots, docsRoot });
    live.info.status = 'running';
    delete live.info.exitCode;
    await this.runner.run(live, cli.path, args);
    return { ...live.info };
  }

  /** Saves a picture or file from the dashboard where the session's AI can read it, and returns where. */
  async addUpload(sessionId: string, name: string, base64: string, kind: UploadKind = 'picture', folder?: string): Promise<string> {
    const live = this.require(sessionId);
    if (isTerminal(live.info.provider)) throw new Error(`${kind === 'picture' ? 'Pictures' : 'Files'} can only be given to an AI session`);
    return saveUpload(folder ?? this.options.uploadFolder ?? join(this.options.home, 'Downloads'), name, Buffer.from(base64, 'base64'), kind);
  }

  async forget(sessionId: string): Promise<void> {
    const live = this.require(sessionId);
    if (live.pty) throw new Error('Stop the session before removing it');
    this.dispose(live);
    this.sessions.delete(sessionId);
    this.persist();
    // Its documents go with it.
    if (this.options.docsRoot) await removeDocs(this.options.docsRoot, sessionId).catch(() => {});
  }

  /** Worker shutdown: sessions die with their terminals, so they are marked resumable. */
  shutdown(): void {
    for (const live of this.sessions.values()) {
      this.dispose(live);
      if (!live.pty) continue;
      const pty = live.pty;
      live.pty = undefined;
      live.info.status = 'interrupted';
      delete live.info.pid;
      try { pty.kill(); } catch { /* gone already */ }
    }
    this.persist();
  }

  /** After a CLI ended: one last read of its conversation and documents, then stop following them. */
  private settle(live: Live): void {
    live.stopWatch?.();
    live.stopWatch = undefined;
    clearTimeout(live.docsTimer);
    void this.follower.poll(live);
    void scanDocs(this.options.docsRoot, live).then(changed => { if (changed) this.changed(live, true); });
  }

  private dispose(live: Live): void {
    live.stopWatch?.();
    live.stopWatch = undefined;
    clearTimeout(live.docsTimer);
    live.out.dispose();
  }

  private blank(info: SessionInfo, cols?: number, rows?: number): Live {
    return blank(info, (l, data, end, snap) => this.options.emit({ type: snap ? 'snapshot' : 'output', sessionId: l.info.id, data, end }), this.options.outputFlushMs, cols, rows);
  }

  private require(sessionId: string): Live {
    const live = this.sessions.get(sessionId);
    if (!live) throw new Error('Unknown session');
    return live;
  }

  private sendMessages(live: Live, update: ChatUpdate): void {
    this.options.emit({ type: 'messages', sessionId: live.info.id, ...update });
  }

  private changed(live: Live, save: boolean): void {
    if (save) this.persist();
    this.options.emit({ type: 'session', session: { ...live.info } });
  }

  private persist(): void {
    this.options.store.save(this.list());
  }
}
