// Codex: it picks its own conversation ID, found afterwards from the transcript it starts in the
// session's folder. Read-only in a folder it does not trust unless told it may edit there.
import { basename, join } from 'node:path';
import { edgeRecords, normPath, parseCodex, uuidPattern } from '../../shared/transcripts/index.ts';
import { codexHome, tomlSettings } from '../models.ts';
import { choiceArgs, filesIn, promptArg, safeConversationId, subdirs } from './common.ts';
import type { Provider, SessionTools } from './types.ts';

const codexChoice = choiceArgs('-m', level => ['-c', `model_reasoning_effort=${level}`]);
export const codexFile = new RegExp(`^rollout-.*(${uuidPattern})\\.jsonl$`, 'i');
const pad = (n: number) => String(n).padStart(2, '0');
const codexDirs = (dirs: string[] = []) => dirs.flatMap(dir => ['--add-dir', dir]);

/**
 * Codex is read-only in a folder that is not a git repository and that it has not been told to
 * trust. In its folders it may edit without asking, and asks before going beyond them, unless the
 * account's own config.toml (or the profile it names) sets these.
 */
async function codexEdits(home: string): Promise<string[]> {
  const file = join(codexHome(home), 'config.toml');
  const top = await tomlSettings(file);
  const own = { ...top, ...(top.profile ? await tomlSettings(file, `profiles.${top.profile}`) : {}) };
  return [
    ...(own.sandbox_mode ? [] : ['--sandbox', 'workspace-write']),
    ...(own.approval_policy ? [] : ['--ask-for-approval', 'on-request']),
  ];
}

// With a new version out Codex asks first whether to update, and a first prompt typed for it would
// answer that. Updating is the owner's to do, outside the app.
const codexNoUpdate = ['-c', 'check_for_update_on_startup=false'];

/** A TOML string for -c: a literal one ('…') unless it holds a quote itself (no escapes for cmd.exe to see). */
const tomlString = (text: string) => (/['\r\n]/.test(text) ? JSON.stringify(text) : `'${text}'`);

/** The session tools as Codex's settings for this run (they replace a `sessions` server set up for the account). */
function codexTools(tools: SessionTools, sessionId: string): string[] {
  const at = 'mcp_servers.sessions';
  // Codex gives its servers only a few of its own environment variables, so the session's goes in too.
  const env = { ...tools.env, SM_SESSION_ID: sessionId };
  return [
    '-c', `${at}.command=${tomlString(tools.command)}`,
    '-c', `${at}.args=[${tools.args.map(tomlString).join(',')}]`,
    '-c', `${at}.env={${Object.entries(env).map(([key, value]) => `${key}=${tomlString(value)}`).join(',')}}`,
    '-c', `${at}.enabled=true`,
    '-c', `${at}.default_tools_approval_mode='approve'`,
  ];
}

/** The ID and folder a Codex transcript records at its start, and when it was last written to. */
export async function codexMeta(path: string): Promise<{ id?: string; cwd?: string; startedAt: number; lastAt: number } | undefined> {
  try {
    const records = await edgeRecords(path);
    const meta = records.find(r => r?.type === 'session_meta')?.payload;
    const times = records.map(r => Date.parse(r?.timestamp)).filter(Number.isFinite);
    return {
      id: typeof meta?.id === 'string' ? meta.id : basename(path).match(codexFile)?.[1],
      cwd: typeof meta?.cwd === 'string' ? meta.cwd : undefined,
      startedAt: Date.parse(meta?.timestamp),
      lastAt: Math.max(0, ...times),
    };
  } catch {
    return undefined;
  }
}

/** Every day folder (year/month/day) under Codex's sessions folder. */
export async function codexDays(root: string): Promise<string[]> {
  const years = await subdirs(root);
  const months = (await Promise.all(years.map(subdirs))).flat();
  return (await Promise.all(months.map(subdirs))).flat();
}

export const codex: Provider = {
  name: 'codex',
  command: 'codex',
  launch: (prompt, dirs, choice) => ({ args: [...codexNoUpdate, ...codexChoice(choice), ...codexDirs(dirs), ...promptArg(prompt)] }),
  resume: (id, prompt, dirs, choice) => ['resume', ...codexNoUpdate, ...codexChoice(choice), ...codexDirs(dirs), id, ...promptArg(prompt)],
  // After `resume`, which takes them too.
  canEdit: async (home, args) => (args[0] === 'resume' ? ['resume', ...await codexEdits(home), ...args.slice(1)] : [...await codexEdits(home), ...args]),
  withTools: (args, tools, id) => (args[0] === 'resume' ? ['resume', ...codexTools(tools, id), ...args.slice(1)] : [...codexTools(tools, id), ...args]),
  // Where the account's own config keeps it read-only, it quits on --add-dir ("…because the
  // effective permissions do not allow additional writable roots"). A prompt is never '--add-dir'.
  withoutDirs: (output, args) => (/additional writable roots/i.test(output) && args.includes('--add-dir')
    ? args.filter((arg, i) => arg !== '--add-dir' && args[i - 1] !== '--add-dir')
    : undefined),
  transcriptRoot: home => join(codexHome(home), 'sessions'),
  async findTranscript({ home, cwd, providerSessionId, since, claimed }) {
    const root = this.transcriptRoot(home);
    if (providerSessionId) {
      if (!safeConversationId(providerSessionId)) return undefined;
      // Resumed conversations can be months old: every date folder, newest first.
      const wanted = `${providerSessionId.toLowerCase()}.jsonl`;
      for (const day of (await codexDays(root)).sort().reverse()) {
        const hit = (await filesIn(day)).find(f => f.toLowerCase().endsWith(wanted));
        if (hit) return { path: hit, providerSessionId };
      }
      return undefined;
    }
    // Date folders use local time: the launch day and the day before.
    const days = [0, 1].map(back => {
      const d = new Date(since - back * 86_400_000);
      return join(root, String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()));
    });
    for (const day of days) {
      for (const path of await filesIn(day)) {
        const match = basename(path).match(codexFile);
        if (!match || claimed.has(path)) continue;
        const meta = await codexMeta(path);
        if (!meta?.cwd || normPath(meta.cwd) !== normPath(cwd)) continue;
        if (meta.startedAt < since - 10_000) continue;
        return { path, providerSessionId: meta.id ?? match[1]! };
      }
    }
    return undefined;
  },
  parse: parseCodex,
};
