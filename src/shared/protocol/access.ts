// Access tokens the manager makes, and claude.ai artifacts it keeps track of.
import type { ToolAccess } from './roles.ts';

/**
 * A browser's sign-in (by the owner's password or the dashboard token), an AI app's connection to
 * the session tools, or one session's, made by the manager for its worker when the owner gives it them.
 */
export type AccessTokenKind = 'browser' | 'ai' | 'session';
export const accessTokenKinds: readonly AccessTokenKind[] = ['browser', 'ai', 'session'];

/** A token as the Access dialog lists it; the token itself is shown only when made. */
export interface AccessToken {
  id: string;
  kind: AccessTokenKind;
  /** "Chrome on Android" for a browser; the owner's name for an AI connection; "Claude on pi-kitchen" for a session's. */
  name: string;
  /** For a session's: which session, and its computer. */
  sessionId?: string;
  deviceId?: string;
  createdAt: string;
  /** Browsers' sign-ins run out; AI connections last until taken back. */
  expiresAt?: string;
  lastUsedAt?: string;
  /** A session's: what its tools reach, when less than everything. */
  access?: ToolAccess;
}

/** A computer's own worker token, as Access lists it: when it was made and last used, never the token. */
export interface ComputerToken {
  deviceId: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

/** Something an AI app or a session's tools changed through the API, as Access lists it. */
export interface AuditEntry {
  at: string;
  /** Who: the AI app's or the session's name. */
  actor: string;
  method: string;
  path: string;
}

/** What GET /api/access answers (the owner's only). */
export interface AccessAnswer {
  /** A password is set (else the dashboard token signs in). */
  password: boolean;
  passwordMin: number;
  tokens: AccessToken[];
  /** This browser's own sign-in, when a browser asks. */
  current?: string;
  computers: ComputerToken[];
  /** The latest first. */
  changes: AuditEntry[];
}

/** What POST /api/clis/check answers: the computers asked again, and those that could not be, with why. */
export interface CliCheckAnswer {
  checked: string[];
  notChecked: { device: string; why: string }[];
}

/**
 * A claude.ai artifact: a page Claude published at a link of its own. Known from the owner's list
 * on claude.ai, from sessions that mentioned it, or both.
 */
export interface ArtifactLink {
  url: string;
  /** Its title on claude.ai. */
  title?: string;
  /** Published by the owner, or shared with them. */
  owner?: 'mine' | 'shared';
  /** When it was last changed, as claude.ai says (a date). */
  updated?: string;
  /** What a message called it (the words of a Markdown link to it). */
  label?: string;
  /** The line it was mentioned on, without the link. */
  context?: string;
  /** The sessions that mention it, oldest first: the first is most likely the one that made it. */
  mentions: { sessionId: string; at: string }[];
}

/** The artifacts, and how the owner's list on claude.ai was last read. */
export interface ArtifactList {
  artifacts: ArtifactLink[];
  /** When the list on claude.ai was last read. */
  listedAt?: string;
  /** Why it could not be read last time. */
  listError?: string;
  /** It is being read now. */
  listing?: boolean;
  /** It can be read here at all (a folder Claude Code trusts is set). */
  canList: boolean;
}
