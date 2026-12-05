// send_prompt: a prompt to a session the app runs, and its reply. The manager makes the prompt
// text only (no keys), and holds it while the session's terminal waits for a key (an approval),
// since typing it there would answer that question.
//
// Once a prompt is delivered the tool never reports an error: an agent that saw one would send it
// again, and the session would do the work twice. And it returns within the time the apps allow a
// call (660 s where the installer sets it): every call it makes has a bound.
import type { ChatMessage } from '../../shared/protocol/index.ts';
import type { Tool } from './common.ts';
import { actingId, aiSession, sessionLabel, text } from './common.ts';
import { formatMessages, sessionPath } from './sessions.ts';

/** The longest wait for a reply; with its calls' bounds it stays under the apps' 660 s. */
export const MAX_WAIT_SECONDS = 540;
/** The calls before the prompt is delivered, and each look for the reply, may take this long at most. */
const SETUP_CALL_MS = 30_000;
const POLL_CALL_MS = 15_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

// Short in tests; a reply counts as finished once nothing has followed it for the quiet time.
let replyPollMs = 2_000;
let replyQuietMs = 8_000;
export function setReplyTiming(pollMs: number, quietMs: number): void {
  replyPollMs = pollMs;
  replyQuietMs = quietMs;
}

/**
 * Index in `after` of the first message that was not there `before`. By the manager's number for
 * each message where it gives one (a message that grew since is the same message), else the CLI's
 * ID, else the same role and time (or the text it started with). Older messages may have been
 * summarized away meanwhile; when the last one is not found at all, what came after as many
 * messages as there were is new.
 */
export function newSince(before: ChatMessage[], after: ChatMessage[]): number {
  const last = before.at(-1);
  if (!last) return 0;
  if (typeof last.seq === 'number') {
    const i = after.findIndex(m => typeof m.seq === 'number' && m.seq > last.seq!);
    return i < 0 ? after.length : i;
  }
  if (last.id) {
    const i = after.findIndex(m => m.id === last.id);
    if (i >= 0) return i + 1;
  }
  for (let i = after.length - 1; i >= 0; i--) {
    const m = after[i]!;
    if (m.role === last.role && (last.timestamp ? m.timestamp === last.timestamp : m.text.startsWith(last.text))) return i + 1;
  }
  return Math.min(before.length, after.length);
}

export const promptTools: Tool[] = [
  {
    name: 'send_prompt',
    description: 'Sends a prompt to a session the app runs (resuming it first if needed) and waits for the reply. If its device is offline the prompt is queued and sent when the device returns. ' +
      'If its terminal is waiting for a key (an approval, its trust question), the prompt is held, since typing it there would answer that question; it is sent once the owner has answered it, and the owner sees it waiting on the session\'s page. ' +
      'A prompt is text only: one starting with "!", "#" or a slash command (other than /compact, /clear, /cost, /status, /context, /model) reaches the session as words after a "Prompt:" line, never as a command. ' +
      'Once it says the prompt was delivered, never send it again: read_session shows how it goes.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: actingId, text,
        wait_seconds: { type: 'integer', description: `How long to wait for the reply (default 120, at most ${MAX_WAIT_SECONDS}; 0 returns at once).` },
      },
      required: ['session_id', 'text'],
    },
    async run(args, api, signal) {
      if (typeof args.text !== 'string' || !args.text.trim()) throw new Error('text is the prompt to send: it is missing.');
      const bound = { timeoutMs: SETUP_CALL_MS, ...(signal ? { signal } : {}) };
      const { session, state } = await aiSession(api, args.session_id, bound);
      const label = sessionLabel(session, state);
      const path = sessionPath(session);
      const before: ChatMessage[] = await api('GET', `${path}/messages`, undefined, bound);
      const result = await api('POST', `${path}/prompt`, { text: args.text }, bound);
      if (result.waitsFor) {
        return `Held, not sent: ${label} is waiting in its terminal for ${result.waitsFor}, and typing the prompt there would answer it. ` +
          'Only the owner can answer it (in its Terminal tab); the prompt is sent once they have, and they can see or cancel it under the session meanwhile. Tell the owner if they may not know.';
      }
      if (!result.delivered) return `${label}: its device is offline. The prompt is queued and will be sent when it reconnects.`;
      const waitMs = Math.min(Math.max(Number(args.wait_seconds ?? 120) || 0, 0), MAX_WAIT_SECONDS) * 1000;
      if (!waitMs) return `Prompt delivered to ${label}.`;
      // Done when a reply has arrived and nothing new has followed it for a while.
      const deadline = Date.now() + waitMs;
      let fresh: ChatMessage[] = [];
      let quietSince = Date.now();
      try {
        while (Date.now() < deadline && !signal?.aborted) {
          await sleep(Math.min(replyPollMs, Math.max(0, deadline - Date.now())), signal);
          if (signal?.aborted) break;
          const timeoutMs = Math.max(1_000, Math.min(POLL_CALL_MS, deadline - Date.now()));
          const all: ChatMessage[] = await api('GET', `${path}/messages`, undefined, { timeoutMs, ...(signal ? { signal } : {}) });
          const now = all.slice(newSince(before, all));
          if (now.length !== fresh.length || now.at(-1)?.text !== fresh.at(-1)?.text) quietSince = Date.now();
          fresh = now;
          if (fresh.at(-1)?.role === 'assistant' && Date.now() - quietSince >= replyQuietMs) {
            return `Reply from ${label}:\n${formatMessages(fresh.filter(m => m.role === 'assistant'), 6_000)}`;
          }
        }
      } catch (e) {
        return `Prompt delivered to ${label}, but its reply could not be read (${(e as Error).message}). Do not send it again: use read_session to see how it goes.`;
      }
      if (signal?.aborted) return `Stopped waiting; the prompt was delivered to ${label}.`;
      const replies = fresh.filter(m => m.role === 'assistant');
      return (replies.length ? `${label} is still working after ${waitMs / 1000} s. So far:\n${formatMessages(replies, 6_000)}`
        : `Prompt delivered to ${label}; no reply after ${waitMs / 1000} s.`) + '\n\nUse read_session to check on it (do not send the prompt again); its terminal shows if it is waiting for an approval.';
    },
  },
];
