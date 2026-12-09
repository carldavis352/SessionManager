// Sessions: an AI CLI or a terminal running on a device, as the manager, workers and pages see it.
import type { CarriedDoc, DocInfo } from './files.ts';
import type { ToolAccess } from './roles.ts';

/**
 * claude, codex, grok, hermes and agy (Google's Antigravity CLI) are AI CLIs. tmux and powershell
 * are terminals: a plain command line on the device, offered only where its owner switched
 * terminals on. tmux (Linux, macOS) keeps the command line in a tmux session named by the
 * providerSessionId; powershell (Windows) lasts as long as the worker keeps it open.
 */
export type ProviderName = 'claude' | 'codex' | 'grok' | 'hermes' | 'agy' | 'tmux' | 'powershell';
export const providerNames: readonly ProviderName[] = ['claude', 'codex', 'grok', 'hermes', 'agy', 'tmux', 'powershell'];
export const isTerminal = (provider: ProviderName): boolean => provider === 'tmux' || provider === 'powershell';
export const isProviderName = (value: unknown): value is ProviderName => providerNames.includes(value as ProviderName);

/** A tmux session on a device, for choosing one to attach to. */
export interface TmuxSession {
  name: string;
  windows: number;
  /** Someone has it open right now, in a terminal on the device or elsewhere. */
  attached: boolean;
  createdAt?: string;
  /** It is already open as a session in the app. */
  open?: boolean;
}

/**
 * running: the CLI process is alive on the device.
 * exited: the CLI ended on its own (e.g. the user typed /exit).
 * stopped: someone stopped it from the dashboard or API.
 * interrupted: the worker or device went down while it was running; resumable.
 */
export type SessionStatus = 'running' | 'exited' | 'stopped' | 'interrupted';
export const sessionStatuses: readonly SessionStatus[] = ['running', 'exited', 'stopped', 'interrupted'];

/**
 * Claude Code's Remote Control: the session can also be followed and answered at claude.ai/code and
 * in the Claude app. `name`: what it is listed as there (the owner's name for it); absent, Claude's own.
 */
export interface RemoteControl {
  name?: string;
}

/** The longest name a session is given for Remote Control. */
export const MAX_REMOTE_NAME = 100;

/**
 * Whether `value` can be a session's name for Remote Control: it is an argument to Claude, so it is
 * never an option (-x), and holds no control characters.
 */
export const isRemoteName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_REMOTE_NAME && value.trim() === value
  && !value.startsWith('-') && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value);

/** The address Claude gives a session with Remote Control on (claude.ai/code/session_…). */
export const remoteUrlPattern = /^https:\/\/claude\.ai\/code\/session_[A-Za-z0-9]{8,64}$/;

/** A model and effort as a CLI's conversation records them ("claude-opus-5-5", "xhigh"). */
export interface RanWith {
  model?: string;
  effort?: string;
}

export interface SessionInfo {
  id: string;
  deviceId: string;
  provider: ProviderName;
  /** The CLI's own conversation ID, used for --resume. */
  providerSessionId?: string;
  cwd: string;
  /** The other folders it was started with (StartRequest.dirs); given again when it is resumed. */
  dirs?: string[];
  /** The worker's: from its first prompt (or the CLI's history). */
  title?: string;
  /** Set by the manager: the owner's own name for it, shown in place of its title. */
  name?: string;
  /** Set by the manager: the folder the owner chose for its pictures and files, in place of its device's. */
  uploadsTo?: string;
  status: SessionStatus;
  exitCode?: number;
  pid?: number;
  createdAt: string;
  lastActivityAt?: string;
  /**
   * Set by the manager: when its conversation last had a message (the message's own time), whether
   * given in the app or typed in the CLI's own window. Unlike lastActivityAt, a restart does not change it.
   */
  lastMessageAt?: string;
  transcriptPath?: string;
  startedBy: string;
  /** Present when the worker found this session running but did not start it: view-only. */
  external?: ExternalInfo;
  /** Set by the manager when this work was moved to another session and stopped here. */
  movedTo?: MovedTo;
  /** Set by the manager: the skills (ids) it was given, at its start or since. */
  skills?: string[];
  /** The model and effort it was started with (StartRequest); given again when it is resumed. */
  model?: string;
  effort?: string;
  /** The model and effort its conversation says it last ran with, where its CLI writes them down. */
  ran?: RanWith;
  /** The documents it wrote for the owner in its own folder for them, newest first. */
  docs?: DocInfo[];
  /** Set by the manager: its terminal waits for a key, and what for ("an approval", "a yes or no"). */
  asking?: string;
  /** Set by the manager: the owner gave this session the session tools (it gets them on each start and resume). */
  tools?: boolean;
  /** Set by the manager: what its tools reach, when the owner gave them less than everything. */
  toolAccess?: ToolAccess;
  /** Set by the manager: the role (id) the owner gave it, at its start or since. */
  role?: string;
  /** For Claude: Remote Control is on for it (StartRequest.remoteControl); given again when it is resumed. */
  remoteControl?: RemoteControl;
  /** Where it can be followed with Remote Control, as its terminal last said (remoteUrlPattern). */
  remoteUrl?: string;
  /** Its Claude Code refused --remote-control on this run (too old), so it runs without it for now. */
  remoteRefused?: boolean;
}

