// The model behind summaries, questions and drafts. Two backends:
// - claude-cli: the Claude Code CLI already signed in on the manager machine, run headless with no
//   tools (it uses that login's plan, no API key needed).
// - api: the Anthropic API through the official SDK (needs ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN).
// What comes back is text for people to read: it is data, never code or a command.
import { spawn } from 'node:child_process';
import Anthropic from '@anthropic-ai/sdk';
import type { AssistantInfo } from '../../shared/protocol/index.ts';
import { childEnv, findExecutable, resolveLaunch } from '../../shared/executables.ts';
import type { Launch } from '../../shared/executables.ts';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface CompletionRequest {
  /** The standing instructions: written here, never from outside. */
  system: string;
  /** What is asked, with everything that came from outside in delimited data blocks (prompt.ts). */
  prompt: string;
  effort: Effort;
}

export interface AssistantBackend {
  name: 'claude-cli' | 'api';
  model: string;
  complete(request: CompletionRequest): Promise<string>;
}

export interface AssistantConfig {
  /** auto: the API when ANTHROPIC_API_KEY/AUTH_TOKEN is set, else the Claude CLI if installed. */
  backend?: 'auto' | 'claude-cli' | 'api' | 'off';
  model?: string;
  timeoutMs?: number;
}

export type Assistant = { available: true; backend: AssistantBackend } | { available: false; reason: string };

export const DEFAULT_MODEL = 'claude-opus-5-5';
const DEFAULT_TIMEOUT_MS = 180_000;
/** An answer is text a person reads; a runaway one is cut off rather than held in memory. */
const MAX_REPLY_CHARS = 400_000;

