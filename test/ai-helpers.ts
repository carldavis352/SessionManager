// A model that answers as told and remembers what it was asked: no real Claude CLI or API is ever called.
import type { AssistantBackend, CompletionRequest } from '../src/manager/ai/assistant.ts';
import type { Assistant } from '../src/manager/ai/assistant.ts';

export type Reply = string | ((request: CompletionRequest) => string | Promise<string>);

export function fakeAi(reply: Reply = 'An answer.') {
  const calls: CompletionRequest[] = [];
  const backend: AssistantBackend = {
    name: 'claude-cli', model: 'fake-model',
    async complete(request) {
      calls.push(request);
      return typeof reply === 'function' ? reply(request) : reply;
    },
  };
  const assistant: Assistant = { available: true, backend };
  return { backend, calls, assistant, last: () => calls.at(-1)! };
}

/** A secret-shaped word, built at run time so no scanner takes it for a real one. */
export const fakeSecret = (): string => ['k8Fz', '2q9x', 'Pw7'].join('');
export const fakeToken = (): string => 'ghp_' + 'x'.repeat(36);
