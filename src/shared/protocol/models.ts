// The AI CLIs on a device: their models, efforts and health.
import type { ProviderName } from './sessions.ts';

export interface CliInfo {
  provider: ProviderName;
  path: string;
  /** The models it offers, from its own list; absent where it keeps none to read. */
  models?: ModelOption[];
  /** The efforts it takes, for any of its models. */
  efforts?: string[];
  /** The model it uses when none is chosen, where its own settings name one. */
  defaultModel?: string;
  /** The effort it uses when none is chosen, where its own settings name one for all its models. */
  defaultEffort?: string;
  /** What it says about itself (its version, updates, sign-in), as last checked. */
  health?: CliHealth;
}

/** What an AI CLI on a device says about itself, as its worker last asked it (at start, hourly, on Check now). */
export interface CliHealth {
  checkedAt: string;
  version?: string;
  /** The newest version its own update check found. */
  latest?: string;
  /** Claude's release channel (`autoUpdatesChannel`): latest, or stable. */
  channel?: string;
  /** Its update check failed, in its words. */
  updateNote?: string;
  /** Signed in or not; absent where it cannot be asked (Hermes). */
  signedIn?: boolean;
  /** Who it is signed in as, as it says (an email, a plan). */
  account?: string;
  /** When its sign-in runs out, where it says (Claude). */
  signedInUntil?: string;
  /** Claude: whether this version can start a session with Remote Control (its --remote-control). */
  remoteControl?: boolean;
  /** Asking it failed. */
  error?: string;
}

/** How a device reaches GitHub, as its worker last looked: git's login for github.com, and the GitHub CLI. */
export interface GithubHealth {
  checkedAt: string;
  /** git's login for github.com; absent where git is not installed. */
  git?: {
    /** The credential helper git uses for github.com, named for people; absent where none is set. */
    helper?: string;
    /** True: it has a login GitHub takes. False: none, or refused. Absent: not found out (`why` says). */
    signedIn?: boolean;
    /** Whose login it is, as GitHub says. */
    account?: string;
    /** What the login may do, where GitHub says ("repo", "workflow"). */
    scopes?: string[];
    why?: string;
  };
  /** The GitHub CLI (gh); absent where it is not installed. */
  gh?: { version?: string; signedIn?: boolean; account?: string; scopes?: string[]; why?: string };
}

/** The newest Claude Code and Codex published, by release channel, and the GitHub CLI's latest, when last looked. */
export interface PublishedVersions {
  at: string;
  versions: Partial<Record<ProviderName | 'gh', Record<string, string>>>;
}

/** A model an AI CLI offers on a device, as the CLI lists it. */
export interface ModelOption {
  /** What the CLI is given to use it. */
  id: string;
  /** What the CLI calls it, when that is not its id. */
  name?: string;
  /** The efforts it takes, when the CLI's list says. */
  efforts?: string[];
}

/** The model and effort an AI session is started with. Absent: the CLI's own default. */
export interface ModelChoice {
  model?: string;
  effort?: string;
}

/** What a model or an effort may look like: it is given to the CLI as a word of its own, never as an option (-x). */
export const modelPattern = /^(?!-)[\w.:/@[\]+-]{1,120}$/;
export const effortPattern = /^[a-z]{1,16}$/;
