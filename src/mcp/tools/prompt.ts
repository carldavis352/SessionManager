// send_prompt: a prompt to a session the app runs, and its reply. The manager makes the prompt
// text only (no keys), and holds it while the session's terminal waits for a key (an approval),
// since typing it there would answer that question.
import type { ChatMessage } from '../../shared/protocol/index.ts';
import type { Tool } from './common.ts';
import { aiSession, sessionId, text } from './common.ts';
import { formatMessages, sessionPath } from './sessions.ts';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Short in tests; a reply counts as finished once nothing has followed it for the quiet time.
let replyPollMs = 2_000;
let replyQuietMs = 8_000;
export function setReplyTiming(pollMs: number, quietMs: number): void {
  replyPollMs = pollMs;
  replyQuietMs = quietMs;
}

/** Index in `after` of the first message that was not there `before` (older ones may have been summarized away). */
export function newSince(before: ChatMessage[], after: ChatMessage[]): number {
  const last = before.at(-1);
  if (!last) return 0;
  for (let i = after.length - 1; i >= 0; i--) {
    const m = after[i]!;
    if (m.role === last.role && m.text === last.text && m.timestamp === last.timestamp) return i + 1;
  }
  return 0;
}

export const promptTools: Tool[] = [
  {
    name: 'send_prompt',
    description: 'Sends a prompt to a session the app runs (resuming it first if needed) and waits for the reply. If its device is offline the prompt is queued and sent when the device returns. ' +
      'If its terminal is waiting for a key (an approval, its trust question), the prompt is held, since typing it there would answer that question; it is sent once the owner has answered it, and the owner sees it waiting on the session\'s page. ' +
      'A prompt is text only: one starting with "!", "#" or a slash command (other than /compact, /clear, /cost, /status, /context, /model) reaches the session as words after a "Prompt:" line, never as a command.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sessionId, text,
        wait_seconds: { type: 'integer', description: 'How long to wait for the reply (default 120, at most 600; 0 returns at once).' },
      },
      required: ['session_id', 'text'],
    },
    async run(args, api) {
      if (typeof args.text !== 'string' || !args.text.trim()) throw new Error('text is the prompt to send: it is missing.');
      const path = sessionPath(await aiSession(api, args.session_id));
      const before: ChatMessage[] = await api('GET', `${path}/messages`);
      const result = await api('POST', `${path}/prompt`, { text: args.text });
      if (result.waitsFor) {
        return `Held, not sent: the session is waiting in its terminal for ${result.waitsFor}, and typing the prompt there would answer it. ` +
          'Only the owner can answer it (in its Terminal tab); the prompt is sent once they have, and they can see or cancel it under the session meanwhile. Tell the owner if they may not know.';
      }
      if (!result.delivered) return 'The device is offline. The prompt is queued and will be sent when it reconnects.';
      const waitMs = Math.min(Math.max(Number(args.wait_seconds ?? 120) || 0, 0), 600) * 1000;
      if (!waitMs) return 'Prompt delivered.';
      // Done when a reply has arrived and nothing new has followed it for a while.
      const deadline = Date.now() + waitMs;
      let fresh: ChatMessage[] = [];
      let quietSince = Date.now();
      while (Date.now() < deadline) {
        await sleep(replyPollMs);
        const all: ChatMessage[] = await api('GET', `${path}/messages`);
        const now = all.slice(newSince(before, all));
        if (now.length !== fresh.length || now.at(-1)?.text !== fresh.at(-1)?.text) quietSince = Date.now();
        fresh = now;
        if (fresh.at(-1)?.role === 'assistant' && Date.now() - quietSince >= replyQuietMs) {
          return `Reply:\n${formatMessages(fresh.filter(m => m.role === 'assistant'), 6_000)}`;
        }
      }
      const replies = fresh.filter(m => m.role === 'assistant');
      return (replies.length ? `Still working after ${waitMs / 1000} s. So far:\n${formatMessages(replies, 6_000)}`
        : `No reply after ${waitMs / 1000} s.`) + '\n\nUse read_session to check on it; its terminal shows if it is waiting for an approval.';
    },
  },
];
