// Grok: the worker chooses its conversation ID. It keeps a model and effort given as arguments as
// its default for later runs, so they go in its per-run config overlay instead.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ModelChoice } from '../../shared/protocol/index.ts';
import { parseGrok } from '../../shared/transcripts/index.ts';
import { tomlSettings } from '../models.ts';
import { findInDirs, promptArg, safeConversationId, subdirs } from './common.ts';
import type { Provider } from './types.ts';

/**
 * Grok writes a model and effort given as arguments (-m, --reasoning-effort) into its config.toml
 * as the default for every later run. Its config overlay (GROK_CONFIG, merged over config.toml for
 * that run only) sets them without writing anything.
 */
export function grokEnv(choice: ModelChoice, own = process.env.GROK_CONFIG): Record<string, string> {
  const models = { ...(choice.model ? { default: choice.model } : {}), ...(choice.effort ? { default_reasoning_effort: choice.effort } : {}) };
  if (!Object.keys(models).length) return {};
  let overlay: Record<string, any> = {};
  try {
    const parsed = JSON.parse(own ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) overlay = parsed;
  } catch { /* not JSON: replaced */ }
  return { GROK_CONFIG: JSON.stringify({ ...overlay, models: { ...(overlay.models ?? {}), ...models } }) };
}

/**
 * Grok asks before every edit unless told otherwise, and has no mode for edits alone. Each of the
 * session's folders gets an allow rule for edits under it, unless the account chose a mode itself
 * (`[ui] permission_mode` in its config.toml). A path that would read as more than one rule (with a
 * comma or parenthesis) or as a wider pattern than itself (with * ? [ ] { }) gets none.
 */
async function grokEdits(home: string, folders: string[]): Promise<string[]> {
  const ui = await tomlSettings(join(home, '.grok', 'config.toml'), 'ui');
  const own = ui.permission_mode;
  if (ui.yolo === 'true' || (own && own !== 'ask' && own !== 'default')) return [];
  return folders.filter(f => !/[,()*?[\]{}]/.test(f)).flatMap(f => ['--allow', `Edit(${f.replace(/\\/g, '/').replace(/\/+$/, '')}/**)`]);
}

export const grok: Provider = {
  name: 'grok',
  command: 'grok',
  launch(prompt) {
    const id = randomUUID();
    return { args: ['--session-id', id, ...promptArg(prompt)], providerSessionId: id };
  },
  resume: (id, prompt) => ['--resume', id, ...promptArg(prompt)],
  canEdit: async (home, args, folders) => [...await grokEdits(home, folders), ...args],
  env: choice => grokEnv(choice),
  transcriptRoot: home => join(home, '.grok', 'sessions'),
  async findTranscript({ home, providerSessionId }) {
    if (!safeConversationId(providerSessionId)) return undefined;
    const path = await findInDirs(await subdirs(this.transcriptRoot(home)), join(providerSessionId, 'chat_history.jsonl'));
    return path ? { path, providerSessionId } : undefined;
  },
  parse: parseGrok,
};
