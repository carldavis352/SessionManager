// What the Summary tab and Ask say about the manager's AI, as words (no page needed).
import type { AssistantInfo, SessionSummary } from '../../../src/shared/protocol/index.ts';
import { ago } from './sessions.ts';

/** Which AI is behind summaries and questions, or why there is none. */
export function assistantText(a: AssistantInfo | undefined): string {
  if (!a) return 'The manager\'s AI is not known yet.';
  if (!a.available) return (a.reason || 'The manager has no AI set up').replace(/[.]$/, '');
  const how = a.backend === 'api' ? 'the Anthropic API' : a.backend === 'claude-cli' ? 'Claude Code signed in on the manager' : (a.backend ?? 'an AI');
  return `${how}${a.model ? `, model ${a.model}` : ''}`;
}

/** The line under a summary: when it was made, by what, and what it stands in for. */
export function summaryMeta(s: SessionSummary, now: number): string {
  return [
    `Updated ${ago(s.updatedAt, now)}${s.model ? ` by ${s.model}` : ''}`,
    `covers ${s.coveredMessages} message${s.coveredMessages === 1 ? '' : 's'}`,
    s.olderMessagesRemoved ? 'older messages were replaced by it (the full conversation is still on the device)' : '',
  ].filter(Boolean).join('; ');
}