/** Models that accept the server-side refusal fallback ("default" routing). */
const FALLBACK_MODELS = new Set(['claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
/** What an older CLI is asked for when it does not know the configured model name. */
const CLI_FALLBACK_MODEL = 'opus';

/** The effort a model takes: the biggest levels are for the biggest models, the smallest model has none. */
export function effortFor(model: string, effort: Effort): Effort | undefined {
  if (/haiku/i.test(model)) return undefined;
  if ((effort === 'xhigh' || effort === 'max') && !/opus|fable/i.test(model)) return 'high';
  return effort;
}

export interface Deps {
  env: NodeJS.ProcessEnv;
  findClaude: () => Promise<Launch | undefined>;
  cwd: string;
  /** For tests: the client the API backend uses. */
  client?: Anthropic;
}

/**
 * How to start the Claude CLI here, without cmd.exe: an npm-installed one on Windows (a .cmd shim)
 * is started as what it runs (node with its script), as the worker does. A .cmd that is not such a
 * shim is not used at all: cmd.exe would re-parse the arguments.
 */
export async function findClaudeCli(): Promise<Launch | undefined> {
  const file = await findExecutable('claude');
  if (!file) return undefined;
  const launch = await resolveLaunch(file);
  return launch.viaCmd ? undefined : launch;
}

export async function createAssistant(config: AssistantConfig, cwd: string,
  deps: Deps = { env: process.env, findClaude: findClaudeCli, cwd }): Promise<Assistant> {
  const model = config.model ?? DEFAULT_MODEL;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const backend = config.backend ?? 'auto';
  if (backend === 'off') return { available: false, reason: 'The manager\'s AI is turned off in manager.json.' };
  const hasApiKey = !!(deps.env.ANTHROPIC_API_KEY || deps.env.ANTHROPIC_AUTH_TOKEN);
  if (backend === 'api' || (backend === 'auto' && hasApiKey)) {
    if (!hasApiKey) return { available: false, reason: 'The API backend needs ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN) set for the manager.' };
    return { available: true, backend: anthropicApi(model, deps.client ?? new Anthropic({ timeout: timeoutMs })) };
  }
  const cli = await deps.findClaude();
  if (cli) return { available: true, backend: claudeCli(cli, model, timeoutMs, deps.cwd, runCli, deps.env) };
  return {
    available: false,
    reason: 'Install Claude Code and sign in on the manager machine, or set ANTHROPIC_API_KEY for the manager.',
  };
}

export function assistantInfo(assistant: Assistant): AssistantInfo {
  return assistant.available
    ? { available: true, backend: assistant.backend.name, model: assistant.backend.model }
    : { available: false, reason: assistant.reason };
}

// ---- Claude Code CLI ------------------------------------------------------------

/**
 * What every run of the Claude CLI here is given besides its tools: none of the account's
 * customizations (CLAUDE.md, hooks, plugins, skills), no MCP servers, no slash commands, and
 * anything not allowed outright is refused instead of asked (nobody is there to answer).
 */
export const CLAUDE_LOCKDOWN = ['--safe-mode', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--disable-slash-commands'];

/** The arguments of one headless run: no tools, nothing of the account's set-up, nothing kept in its history. */
export function cliArgs(model: string, request: CompletionRequest): string[] {
  const effort = effortFor(model, request.effort);
  return [
    '-p',
    '--model', model,
    ...(effort ? ['--effort', effort] : []),
    '--tools', '',                // no tools: it only reads what it is sent
    ...CLAUDE_LOCKDOWN,
    '--no-session-persistence',   // keep these out of the user's Claude history
    '--output-format', 'text',
    '--system-prompt', request.system,
  ];
}

/**
 * The environment of the CLI: no Session Manager settings (SM_*), no parent-session markers, and
 * no tokens or keys, except the one that is its sign-in (a manager on a server has no browser to
 * sign in with). Without ANTHROPIC_API_KEY it uses the login, not an API plan.
 */
export function cliEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out = childEnv(env);
  for (const key of Object.keys(out)) {
    if (key.toUpperCase() === 'CLAUDE_CODE_OAUTH_TOKEN') continue;
    if (/(?:token|secret|passw|credential|api[_-]?key|auth)/i.test(key)) delete out[key];
  }
  return out;
}

export type RunCli = (launch: Launch, args: string[], input: string, timeoutMs: number, cwd: string, env: Record<string, string>) => Promise<string>;

export function claudeCli(launch: Launch, model: string, timeoutMs: number, cwd: string, run: RunCli = runCli, env: NodeJS.ProcessEnv = process.env): AssistantBackend {
  const backend: AssistantBackend = {
    name: 'claude-cli',
    model,
    async complete(request) {
      const go = () => run(launch, cliArgs(backend.model, request), request.prompt, timeoutMs, cwd, cliEnv(env));
      try {
        return await go();
      } catch (e) {
        // A CLI older than the model refuses the name. Its own "opus" alias is the newest Opus it
        // knows, so use that from now on rather than failing every call.
        const unknownModel = /model catalog|unrecognized_model|unknown model|invalid model/i.test((e as Error).message);
        if (!unknownModel || backend.model === CLI_FALLBACK_MODEL) throw e;
        console.log(`Claude CLI does not know the model "${backend.model}"; using its "${CLI_FALLBACK_MODEL}" alias instead. Update Claude Code on this machine to use the newer model.`);
        backend.model = CLI_FALLBACK_MODEL;
        return go();
      }
    },
  };
  return backend;
}

/** Runs the program with an argument array (never a shell), the prompt on its standard input. */
export function runCli(launch: Launch, args: string[], input: string, timeoutMs: number, cwd: string, env: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, [...launch.args, ...args], { cwd, env, windowsHide: true, shell: false });
    let out = '';
    let err = '';
    let done = false;
    const finish = (then: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      then();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(() => reject(new Error(`Claude CLI did not finish within ${Math.round(timeoutMs / 1000)}s`)));
    }, timeoutMs);
    timer.unref?.();
    child.stdout.setEncoding('utf8').on('data', d => {
      if (out.length < MAX_REPLY_CHARS) out += d;
      else child.kill();
    });
    child.stderr.setEncoding('utf8').on('data', d => { if (err.length < 4_000) err += d; });
    child.on('error', e => finish(() => reject(e)));
    child.on('close', code => finish(() => {
      if (code === 0 && out.trim()) return resolve(out.trim().slice(0, MAX_REPLY_CHARS));
      reject(new Error(`Claude CLI failed (exit ${code}): ${(err || out).trim().slice(0, 500) || 'no output'}`));
    }));
    child.stdin.on('error', () => {}); // reported through 'close'
    child.stdin.end(input);
  });
}

// ---- Anthropic API ----------------------------------------------------------------

export function anthropicApi(model: string, client: Anthropic): AssistantBackend {
  return {
    name: 'api',
    model,
    async complete({ system, prompt, effort }) {
      const fallback = FALLBACK_MODELS.has(model);
      const level = effortFor(model, effort);
      let response: Anthropic.Beta.BetaMessage;
      try {
        response = await client.beta.messages.create({
          model,
          max_tokens: 16000,
          system,
          messages: [{ role: 'user', content: prompt }],
          ...(level ? { output_config: { effort: level } } : {}),
          // If a safety classifier declines, the API retries on a suitable model in the same call.
          ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        });
      } catch (e) {
        if (e instanceof Anthropic.AuthenticationError) throw new Error('The Anthropic API key was rejected.');
        if (e instanceof Anthropic.RateLimitError) throw new Error('Anthropic API rate limit reached; try again shortly.');
        if (e instanceof Anthropic.APIError) throw new Error(`Anthropic API error ${e.status ?? ''}: ${e.message}`);
        throw e;
      }
      if (response.stop_reason === 'refusal') {
        const category = response.stop_details?.category;
        throw new Error(`Claude declined this request${category ? ` (${category})` : ''}.`);
      }
      const text = response.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('\n').trim();
      if (!text) throw new Error(`Claude returned no text (stop reason: ${response.stop_reason}).`);
      return text.slice(0, MAX_REPLY_CHARS);
    },
  };
}