export interface MovedTo {
  deviceId: string;
  sessionId: string;
  at: string;
  /** Its device was offline at the time, so it is stopped when the device returns. */
  stopPending?: boolean;
}

export interface ExternalInfo {
  /** exact: the CLI's own registry names the conversation. likely: matched by folder and timing. */
  match: 'exact' | 'likely';
  /** Whether the CLI says it is working, when it reports that itself (Claude does). */
  busy?: boolean;
  /** How it was launched, as the CLI reports it (e.g. "cli"). */
  source?: string;
  /** A headless run another program started rather than a person's session: watched, never taken over. */
  background?: boolean;
}

/**
 * Who a prompt comes from. owner: typed by the owner in the dashboard. tool: anything else (the
 * session tools, an overseer, a schedule). A worker treats a prompt without one as from a tool: such
 * a prompt may not start with "!" (a shell command in Claude Code and Codex).
 */
export type PromptSource = 'owner' | 'tool';
export const promptSources: readonly PromptSource[] = ['owner', 'tool'];

export interface StartRequest {
  provider: ProviderName;
  cwd: string;
  /**
   * More folders on the same device the session works in besides cwd (a project's other
   * repositories). Claude and Codex get them as their own (--add-dir); the others only from the prompt.
   */
  dirs?: string[];
  prompt?: string;
  /** Who the first prompt comes from (see PromptSource); absent counts as a tool. */
  source?: PromptSource;
  /** For an AI CLI: the model and effort to use; absent for the CLI's own. */
  model?: string;
  effort?: string;
  /** For Claude: start it with Remote Control on, under this name. */
  remoteControl?: RemoteControl;
  /** Continue this conversation (the CLI's own ID). For tmux: the session name to attach to, created if missing. */
  resume?: string;
  cols?: number;
  rows?: number;
  startedBy: string;
  /** Set by the manager on a move: the documents the old session wrote, for the new one's Docs folder. */
  docs?: CarriedDoc[];
}

export interface QueuedPrompt {
  id: string;
  sessionId: string;
  text: string;
  queuedAt: string;
  /**
   * Held rather than queued: what the session's terminal was waiting for when a tool sent it (an
   * approval). Typed then, its Enter would have answered that; it goes once the owner has.
   */
  waitsFor?: string;
  /** Who sent it, when it was not the dashboard (a session tool's client name). */
  from?: string;
}

/** A running summary that stands in for messages older than the recent window. */
export interface SessionSummary {
  sessionId: string;
  text: string;
  /** How many messages the summary has absorbed in total. */
  coveredMessages: number;
  updatedAt: string;
  model?: string;
  /** True once older messages were deleted because the summary covers them. */
  olderMessagesRemoved: boolean;
}

/** Where an AI that runs the manager's sessions for the owner is started: a folder set up with the session tools. */
export interface OverseerInfo {
  deviceId: string;
  folder: string;
}

/**
 * Sessions the owner put together under a name of their own, from any devices. A session can be in
 * several. A group can be inside another one (each in one at most), up to eight deep.
 */
export interface SessionGroup {
  id: number;
  name: string;
  /** The group it is inside; none at the top. */
  parentId?: number;
  /** In the order they were added. */
  sessionIds: string[];
}
