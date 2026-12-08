// The links the hub talks through, and its options.
import type { DashboardMessage, ManagerMessage } from '../../shared/protocol/index.ts';

/** A link that came with a pairing code: which code, and the one device it may speak for once it said. */
export interface PairedCredential {
  codeId: string;
  name?: string;
  /** Made to re-pair this known device: no other may use it. */
  deviceId?: string;
  /** The device the first hello on this link named: the only one it may ever be. */
  bound?: string;
}

export interface WorkerLink {
  send(message: ManagerMessage): void;
  close(): void;
  /**
   * What the link connected with (set by ws/ for every socket): a device's own token (that device
   * only), the shared enrollment token (a device not enrolled yet), or a pairing code the owner made
   * (taken at the handshake; the device is given its token without waiting for approval). Absent
   * only for links made in-process (tests).
   */
  credential?: { deviceId?: string; enrolling?: boolean; paired?: PairedCredential };
  /** The address it connected from, for the owner to recognise a computer waiting to be approved. */
  address?: string;
}

export interface BrowserLink {
  send(message: DashboardMessage): void;
  /** Terminal output as a compact frame; without it, an `output` message. */
  output?(sessionId: string, data: string): void;
  /** Bytes waiting on the socket, not yet sent: a page that falls behind gets a snapshot later instead. */
  buffered?(): number;
  /** The sign-in (token id) it was opened with, if not the dashboard token: taken back, the page is closed. */
  grantId?: string;
  close?(): void;
}

export interface HubOptions {
  /** Resume sessions that were cut off when their device comes back. Default true. */
  autoResume?: boolean;
  requestTimeoutMs?: number;
  /** How long a device has to be gone before the overseer is told about its tasks there. Default two minutes. */
  offlineNoticeMs?: number;
  /** How long a task's session has to be quiet before it counts as stopped. Default 90 seconds. */
  quietMs?: number;
  /** How often task sessions and held prompts are looked at. Default 5 seconds; 0 leaves it to tick(). */
  checkEveryMs?: number;
  /** How often quiet terminals that drew something are read for a question. Default 250 ms; 0 leaves it to checkAsking(). */
  askEveryMs?: number;
  /** How long a terminal must have been quiet before it is read for a question. Default 300 ms. */
  askQuietMs?: number;
  /** How long after keys typed into a session that asks something it is read again, drawn or not. Default 1.5 seconds. */
  askSettleMs?: number;
  /** How many times one session is told to carry on. Default 10. */
  keepGoingMax?: number;
  /** How long a restarted session's CLI is given to end before it is started again. Default 1.5 seconds. */
  restartPauseMs?: number;
  /** A wrong password is answered after this, doubling with each more (tests set 0). Default 50 ms. */
  passwordDelayMs?: number;
  /** How long a state change waits to go out with others. Default 50 ms; activity alone 1 s. */
  broadcastMs?: number;
}

/** Who asked for something: what it is recorded as, the session whose tools asked, and whether the owner typed it on the page. */
export interface Caller {
  /** "dashboard", an AI app's name, or "Claude on laptop" for a session's tools. */
  by: string;
  /** The session whose tools asked. */
  from?: string;
  /** Typed by the owner in a signed-in browser: the only prompts the worker is told come from the owner. */
  owner?: boolean;
  /**
   * The owner's own: a signed-in browser or the dashboard token (the 'owner' scope). Only these
   * attach skills an AI app wrote, give notes to sessions, edit others' notes, or link sessions.
   */
  ownerScope?: boolean;
  /** A session's tools the owner gave less than everything (toolaccess.ts): never starts the overseer. */
  limited?: boolean;
}

/** Whether a caller acts with the owner's authority. A name alone (the hub called directly, as tests do) is the owner's. */
export const isOwnerScope = (caller: Caller | string): boolean => typeof caller === 'string' || !!caller.ownerScope;

/** A caller given as a name only: the hub called directly (tests, the manager itself). */
export const callerOf = (caller: Caller | string): Caller => (typeof caller === 'string' ? { by: caller, ownerScope: true } : caller);

export const BY_DASHBOARD = 'dashboard';
export const OWNER: Caller = { by: BY_DASHBOARD, owner: true, ownerScope: true };
