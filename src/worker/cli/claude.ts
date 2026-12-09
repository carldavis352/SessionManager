// Claude Code: the worker chooses its conversation ID, so its transcript is found by name.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parseClaude } from '../../shared/transcripts/index.ts';
import { choiceArgs, findInDirs, promptArg, safeConversationId, subdirs } from './common.ts';
import type { Provider } from './types.ts';

const claudeChoice = choiceArgs('--model', level => ['--effort', level]);

// --add-dir takes every word after it until the next option, so it goes first and the option after
// it ends the list (a prompt straight after it would be taken for a folder).
const claudeDirs = (dirs: string[] = []) => (dirs.length ? ['--add-dir', ...dirs] : []);

export const claude: Provider = {
  name: 'claude',
  command: 'claude',
  launch(prompt, dirs, choice) {
    const id = randomUUID();
    return { args: [...claudeDirs(dirs), ...claudeChoice(choice), '--session-id', id, ...promptArg(prompt)], providerSessionId: id };
  },
  resume: (id, prompt, dirs, choice) => [...claudeDirs(dirs), ...claudeChoice(choice), '--resume', id, ...promptArg(prompt)],
  // Before the rest: --add-dir takes every word after it until the next option.
  instructions: text => ['--append-system-prompt', text],
  // Its name is optional: given, it is the word after it (remoteArgs puts an option after a bare one).
  remoteControl: name => (name ? ['--remote-control', name] : ['--remote-control']),
  // Before the rest, which always starts with an option: these two take every word after them until
  // the next one. A server given so replaces one of the same name set up for Claude.
  withTools: (args, tools) => ['--mcp-config', tools.claudeConfig, '--allowedTools', 'mcp__sessions', ...args],
  transcriptRoot: home => join(home, '.claude', 'projects'),
  async findTranscript({ home, providerSessionId }) {
    if (!safeConversationId(providerSessionId)) return undefined;
    const path = await findInDirs(await subdirs(this.transcriptRoot(home)), `${providerSessionId}.jsonl`);
    return path ? { path, providerSessionId } : undefined;
  },
  parse: parseClaude,
};
