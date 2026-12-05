// Where sessions started outside the app are found, one CLI at a time. Claude and Grok keep a
// registry of their running sessions; Codex and agy do not, so a person's CLI process (started
// from a shell) is matched to the conversation in its folder written to since it started.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProviderName } from '../../shared/protocol/index.ts';
import { readJson } from '../../shared/files.ts';
import { agyBusy, agyConversations, normPath } from '../../shared/transcripts/index.ts';
import { agyMap, agyUsed, findAgyConversation } from '../cli/agy.ts';
import { findInDirs, safeConversationId, subdirs } from '../cli/common.ts';
import type { ProcessProbe } from '../processes.ts';
import type { CodexFiles } from './codexfiles.ts';

/** The process names each CLI runs as. Claude Code can show up as node. */
export const cliProcess: Record<ProviderName, RegExp> = {
  claude: /^(claude|node)(\.exe)?$/i,
  codex: /^codex(\.exe)?$/i,
  grok: /^grok(\.exe)?$/i,
  // Not looked for yet: a Hermes started outside the app is not listed.
  hermes: /^hermes(\.exe)?$/i,
  agy: /^agy(\.exe)?$/i,
  // Never looked for: terminals are only opened through the app.
  tmux: /^tmux$/,
  powershell: /^powershell(\.exe)?$/i,
};

const shell = /^(powershell|pwsh|cmd|bash|zsh|fish|sh|dash|nu|tmux.*|screen|sshd|login|windowsterminal|wt|openconsole|alacritty|kitty|gnome-terminal.*|konsole|xterm|wezterm.*)(\.exe)?$/i;

export interface Candidate {
  /** Stable for as long as this conversation runs in this process. */
  key: string;
  provider: ProviderName;
  pid: number;
  providerSessionId?: string;
  cwd?: string;
  /** Where its conversation is, when the source knows it. */
  transcriptPath?: string;
  /** Finds its conversation, for a source that knows where to look but has not yet. */
  findTranscript?: () => Promise<string | undefined>;
  startedAt?: string;
  /** When its process started, where the source looked it up already. */
  processStarted?: string;
  /** When the CLI's own registry says its process started (Claude): checked again before it is ended. */
  registryStarted?: string;
  name?: string;
  busy?: boolean;
  source?: string;
  match: 'exact' | 'likely';
  /** A headless run started by another program (a script, an agent runner), not a person's session. */
  background?: boolean;
  /** Where this conversation's files live when it is not the CLI's usual folder. */
  transcriptRoot?: string;
}

/** A CLI process looked at once: where it runs, since when, and whether a person started it in a terminal. */
export interface CliProcess {
  cwd?: string;
  started?: string;
  /** False for editor or desktop back ends and helper children, which are not CLI sessions. */
  cli: boolean;
}

export interface SourceContext {
  home: string;
  probe: ProcessProbe;
  names: Map<number, string>;
  managedPids: Set<number>;
  /** This app's data folder: headless Claude calls made from it are the manager's own. */
  ownDataDir?: string;
  backgroundMinMs: number;
}

export const iso = (value: unknown): string | undefined => {
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};

const isPid = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

/** CLAUDE_CONFIG_DIR of each Claude process, asked once per process (it does not change while it runs). */
export class ConfigDirs {
  private known = new Map<number, string | undefined>();

  async of(ctx: SourceContext): Promise<Set<string>> {
    const dirs = new Set([join(ctx.home, '.claude')]);
    const pids = [...ctx.names].filter(([, name]) => cliProcess.claude.test(name)).map(([pid]) => pid);
    for (const pid of this.known.keys()) if (!ctx.names.has(pid)) this.known.delete(pid);
    for (const pid of pids) {
      if (!this.known.has(pid)) this.known.set(pid, await ctx.probe.env(pid, 'CLAUDE_CONFIG_DIR').catch(() => undefined));
      const dir = this.known.get(pid);
      if (dir) dirs.add(dir);
    }
    return dirs;
  }
}

/** Claude Code writes one file per running process: exact session, folder and busy or idle. */
export async function claudeCandidates(ctx: SourceContext, configDirs: Set<string>): Promise<Candidate[]> {
  const now = Date.now();
  const found = await Promise.all([...configDirs].map(async configDir => {
    const dir = join(configDir, 'sessions');
    let files: string[] = [];
    try { files = (await readdir(dir)).filter(f => /^\d+\.json$/.test(f)); } catch { /* none */ }
    const records = await Promise.all(files.map(file => readJson(join(dir, file)).catch(() => undefined)));
    return records.flatMap((r: any): Candidate[] => {
      try {
        if (!r || !isPid(r.pid) || !safeConversationId(r.sessionId) || typeof r.cwd !== 'string') return [];
        // The file can outlive a crashed process, and its PID can be reused by something else.
        if (!cliProcess.claude.test(ctx.names.get(r.pid) ?? '')) return [];
        const background = typeof r.entrypoint === 'string' && r.entrypoint.startsWith('sdk');
        if (background) {
          // The manager's own calls run from the data folder: never show those.
          if (ctx.ownDataDir && normPath(r.cwd) === normPath(ctx.ownDataDir)) return [];
          // Quick one-off calls from scripts come and go; only runs that keep working are worth watching.
          const age = now - (typeof r.startedAt === 'number' ? r.startedAt : now);
          if (age < ctx.backgroundMinMs) return [];
        }
        const transcripts = join(configDir, 'projects');
        const id: string = r.sessionId;
        return [{
          key: id, provider: 'claude', pid: r.pid, providerSessionId: id, cwd: r.cwd,
          startedAt: iso(r.startedAt), registryStarted: iso(r.startedAt), name: typeof r.name === 'string' ? r.name.slice(0, 200) : undefined,
          busy: r.status === 'busy' ? true : r.status === 'idle' ? false : undefined,
          source: typeof r.entrypoint === 'string' ? r.entrypoint.slice(0, 40) : undefined, match: 'exact',
          ...(background ? { background } : {}), transcriptRoot: transcripts,
          findTranscript: async () => findInDirs(await subdirs(transcripts), `${id}.jsonl`),
        }];
      } catch {
        return []; // one odd record does not stop the scan
      }
    });
  }));
  return found.flat();
}

