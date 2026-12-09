// Starting a session's CLI in a terminal and wiring its output and exit. The output path is kept
// small: append to the buffer, mark when it last wrote, and batch. Activity goes to the manager as
// a small message at most every ACTIVITY_MS per session, never as the whole session.
import type { ProviderName, WorkerMessage } from '../../shared/protocol/index.ts';
import { isTerminal } from '../../shared/protocol/index.ts';
import type { Provider, SessionTools } from '../cli/types.ts';
import { runningChoice, sessionEnv, withTools } from './launch.ts';
import type { Live } from './live.ts';
import { RemoteUrlWatch, withoutRemoteControl } from './remote.ts';
import type { SpawnPty } from './pty.ts';
import { resolveCommand } from './shim.ts';

/** Activity is sent at most this often per session. */
export const ACTIVITY_MS = 10_000;
/** Output this soon after a resize is the CLI repainting, not working. */
export const REPAINT_MS = 1_500;
/** A CLI that refuses an option quits at once; a quit later than this is something else. */
export const REFUSED_WITHIN_MS = 20_000;

export interface RunnerOptions {
  providers: Record<ProviderName, Provider>;
  spawn: SpawnPty;
  emit: (message: WorkerMessage) => void;
  /** The session tools a session is given: none unless the owner gave it them. */
  sessionTools?: (sessionId: string) => SessionTools | undefined;
  /** Where a session's documents go (SM_DOCS), for an AI session. */
  docsOf?: (sessionId: string) => string | undefined;
  readyQuietMs?: number;
  readyMaxMs?: number;
  activityMs?: number;
  /** The session's info changed (a start or an exit): keep it and tell the manager. */
  changed: (live: Live) => void;
  /** The CLI started (again): follow its conversation and its documents. */
  started: (live: Live) => void;
  /** The CLI ended on its own: read the last of its conversation and documents. */
  ended: (live: Live) => void;
}

export class Runner {
  private options: RunnerOptions;

  constructor(options: RunnerOptions) {
    this.options = options;
  }

  /** Starts `cliPath` with `args` (before the session tools are added) in the session's terminal. */
  async run(live: Live, cliPath: string, args: string[]): Promise<void> {
    const provider = this.options.providers[live.info.provider];
    const tools = isTerminal(live.info.provider) ? undefined : this.options.sessionTools?.(live.info.id);
    const command = await resolveCommand(cliPath, withTools(provider, args, tools, live.info.id));
    const env = sessionEnv(provider, isTerminal(live.info.provider) ? {} : runningChoice(live.info), live.info.id, isTerminal(live.info.provider) ? undefined : this.options.docsOf?.(live.info.id));
    const pty = this.options.spawn(command.file, command.line ?? command.args, { cwd: live.info.cwd, cols: live.cols, rows: live.rows, env });
    live.pty = pty;
    live.info.pid = pty.pid;
    live.info.lastActivityAt = new Date().toISOString();

    let markReady: () => void = () => {};
    live.ready = new Promise(resolve => { markReady = resolve; });
    const quietMs = this.options.readyQuietMs ?? 1_200;
    const activityMs = this.options.activityMs ?? ACTIVITY_MS;
    let quietTimer: ReturnType<typeof setTimeout> | undefined;
    const maxTimer = setTimeout(() => markReady(), this.options.readyMaxMs ?? 15_000);
    // The start of what this run says, for a CLI that quits over the folders it was given.
    let said = '';
    // Where it can be followed with Remote Control: a new address each run, read as it starts.
    delete live.info.remoteUrl;
    // Asked of Claude again: whether it refuses it this time is found out anew.
    if (args.includes('--remote-control')) delete live.info.remoteRefused;
    const remote = live.info.remoteControl && !isTerminal(live.info.provider) ? new RemoteUrlWatch() : undefined;
    const startedAt = Date.now();

    pty.onData(data => {
      if (live.pty !== pty) return;
      if (said.length < 16_384) said += data;
      const now = Date.now();
      live.outputAt = now;
      clearTimeout(quietTimer);
      quietTimer = setTimeout(() => { clearTimeout(maxTimer); markReady(); }, quietMs);
      live.out.write(data);
      const url = remote?.feed(data);
      if (url) {
        live.info.remoteUrl = url;
        this.options.changed(live);
      }
      if (now - live.activitySent >= activityMs && now >= live.repaintUntil) {
        live.activitySent = now;
        live.info.lastActivityAt = new Date(now).toISOString();
        this.options.emit({ type: 'activity', sessionId: live.info.id, at: live.info.lastActivityAt });
      }
    });
    pty.onExit(({ exitCode }) => {
      clearTimeout(quietTimer);
      clearTimeout(maxTimer);
      markReady();
      if (live.pty !== pty) return;
      // A Claude Code without Remote Control quits over the option as it starts: started again without
      // it, the session keeping it for later (and saying it was refused). Only then: a crash later on,
      // after its conversation happened to quote that error, is not taken for it.
      const quick = Date.now() - startedAt < REFUSED_WITHIN_MS;
      const noRemote = quick && exitCode !== 0 && live.info.status === 'running' ? withoutRemoteControl(said, args) : undefined;
      if (noRemote) {
        live.out.write('\r\n(This Claude Code has no Remote Control, so it was started again without it. Update Claude Code on this computer to have it.)\r\n');
        live.out.flush();
        live.pty = undefined;
        live.info.remoteRefused = true;
        void this.run(live, cliPath, noRemote).catch(e => this.failed(live, e));
        return;
      }
      // Started again once without the folders it would not take (its Docs folder, other repositories).
      const without = exitCode !== 0 && live.info.status === 'running' ? provider.withoutDirs?.(said, args) : undefined;
      if (without) {
        live.out.write('\r\n(It is read-only in this folder, so it would not take extra folders to write in. Started again without them.)\r\n');
        live.out.flush();
        live.pty = undefined;
        void this.run(live, cliPath, without).catch(e => this.failed(live, e));
        return;
      }
      live.out.flush();
      live.pty = undefined;
      if (live.info.status === 'running') live.info.status = 'exited';
      live.info.exitCode = exitCode;
      delete live.info.pid;
      this.options.ended(live);
      this.options.changed(live);
    });
    this.options.changed(live);
    this.options.started(live);
  }

  /** A restart that could not start: the session is left exited, with why on its terminal. */
  failed(live: Live, e: unknown): void {
    live.out.write(`\r\n(${(e as Error).message})\r\n`);
    live.out.flush();
    live.info.status = 'exited';
    delete live.info.pid;
    this.options.changed(live);
  }
}
