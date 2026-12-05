// A new Claude conversation that holds another up to and including one of its messages, for a
// session to resume. Claude cuts it itself (--fork-session with --resume-session-at), which only its
// print mode takes, so the copy ends with one short exchange of its own (FORK_NOTE and its answer).
import { spawn as spawnProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { childEnv } from '../../shared/executables.ts';
import { uuidRegex } from '../../shared/transcripts/index.ts';
import type { Provider } from '../cli/types.ts';
import { modelChoice } from './launch.ts';
import { resolveCommand } from './shim.ts';

/** Runs a CLI to the end outside a terminal; throws if it fails. */
export type RunCli = (file: string, args: string[], cwd: string) => Promise<void>;

export const FORK_NOTE = 'This conversation was forked from the dashboard at this point. Reply with just: Forked';
const FORK_MS = 5 * 60_000;

export const runCli: RunCli = async (path, args, cwd) => {
  const command = await resolveCommand(path, args);
  return new Promise((resolve, reject) => {
    const child = spawnProcess(command.file, command.args, { cwd, env: childEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    const keep = (d: string) => { said = (said + d).slice(-4_000); };
    child.stdout!.setEncoding('utf8').on('data', keep);
    child.stderr!.setEncoding('utf8').on('data', keep);
    const timer = setTimeout(() => { child.kill(); reject(new Error('Claude did not make the fork within 5 minutes')); }, FORK_MS);
    child.on('error', e => { clearTimeout(timer); reject(new Error(`Claude could not be started: ${e.message}`)); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) return resolve();
      const last = said.split('\n').filter(line => line.trim()).slice(-3).join(' ').slice(-400);
      reject(new Error(`Claude could not make the fork (exit ${code})${last ? `: ${last}` : ''}`));
    });
  });
};

export interface ForkRequest { provider?: unknown; cwd?: unknown; from?: unknown; at?: unknown; model?: unknown }

/** The arguments for Claude's fork turn, after checking every part of the request. Returns them with the new ID. */
export function forkArgs(request: ForkRequest): { id: string; args: string[] } {
  if (request.provider !== 'claude') throw new Error('Only a Claude conversation can be cut at one of its messages.');
  if (typeof request.from !== 'string' || !uuidRegex.test(request.from) || typeof request.at !== 'string' || !uuidRegex.test(request.at)) {
    throw new Error('That is not a conversation and one of its messages.');
  }
  // With its own model, as the rest of it was written; a name it would not take is left out.
  let model: string | undefined;
  try { model = modelChoice({ model: request.model }).model; } catch { model = undefined; }
  const id = randomUUID();
  return { id, args: ['-p', '--resume', request.from, '--fork-session', '--session-id', id, '--resume-session-at', request.at, ...(model ? ['--model', model] : []), FORK_NOTE] };
}

/** Makes the fork with Claude at `cliPath` in `cwd` (an approved folder) and checks it was written. Returns its ID. */
export async function forkConversation(request: ForkRequest, cliPath: string, cwd: string, run: RunCli, claude: Provider, home: string): Promise<string> {
  const { id, args } = forkArgs(request);
  await run(cliPath, args, cwd);
  const made = await claude.findTranscript({ home, cwd, providerSessionId: id, since: Date.now(), claimed: new Set(), claimedIds: new Set() });
  if (!made) throw new Error('Claude did not make the fork.');
  return id;
}
