// The state a dashboard page holds: everything the manager knows, as one object kept up to date.
import type { DeviceView, TailnetDevice } from './devices.ts';
import type { ModelChoice, PublishedVersions } from './models.ts';
import type { OverseerInfo, ProviderName, QueuedPrompt, SessionGroup, SessionInfo } from './sessions.ts';

export interface AssistantInfo {
  available: boolean;
  backend?: string;
  model?: string;
  reason?: string;
  /** The owner has turned on summaries made on their own (until then they are made only when asked for). */
  autoSummaries?: boolean;
  /** The owner has turned on replacing the messages a summary covers by the summary. */
  pruneSummarized?: boolean;
}

export interface ReaderStatus {
  /** When a new map was put to use, how it was found, and for which version of the CLI. */
  learnedAt?: string;
  by?: 'search' | 'claude';
  cliVersion?: string;
  /** Set while the CLI's conversations cannot be read: why, and since when. */
  problem?: string;
  problemAt?: string;
  /** A new map is being worked out. */
  working?: boolean;
}

export interface DashboardState {
  devices: DeviceView[];
  tailnet: TailnetDevice[];
  sessions: SessionInfo[];
  queued: QueuedPrompt[];
  assistant: AssistantInfo;
  overseer?: OverseerInfo;
  /** The model and effort each AI CLI starts with unless a session is given others. */
  models: Partial<Record<ProviderName, ModelChoice>>;
  /** What the manager keeps of the conversations: its database size and what is in it. */
  storage?: { bytes: number; messages: number; summaries: number };
  /** How many artifacts there are (the list itself is at /api/artifacts). */
  artifacts?: number;
  /** When the owner's list on claude.ai was last read, and whether it is being read now. */
  artifactsListedAt?: string;
  artifactsListing?: boolean;
  /** The owner's groups of sessions, and the sessions they pinned at the top (first pinned first). */
  groups?: SessionGroup[];
  pinned?: string[];
  /** The session that asked for each one to be started, by id. guessed: its tools did not say. */
  origins?: Record<string, { from: string; guessed?: boolean }>;
  /** How agy's conversations are read, where that was worked out again after an update. */
  readers?: { agy?: ReaderStatus };
  /** The newest Claude Code and Codex published, for the CLIs view. */
  published?: PublishedVersions;
  /**
   * Computers that connected with the shared enrollment token and wait for the owner to approve
   * them (Access → Computers): until then they get nothing to do and none of their sessions are taken in.
   */
  pendingDevices?: PendingDevice[];
}

/** A computer waiting to be approved, as it describes itself (it is not trusted yet). */
export interface PendingDevice {
  id: string;
  name: string;
  hostname: string;
  platform: string;
  /** The address it connected from. */
  address?: string;
  since: string;
  /** It claims a device that was enrolled before (its token was lost or taken back). */
  known?: boolean;
}
