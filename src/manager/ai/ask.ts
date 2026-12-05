// Questions answered from what the manager keeps: one session (its summary and latest messages), or
// every device and session (each one's summary or latest messages). The question and everything it
// is answered from go to the AI as data blocks, with secrets taken out and sizes capped.
import type { Store } from '../store/index.ts';
import type { AssistantBackend } from './assistant.ts';
import { Prompt, answerText } from './prompt.ts';
import type { SummaryService } from './summaries.ts';
import { ago, describeSession } from './world.ts';
import type { World } from './world.ts';

export const ASK_SESSION_SYSTEM = `You answer questions about one AI coding session for the person who runs it. You get the session's details, its running summary and its most recent messages, and the question. Answer from that material; if it doesn't contain the answer, say so plainly. Be brief and direct, in plain text.`;

export const ASK_ALL_SYSTEM = `You help a person keep track of AI coding sessions running across their computers. You get the current devices and sessions, with each session's status and its summary or latest messages, and the question. Answer from that material, naming the device and session you mean; if it doesn't contain the answer, say so plainly. Be brief and direct, in plain text.`;

/** What one answer to a question may be, at most. */
export const MAX_ANSWER_CHARS = 20_000;
export const MAX_QUESTION_CHARS = 4_000;

/** Of the sessions on every device, how much of one is sent, and how much of all of them. */
const PER_SESSION_CHARS = 8_000;
const ALL_SESSIONS_CHARS = 180_000;
const SESSION_RECENT_CHARS = 150_000;

export class Ask {
  private store: Store;
  private world: World;
  private summaries: SummaryService;

  constructor(store: Store, world: World, summaries: SummaryService) {
    this.store = store;
    this.world = world;
    this.summaries = summaries;
  }

  async session(backend: AssistantBackend, sessionId: string, question: string): Promise<string> {
    const session = this.world.session(sessionId);
    if (!session) throw new Error('Unknown session');
    const summary = this.store.chat.summary(sessionId);
    const recent = this.summaries.fitFromEnd(this.store.chat.messages(sessionId).slice(-60), SESSION_RECENT_CHARS);
    if (!summary && !recent.length) return 'This session has no conversation yet.';
    const request = new Prompt()
      .say('Answer the question about this session.')
      .data('session', describeSession(session, this.world))
      .data('summary', summary?.text ?? '')
      .say(summary ? '' : 'The session has no running summary yet.')
      .data('recent-messages', this.summaries.formatMessages(recent))
      .data('question', question, MAX_QUESTION_CHARS)
      .build(ASK_SESSION_SYSTEM);
    return answerText(await backend.complete({ ...request, effort: 'medium' }), MAX_ANSWER_CHARS);
  }

  async all(backend: AssistantBackend, question: string): Promise<string> {
    const now = Date.now();
    const sessions = this.world.sessions();
    // The sessions that were active most recently come first: if there are too many, the oldest are left out.
    const order = [...sessions].sort((a, b) => (b.lastActivityAt ?? b.createdAt).localeCompare(a.lastActivityAt ?? a.createdAt));
    const rank = new Map(order.map((s, i) => [s.id, i]));
    let budget = ALL_SESSIONS_CHARS;
    let left = 0;
    const blocks: string[] = [];
    for (const device of this.world.devices()) {
      const lines = [`Device ${device.name} (${device.platform}; ${device.connected ? 'connected' : `offline, last seen ${ago(device.lastSeen, now)}`}; ` +
        `CLIs: ${device.clis.join(', ') || 'none'})`];
      const mine = sessions.filter(s => s.deviceId === device.id).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
      if (!mine.length) lines.push('  No sessions.');
      for (const s of mine) {
        const summary = this.store.chat.summary(s.id);
        const body = summary
          ? `Summary:\n${summary.text}`
          : `Latest messages:\n${this.summaries.formatMessages(this.summaries.fitFromEnd(this.store.chat.messages(s.id).slice(-6), 6_000)) || '(none)'}`;
        const text = `${describeSession(s, this.world, now)}\n${body.slice(0, PER_SESSION_CHARS)}`;
        if (budget < text.length) { left++; continue; }
        budget -= text.length;
        lines.push(text);
      }
      blocks.push(lines.join('\n'));
    }
    const queued = this.world.queued();
    const request = new Prompt()
      .say('Answer the question about the devices and sessions below.')
      .data('devices-and-sessions', blocks.join('\n\n') || '(no devices have connected yet)')
      .say(left ? `${left} more session(s), the least recently active, are not shown here to keep this short.` : '')
      .say(queued ? `${queued} prompt(s) are queued for offline devices.` : '')
      .data('question', question, MAX_QUESTION_CHARS)
      .build(ASK_ALL_SYSTEM);
    return answerText(await backend.complete({ ...request, effort: 'medium' }), MAX_ANSWER_CHARS);
  }
}
