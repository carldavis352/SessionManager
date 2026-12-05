// A session's conversation as the chat view shows it: messages, and the steps a CLI took between them.

export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  timestamp?: string;
  /** The CLI's own ID for it (Claude's record uuid), where it keeps one: what a fork is cut at. */
  id?: string;
  /** The manager's number for it in the session, as pages are sent it; ToolStep lines refer to it. */
  seq?: number;
  /** From a worker: the steps the CLI took after it, before its next message. */
  steps?: ToolStep[];
}

/** A sub-agent an AI session ran (Claude's Agent tool, Grok's subagents), with a conversation of its own. */
export interface SubagentInfo {
  /** The CLI's ID for it. */
  id: string;
  /** The kind of agent ("general-purpose", "Explore"). */
  type?: string;
  /** What it was asked to do, in a line. */
  description?: string;
  model?: string;
  running: boolean;
  startedAt?: string;
  endedAt?: string;
  /** How it ended, where not as it should ("failed", "cancelled"). */
  status?: string;
  /** Claude: the step in the session's conversation that started it. */
  toolUseId?: string;
}

/** What kind of step a CLI took, for the line that sums several up ("Ran 2 commands, read 3 files"). */
export type ToolKind = 'command' | 'read' | 'edit' | 'search' | 'web' | 'agent' | 'other';
export const toolKinds: readonly ToolKind[] = ['command', 'read', 'edit', 'search', 'web', 'agent', 'other'];

/**
 * A step an AI CLI took between its words: a command, a file read or changed, a search.
 * Its call and its result come as two of these with the same id, the result with `done`.
 */
export interface ToolStep {
  /** The CLI's ID for the call, which its result carries too. */
  id: string;
  /** The tool as the CLI names it (Bash, Read, Edit, exec, read_file…). */
  tool?: string;
  kind?: ToolKind;
  /** What it did, in a line: "git status", "src/app.ts". */
  title?: string;
  /** What it was given (the command, the search), shortened. */
  input?: string;
  /** What came back, or the change it made to a file, shortened. */
  output?: string;
  /** The result is in (absent while it runs). */
  done?: boolean;
  failed?: boolean;
  /** For a change to a file: the lines it added and took out. */
  added?: number;
  removed?: number;
  timestamp?: string;
}

/** A step as pages get it with the conversation: without input and output, fetched when opened. */
export interface StepLine extends Omit<ToolStep, 'input' | 'output'> {
  /** The message it came after (ChatMessage.seq). */
  afterSeq: number;
  /** It has more to show when opened. */
  detail?: boolean;
}
