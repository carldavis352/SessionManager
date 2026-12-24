// The messages exchanged between the manager, workers (one per device) and dashboard pages.
// Everything is JSON over WebSocket. Anything that arrives over the network is checked with the
// guards in validate-*.ts before it is used.
import type { ChatMessage, StepLine, SubagentInfo, ToolStep } from './chat.ts';
import type { DashboardState } from './dashboard.ts';
import type { DeviceInfo } from './devices.ts';
import type { BrowseListing, DocFile, FolderListing } from './files.ts';
import type { RepoAnswer, RepoAsk, RepoInfo } from './repos.ts';
import type { PromptSource, ProviderName, RemoteControl, SessionInfo, SessionSummary, StartRequest, TmuxSession } from './sessions.ts';
import type { SkillFile } from './skillfiles.ts';
import type { BoardWork, Work } from './work.ts';

/** A worker's answer to a manager request that carries a requestId. */
export interface WorkerReply {
  type: 'reply';
  requestId: string;
  ok: boolean;
  error?: string;
  session?: SessionInfo;
  folders?: FolderListing;
  browse?: BrowseListing;
  terminals?: TmuxSession[];
  /** Where a picture was saved. */
  file?: string;
  /** Captured terminal text. */
  text?: string;
  repos?: RepoInfo[];
  repo?: RepoAnswer;
  /** A session's document, as read. */
  doc?: DocFile;
  /** The conversation ID of a fork made (`fork`). */
  forked?: string;
  /** A session's whole conversation (`chat`), or a sub-agent's (`subagents` with agentId). */
  chat?: ChatMessage[];
  /** A session's sub-agents (`subagents`). */
  subagents?: SubagentInfo[];
  /** Only the latest of a long sub-agent's messages were sent. */
  cut?: boolean;
  /** Where a skill's files are for a session (`skillFiles`). */
  skillFolder?: string;
  /** They are not there yet: send them (`skillFiles` without files). */
  missing?: boolean;
}

/**
 * How far a session's streams have got on the worker: `messages`, the number of conversation
 * messages it has handed over (WorkerMessage `messages`' upTo); `output`, the characters of
 * terminal output (`output`'s end). Sent with hello so that, after a reconnect, the manager asks
 * (`resend`) only for what it lacks instead of being sent everything again.
 */
export interface SessionHead {
  messages: number;
  output: number;
}

/** Worker to manager. */
export type WorkerMessage =
  | { type: 'hello'; device: DeviceInfo; sessions: SessionInfo[]; heads?: Record<string, SessionHead> }
  /** Device details changed (e.g. Tailscale came up after connecting, or a CLI was installed). */
  | { type: 'device'; device: DeviceInfo }
  | { type: 'session'; session: SessionInfo }
  /** A found (external) session ended long enough ago that the worker dropped it. */
  | { type: 'gone'; sessionId: string }
  /** end: the session's output position (SessionHead.output) after this chunk. */
  | { type: 'output'; sessionId: string; data: string; end?: number }
  /** A bounded tail of the terminal (cut where the screen was last cleared), drawn from scratch. end: as for output. */
  | { type: 'snapshot'; sessionId: string; data: string; end?: number }
  /**
   * steps: those taken after the last message sent before these (not with replace), before the first of these.
   * upTo: the session's message count (SessionHead.messages) once these are added.
   */
  | { type: 'messages'; sessionId: string; messages: ChatMessage[]; replace?: boolean; steps?: ToolStep[]; upTo?: number }
  /**
   * A session showed activity: sent at most every few seconds per session, and on a change of
   * busy, in place of the whole session. `at` is its lastActivityAt.
   */
  | { type: 'activity'; sessionId: string; at: string; busy?: boolean }
  /** A file a page has open (a `read` with `watch`) changed on disk; path and file as the page named them. */
  | { type: 'fileChanged'; path: string; file: string }
  /** The map agy's conversations are read with no longer fits (agy was updated): a sample to work out a new one from. */
  | { type: 'readerTrouble'; provider: 'agy'; sample: unknown }
  /** The device token from `enrolled` is saved: the manager stops sending it again. */
  | { type: 'enrolledAck'; deviceId: string }
  | WorkerReply;

