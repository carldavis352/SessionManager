// A session's whole conversation, read again from its CLI's own files, for the owner to copy or
// download. The manager keeps only the latest messages of a long one (the rest goes into its
// summary), and the worker only the latest few hundred, so neither has all of it. Read in bounded
// pieces, giving way to other work between them, so a long conversation never stalls the terminals.
import type { ChatMessage, ProviderName, ToolStep } from '../shared/protocol/index.ts';
import { JsonlTail, confined } from '../shared/transcripts/index.ts';
import type { Parser, Tail } from '../shared/transcripts/index.ts';
import type { Provider } from './cli/types.ts';
import { localPath } from './files/roots.ts';

/** Where a session's conversation is kept. `root`: the folder it must be in, where not its CLI's usual one. */
export interface ChatSource {
  provider: ProviderName;
  path: string;
  providerSessionId?: string;
  root?: string;
}

const breathe = () => new Promise<void>(resolve => setImmediate(resolve));

/** A tail of the whole file, from its start, kept inside `root`. */
export function wholeFileTail(path: string, parse: Parser, root: string): JsonlTail {
  return new JsonlTail(path, parse, { catchUpBytes: Number.MAX_SAFE_INTEGER, validate: async () => { await confined(root, path); } });
}

/** Every message a tail hands over, polling until it has nothing more, with a pause between polls. */
export async function readAll(tail: Tail): Promise<ChatMessage[]> {
  const all: ChatMessage[] = [];
  for (;;) {
    const batch = await tail.poll();
    if (batch.reset) all.length = 0;
    if (batch.steps?.length && all.length) {
      const last = all[all.length - 1]!;
      all[all.length - 1] = { ...last, steps: [...(last.steps ?? []), ...batch.steps] };
    }
    all.push(...batch.messages);
    if (!batch.more) return all;
    await breathe();
  }
}

/** A step as its line only: what it did, not what it was given or what came back (those can be large). */
function stepLine({ input: _input, output: _output, ...line }: ToolStep): ToolStep {
  return line;
}

/**
 * All of a conversation, from the start, with the steps taken after each message. `checked`: the
 * place came from the manager rather than this worker's own records, so it must be inside the
 * CLI's own folder for conversations.
 */
export async function wholeChat(provider: Provider, home: string, source: ChatSource, checked: boolean): Promise<ChatMessage[]> {
  const root = source.root ?? provider.transcriptRoot(home);
  if (!root) throw new Error('A terminal has no conversation to read.');
  // A network or device path is refused as text, before any file call; then it is read where it really is.
  const path = checked ? await confined(root, localPath(source.path, 'Conversation')) : localPath(source.path, 'Conversation');
  const tail = provider.tail && source.providerSessionId
    ? provider.tail({ path, providerSessionId: source.providerSessionId }, home)
    : wholeFileTail(path, provider.parse, root);
  // A call and its result come as two steps with the same ID, the result later: one line for both, where the call was.
  const byId = new Map<string, ToolStep>();
  return (await readAll(tail)).map(m => {
    const steps: ToolStep[] = [];
    for (const step of m.steps ?? []) {
      const had = byId.get(step.id);
      if (had) { Object.assign(had, stepLine(step)); continue; }
      const line = stepLine(step);
      byId.set(step.id, line);
      steps.push(line);
    }
    return {
      role: m.role,
      text: m.text,
      ...(m.timestamp ? { timestamp: m.timestamp } : {}),
      ...(steps.length ? { steps } : {}),
    };
  });
}
