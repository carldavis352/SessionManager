// A session as the worker holds it while it knows it: its info, its terminal and its conversation.
import type { SessionInfo } from '../../shared/protocol/index.ts';
import type { Tail } from '../../shared/transcripts/index.ts';
import { ChatLog } from './chatlog.ts';
import { TerminalOutput } from './output.ts';
import type { PtyProcess } from './pty.ts';

export interface Live {
  info: SessionInfo;
  pty?: PtyProcess;
  /** Being started again: a second resume is refused meanwhile. */
  starting?: boolean;
  cols: number;
  rows: number;
  out: TerminalOutput;
  log: ChatLog;
  tail?: Tail;
  /** Stops following (or looking for) its conversation. */
  stopWatch?: () => void;
  /** A poll of its conversation is under way: polls never overlap. */
  polling?: Promise<void>;
  /** Looks at its documents folder while it runs. */
  docsTimer?: ReturnType<typeof setTimeout>;
  /** When an activity message was last sent (epoch ms). */
  activitySent: number;
  /** Output right after a resize is a repaint, not the CLI working. */
  repaintUntil: number;
  /** Settles once the CLI has drawn its first screen and gone quiet. */
  ready: Promise<void>;
  /** When it last wrote anything (epoch ms). */
  outputAt: number;
}

export function blank(info: SessionInfo, send: (live: Live, data: string, end: number, snapshot: boolean) => void, flushMs?: number, cols = 120, rows = 32): Live {
  const live: Live = {
    info, cols, rows, log: new ChatLog(), activitySent: 0, repaintUntil: 0, ready: Promise.resolve(), outputAt: 0,
    out: undefined as unknown as TerminalOutput,
  };
  live.out = new TerminalOutput((data, end, snapshot) => send(live, data, end, snapshot), flushMs);
  return live;
}