/** Manager to worker. */
export type ManagerMessage =
  /**
   * id: the id the new session is to have (the manager's, so a token can be made for it first);
   * tools: its session tools' token, kept for it before its CLI starts. Older workers ignore both.
   */
  | ({ type: 'start'; requestId: string; id?: string; tools?: string } & StartRequest)
  | { type: 'input'; sessionId: string; data: string }
  /** source: who typed it (see PromptSource); a worker treats a prompt without one as from a tool. */
  | { type: 'prompt'; requestId: string; sessionId: string; text: string; source?: PromptSource }
  | { type: 'resize'; sessionId: string; cols: number; rows: number }
  | { type: 'redraw'; sessionId: string }
  /**
   * After a reconnect: what the manager lacks of a session (see SessionHead). messagesAfter: the
   * messages after that count (all of them, with replace, when the worker no longer has them);
   * snapshot: a fresh terminal snapshot.
   */
  | { type: 'resend'; sessionId: string; messagesAfter?: number; snapshot?: boolean }
  | { type: 'stop'; requestId: string; sessionId: string }
  /**
   * session lets a worker that lost its state file adopt the session again. choice: the model and
   * effort the owner chose for it from now on (absent: what its conversation last ran with).
   * remoteControl (Claude): on from now on, under this name; null: off from now on; absent: as it was.
   */
  | { type: 'resume'; requestId: string; sessionId: string; session?: SessionInfo; choice?: { model?: string; effort?: string }; remoteControl?: RemoteControl | null }
  | { type: 'forget'; requestId: string; sessionId: string }
  /** List the approved folders (no path), the folders inside one, or those matching a search by name. */
  | { type: 'folders'; requestId: string; path?: string; query?: string }
  /** For the Explorer: folders and files in the approved folders and the uploads folder (hidden ones with hidden). */
  | { type: 'browse'; requestId: string; path?: string; query?: string; hidden?: boolean; /** The owner's uploads folder for the device. */ uploads?: string }
  /** List the device's tmux sessions. */
  | { type: 'terminals'; requestId: string }
  /** End a tmux session on the device, with whatever is running in it. */
  | { type: 'endTerminal'; requestId: string; name: string }
  /** Save a picture or file (base64) where the session's AI can read it; the reply carries its path. */
  | {
    type: 'file'; requestId: string; sessionId: string; name: string; data: string; kind?: 'picture' | 'file';
    /** Where to save it: the owner's folder for the session or device (a leading ~ is the home folder). */
    folder?: string;
  }
  /** The text a tmux terminal holds, scrollback included, for copying. */
  | { type: 'capture'; requestId: string; sessionId: string; lines?: number }
  /** The git repositories in the device's approved folders; fresh: look again rather than answer from the last few seconds. */
  | { type: 'repos'; requestId: string; fresh?: boolean }
  /** Something about one of them: its changes, history, folders, or a file to read or save. */
  | { type: 'repo'; requestId: string; path: string; ask: RepoAsk }
  /** One of a session's documents (a path from its `docs`), read for the page. */
  | { type: 'doc'; requestId: string; sessionId: string; path: string }
  | { type: 'chat'; requestId: string; sessionId: string; provider: ProviderName; transcriptPath?: string; providerSessionId?: string }
  /** The sub-agents a session ran (no agentId), or one's whole conversation. */
  | { type: 'subagents'; requestId: string; provider: ProviderName; transcriptPath: string; agentId?: string }
  | { type: 'checkClis'; requestId: string }
  /** Reopen a found (view-only) session in a terminal the worker owns; endOriginal closes it where it runs first. */
  | { type: 'takeover'; requestId: string; sessionId: string; endOriginal: boolean; startedBy: string }
  /** Maps for reading CLIs' conversations, worked out on the manager since a CLI changed. */
  | { type: 'readerMaps'; maps: { agy?: unknown } }
  /** The session tools' tokens, by session, for the sessions there the owner gave them to. Others are removed. */
  | { type: 'sessionTools'; tokens: Record<string, string> }
  /**
   * The device's own token, sent once when it first connects with the shared enrollment token: the
   * worker keeps it (this account only) and connects with it from then on. The shared token no
   * longer lets anything connect as this device.
   */
  | { type: 'enrolled'; deviceId: string; token: string }
  /**
   * A skill's files, for a session (one it runs, or one about to start with this id): written in a
   * hidden folder in its documents folder unless the same ones (hash) are there. Without files only
   * asks whether they are; the reply has the folder, or `missing`.
   */
  | { type: 'skillFiles'; requestId: string; sessionId: string; skillId: string; hash: string; files?: SkillFile[]; /** Take away the skills' files put for a session that did not start (skillId and hash are not used). */ drop?: boolean }
  /** Make a new Claude conversation holding `from` up to and including message `at`; the reply's `forked` is its ID. */
  | { type: 'fork'; requestId: string; provider: ProviderName; cwd: string; from: string; at: string; model?: string };

/** Browser page to manager. */
export type BrowserMessage =
  | { type: 'subscribe'; sessionId: string | null }
  | { type: 'input'; sessionId: string; data: string }
  | { type: 'resize'; sessionId: string; cols: number; rows: number }
  /** The page is out of sight, or back: while away it is sent nothing; coming back it gets everything as it is then. */
  | { type: 'away'; away: boolean };

/** Manager to browser page. */
export type DashboardMessage =
  | { type: 'state'; state: DashboardState }
  /** What changed since the last state sent: sessions changed (whole) or gone, other parts set or unset. */
  | { type: 'patch'; sessions: SessionInfo[]; removed: string[]; set: Partial<DashboardState>; unset: string[] }
  /** Companies, projects and tasks: sent on connecting and whenever any of them changes. */
  | { type: 'work'; work: Work | BoardWork }
  /** A file some page has open in Repos changed on its device. */
  | { type: 'fileChanged'; deviceId: string; path: string; file: string }
  /** The manager changed repositories on a device: pages with the list fetch it again. */
  | { type: 'reposChanged'; deviceId: string }
  | { type: 'output'; sessionId: string; data: string }
  /** cols and rows: the size the terminal had when this was drawn, when the manager knows it. Without them the page says its own size (`resize`). */
  | { type: 'snapshot'; sessionId: string; data: string; cols?: number; rows?: number }
  | { type: 'messages'; sessionId: string; messages: ChatMessage[]; replace?: boolean }
  /** The steps its CLI took, as lines: new ones and ones whose result came in; replace: all of them. */
  | { type: 'steps'; sessionId: string; steps: StepLine[]; replace?: boolean }
  | { type: 'summary'; sessionId: string; summary: SessionSummary | null; updating?: boolean; error?: string };