/** Grok lists its open sessions with PID, session and folder. */
export async function grokCandidates(ctx: SourceContext): Promise<Candidate[]> {
  const registry = await readJson(join(ctx.home, '.grok', 'active_sessions.json'));
  if (!Array.isArray(registry)) return [];
  return registry.flatMap((r: any): Candidate[] => {
    if (!r || !isPid(r.pid) || !safeConversationId(r.session_id) || typeof r.cwd !== 'string') return [];
    if (!cliProcess.grok.test(ctx.names.get(r.pid) ?? '')) return [];
    return [{ key: r.session_id, provider: 'grok', pid: r.pid, providerSessionId: r.session_id, cwd: r.cwd, startedAt: iso(r.opened_at), match: 'exact' }];
  });
}

/** The CLI processes of one kind not started by the worker, each looked at once (details are slow on Windows). */
async function cliProcesses(ctx: SourceContext, provider: ProviderName, known: Map<number, CliProcess>): Promise<{ pid: number; proc: CliProcess }[]> {
  const pattern = cliProcess[provider];
  const pids = [...ctx.names].filter(([pid, name]) => pattern.test(name) && !ctx.managedPids.has(pid)).map(([pid]) => pid);
  const alive = new Set(pids);
  for (const pid of known.keys()) if (!alive.has(pid)) known.delete(pid);
  const unknown = pids.filter(pid => !known.has(pid));
  if (unknown.length) {
    const details = await ctx.probe.details(unknown);
    for (const pid of unknown) {
      // Not looked at yet (the probe is pacing itself): asked again on the next scan.
      if (!details.has(pid)) continue;
      const d = details.get(pid);
      const near = d?.ancestors.slice(0, 3) ?? [];
      // A helper child of another one, or one launched by an app rather than a shell, is not a CLI session.
      const cli = !!d && !pattern.test(near[0] ?? '') && near.some(a => shell.test(a));
      known.set(pid, { cwd: d?.cwd, started: d?.started, cli });
    }
  }
  return pids.flatMap(pid => {
    const proc = known.get(pid);
    return proc?.cli && proc.cwd ? [{ pid, proc }] : [];
  });
}

const processKey = (pid: number, proc: CliProcess) => `${pid}-${proc.started ? Date.parse(proc.started) : 0}`;
const sinceStart = (proc: CliProcess) => (proc.started ? Date.parse(proc.started) - 10_000 : 0);

/** Codex: a CLI process matched to the latest conversation in its folder written to since it started. */
export async function codexCandidates(ctx: SourceContext, known: Map<number, CliProcess>, files: CodexFiles, root: string, claimed: Set<string>): Promise<Candidate[]> {
  const live = await cliProcesses(ctx, 'codex', known);
  if (!live.length) return [];
  await files.refresh(root);
  const taken = new Set(claimed);
  return live.map(({ pid, proc }) => {
    const since = sinceStart(proc);
    let best: { path: string; id?: string; lastAt: number } | undefined;
    for (const [path, f] of files.files) {
      if (taken.has(path) || !f.cwd || normPath(f.cwd) !== normPath(proc.cwd!) || f.lastAt < since) continue;
      if (!best || f.lastAt > best.lastAt) best = { path, id: f.id, lastAt: f.lastAt };
    }
    if (best) taken.add(best.path);
    const id = safeConversationId(best?.id) ? best.id : undefined;
    return {
      key: processKey(pid, proc), provider: 'codex' as const, pid, providerSessionId: id, cwd: proc.cwd,
      transcriptPath: best?.path, startedAt: proc.started, processStarted: proc.started, match: 'likely' as const,
    };
  });
}

/** agy: a person's agy matched to the conversation in its folder written to since it started; none until its first prompt. */
export async function agyCandidates(ctx: SourceContext, known: Map<number, CliProcess>, claimedIds: Set<string>): Promise<Candidate[]> {
  if (!(await agyUsed(ctx.home))) return [];
  const live = await cliProcesses(ctx, 'agy', known);
  const taken = new Set(claimedIds);
  const out: Candidate[] = [];
  for (const { pid, proc } of live) {
    const id = await findAgyConversation({ home: ctx.home, cwd: proc.cwd!, since: sinceStart(proc), claimedIds: taken, by: 'written' });
    if (id) taken.add(id);
    const path = id ? join(agyConversations(ctx.home), `${id}.db`) : undefined;
    const busy = path ? agyBusy(path, agyMap()) : undefined;
    out.push({
      key: processKey(pid, proc), provider: 'agy', pid, providerSessionId: id, cwd: proc.cwd, transcriptPath: path,
      startedAt: proc.started, processStarted: proc.started, ...(busy === undefined ? {} : { busy }), match: 'likely',
    });
  }
  return out;
}
