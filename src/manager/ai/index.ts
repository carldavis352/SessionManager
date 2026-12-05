// The manager's own AI (session summaries, questions across sessions, drafts of skills and commit
// messages, filing repositories): an interface only for now. It comes in a later version; until
// then the routes that need it answer 503 and the state says it is not available.
import type { AssistantInfo } from '../../shared/protocol/index.ts';

export interface AssistantBackend {
  name: string;
  model: string;
  /** One answer to a prompt. What comes back is data, never code or a command. */
  complete(request: { system: string; prompt: string; effort?: 'low' | 'medium' | 'high' }): Promise<string>;
}

export type Assistant = { available: true; backend: AssistantBackend } | { available: false; reason: string };

export function createAssistant(_config: Record<string, unknown>): Assistant {
  return { available: false, reason: 'Summaries and questions come in a later version.' };
}

export function assistantInfo(assistant: Assistant): AssistantInfo {
  return assistant.available
    ? { available: true, backend: assistant.backend.name, model: assistant.backend.model }
    : { available: false, reason: assistant.reason };
}
