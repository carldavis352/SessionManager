// What the worker knows about each CLI it can run: how it is launched and resumed, the folders it
// may edit, the session tools it can be given, and where and how its conversation is read.
import type { CliInfo, ModelChoice, ProviderName } from '../../shared/protocol/index.ts';
import type { Parser, Tail } from '../../shared/transcripts/index.ts';

/** How a CLI starts the session tools (src/mcp), and what it gives them (sessiontools.ts). */
export interface SessionTools {
  /** Node and the tools' script, in this worker's copy of the app. */
  command: string;
  args: string[];
  /** The manager's address and the file the session's token is in; each session adds which session it is. */
  env: Record<string, string>;
  /** Claude's --mcp-config file, holding the same. */
  claudeConfig: string;
}

export interface TranscriptMatch {
  path: string;
  providerSessionId: string;
  /** For Hermes: the note in which it says which conversation this session's terminal is on. */
  crumb?: string;
}

export interface FindOptions {
  home: string;
  cwd: string;
  providerSessionId?: string;
  /** Epoch ms the process was launched; used when the CLI picks its own ID. */
  since: number;
  /** Transcripts already bound to other sessions. */
  claimed: Set<string>;
  /** Conversation IDs already bound to other sessions, for a CLI that keeps them all in one place. */
  claimedIds: Set<string>;
  /** The CLI's process, while it runs. */
  pid?: number;
  /** What its terminal has shown so far (a bounded tail). */
  output?: string;
}

/** The arguments a CLI is started with, and its conversation ID when the worker chooses it. */
export interface LaunchPlan {
  args: string[];
  providerSessionId?: string;
}

/** What the device's CLI says it uses when nothing is chosen (agy is given its app default this way). */
export type CliDefaults = Pick<CliInfo, 'defaultModel' | 'defaultEffort'>;

export interface Provider {
  name: ProviderName;
  /** The program's name, looked for on PATH. */
  command: string;
  /**
   * The arguments to start it. `dirs`: more folders to work in besides the one it starts in, for a
   * CLI that can be given them. `choice`: the model and effort, already checked.
   */
  launch(prompt?: string, dirs?: string[], choice?: ModelChoice, cli?: CliDefaults): LaunchPlan;
  /** For a CLI that takes standing instructions beside its own (Claude): the arguments that give it these. */
  instructions?(text: string): string[];
  /** Continues an existing conversation, optionally with a first prompt. */
  resume(providerSessionId: string, prompt?: string, dirs?: string[], choice?: ModelChoice, cli?: CliDefaults): string[];
  /**
   * For a CLI that can be followed from elsewhere (Claude's Remote Control): the arguments that turn
   * it on for one run, listed under `name` (already checked) or its own name for it.
   */
  remoteControl?(name?: string): string[];
  /** For a CLI given its model and effort some other way than its arguments: what to add to its environment. */
  env?(choice: ModelChoice): Record<string, string>;
  /** For a CLI that can be given MCP servers for one run: its arguments with the session tools for `sessionId`. */
  withTools?(args: string[], tools: SessionTools, sessionId: string): string[];
  /**
   * For a CLI that by its own default may not change files where it works (Codex, Grok): its
   * arguments with what lets it edit in `folders`, unless the account's own settings choose otherwise.
   */
  canEdit?(home: string, args: string[], folders: string[]): Promise<string[]>;
  /** For a CLI that quits when it may not write in the folders it was given: its arguments without them. */
  withoutDirs?(output: string, args: string[]): string[] | undefined;
  /** The folder its conversations must be in. Empty for a terminal. */
  transcriptRoot(home: string): string;
  findTranscript(options: FindOptions): Promise<TranscriptMatch | undefined>;
  parse: Parser;
  /** How the conversation is followed, for a CLI that does not keep it as a file of JSON lines. */
  tail?(match: TranscriptMatch, home: string): Tail;
}
