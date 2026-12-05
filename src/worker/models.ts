// The models each AI CLI offers on this device, and the efforts they take, for choosing them from
// the dashboard. Codex, Grok and Hermes keep the list they last fetched in a file of their own,
// which is read as it is (only names and efforts are taken from it); Claude takes names for its
// latest models, which stay the same as new models come out. agy keeps none, so the worker asks it
// now and then and keeps the answer in its data folder (agy-models.json).
//
// Everything here is asynchronous and read again only when a file changes: the device's details
// are looked at every minute, and one worker serves every terminal on its computer.
import { spawn } from 'node:child_process';
import { readFile as readText, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { CliInfo, ModelOption, ProviderName } from '../shared/protocol/index.ts';
import { effortPattern, modelPattern } from '../shared/protocol/index.ts';
import { agyHome, agySaysSignedOut, groupAgyModels, hermesHome, parseAgyModelList } from '../shared/transcripts/index.ts';
import { childEnv } from '../shared/executables.ts';
import { readJson, writeJsonAtomic } from '../shared/files.ts';

export type ModelList = Pick<CliInfo, 'models' | 'efforts' | 'defaultModel' | 'defaultEffort'>;

const CLAUDE_MODELS: ModelOption[] = [
  { id: 'fable', name: 'Fable (latest)' },
  { id: 'opus', name: 'Opus (latest)' },
  { id: 'sonnet', name: 'Sonnet (latest)' },
  { id: 'haiku', name: 'Haiku (latest)' },
];
// As `claude --help` lists them, and Hermes's `--reasoning`.
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const HERMES_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

// Read again only when the file changes.
const cache = new Map<string, { mtimeMs: number; size: number; value: unknown }>();

async function readCached<T>(path: string, parse: (text: string) => T): Promise<T | undefined> {
  try {
    const s = await stat(path);
    const hit = cache.get(path);
    if (hit && hit.mtimeMs === s.mtimeMs && hit.size === s.size) return hit.value as T;
    const value = parse((await readText(path, 'utf8')).replace(/^﻿/, ''));
    cache.set(path, { mtimeMs: s.mtimeMs, size: s.size, value });
    return value;
  } catch {
    return undefined;
  }
}

const json = (text: string): any => JSON.parse(text);
const isModel = (id: unknown): id is string => typeof id === 'string' && modelPattern.test(id);
const isEffort = (e: unknown): e is string => typeof e === 'string' && effortPattern.test(e);
const effortsOf = (list: unknown[]) => [...new Set(list.filter((e): e is string => typeof e === 'string' && effortPattern.test(e)))];
/** Every effort any of the models takes, in the order they first come. */
const allEfforts = (models: ModelOption[]) => [...new Set(models.flatMap(m => m.efforts ?? []))];

/** Codex's own folder: CODEX_HOME moves it, for the account the worker itself runs as. */
export const codexHome = (home: string): string =>
  (process.env.CODEX_HOME?.trim() && home === homedir() ? process.env.CODEX_HOME.trim() : join(home, '.codex'));

/** The plain `key = value` settings in one table of a TOML file (its top, before any table, when none is named). */
export async function tomlSettings(path: string, table = ''): Promise<Record<string, string>> {
  let text: string;
  try { text = await readText(path, 'utf8'); } catch { return {}; }
  const found: Record<string, string> = {};
  let current = '';
  for (const line of text.split(/\r?\n/)) {
    const header = line.match(/^\s*\[\[?\s*([^\]]*?)\s*\]/);
    if (header) { current = header[1]!.replace(/["'\s]/g, ''); continue; }
    const setting = current === table && line.match(/^\s*([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s#]+))/);
    if (setting) found[setting[1]!] = setting[2] ?? setting[3] ?? setting[4]!;
  }
  return found;
}

async function claudeModels(home: string): Promise<ModelList> {
  const settings = await readCached(join(home, '.claude', 'settings.json'), json);
  const own = settings?.model;
  // Its effort is `effortLevel`, unless `modelSettings` sets one for some models: which of those it
  // uses depends on the model the alias stands for, which only its conversation tells (SessionInfo.ran).
  const perModel = Object.values(settings?.modelSettings ?? {}).some((m: any) => m?.effortLevel);
  return {
    models: CLAUDE_MODELS, efforts: CLAUDE_EFFORTS, ...(isModel(own) ? { defaultModel: own } : {}),
    ...(!perModel && isEffort(settings?.effortLevel) ? { defaultEffort: settings.effortLevel } : {}),
  };
}

async function codexModels(home: string): Promise<ModelList> {
  const dir = codexHome(home);
  const list = (await readCached(join(dir, 'models_cache.json'), json))?.models;
  // The ones Codex itself offers to choose from (`visibility: "list"`).
  const models: ModelOption[] = (Array.isArray(list) ? list : [])
    .filter(m => isModel(m?.slug) && (m.visibility === undefined || m.visibility === 'list'))
    .map(m => ({
      id: m.slug,
      ...(typeof m.display_name === 'string' && m.display_name !== m.slug ? { name: m.display_name } : {}),
      efforts: effortsOf((Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : []).map((l: any) => l?.effort)),
    }));
  // Its model and effort when none is chosen: at the top of config.toml, before any [section].
  const config = await readCached(join(dir, 'config.toml'), text => {
    const top = text.split(/^\s*\[/m)[0]!;
    return {
      model: top.match(/^\s*model\s*=\s*["']([^"']+)["']/m)?.[1],
      effort: top.match(/^\s*model_reasoning_effort\s*=\s*["']([^"']+)["']/m)?.[1],
    };
  });
  return {
    ...(models.length ? { models, efforts: allEfforts(models) } : {}),
    ...(isModel(config?.model) ? { defaultModel: config!.model } : {}),
    ...(isEffort(config?.effort) ? { defaultEffort: config!.effort } : {}),
  };
}

async function grokModels(home: string): Promise<ModelList> {
  const list = (await readCached(join(home, '.grok', 'models_cache.json'), json))?.models;
  const models: ModelOption[] = Object.values(list && typeof list === 'object' ? list : {})
    .map((m: any) => m?.info)
    .filter(info => isModel(info?.id) && info.hidden !== true)
    .map(info => ({
      id: info.id,
      ...(typeof info.name === 'string' && info.name !== info.id ? { name: info.name } : {}),
      // Listed from the most effort down; offered from the least up.
      efforts: effortsOf((Array.isArray(info.reasoning_efforts) ? info.reasoning_efforts : []).map((e: any) => e?.value)).reverse(),
    }));
  return models.length ? { models, efforts: allEfforts(models) } : {};
}

async function hermesModels(home: string): Promise<ModelList> {
  const dir = hermesHome(home);
  // The provider it is set up with and its model, from the `model:` block of config.yaml, and its
  // effort from the `agent:` block.
  const config = await readCached(join(dir, 'config.yaml'), text => {
    const blockOf = (name: string) => text.match(new RegExp(`^${name}:[ \\t]*\\r?\\n((?:[ \\t]+.*\\r?\\n?)*)`, 'm'))?.[1] ?? '';
    const value = (block: string, key: string) => block.match(new RegExp(`^[ \\t]+${key}:[ \\t]*["']?([^"'\\r\\n#]+?)["']?[ \\t]*(?:#.*)?$`, 'm'))?.[1];
    const model = blockOf('model');
    return { model: value(model, 'default'), provider: value(model, 'provider'), effort: value(blockOf('agent'), 'reasoning_effort') };
  });
  const cached = config?.provider ? (await readCached(join(dir, 'provider_models_cache.json'), json))?.[config.provider]?.models : undefined;
  const models: ModelOption[] = (Array.isArray(cached) ? cached : [])
    .map(m => (typeof m === 'string' ? m : m?.id))
    .filter(isModel)
    .map(id => ({ id }));
  return {
    ...(models.length ? { models } : {}), efforts: HERMES_EFFORTS,
    ...(isModel(config?.model) ? { defaultModel: config!.model } : {}),
    ...(isEffort(config?.effort) ? { defaultEffort: config!.effort } : {}),
  };
}

// ---- agy: asked now and then, the answer kept -------------------------------------------------

interface AgyModelsFile {
  at: string;
  version?: string;
  signedIn: boolean;
  models?: { id: string; name: string }[];
}

export const agyModelsFile = (dataDir: string): string => join(dataDir, 'agy-models.json');

async function readAgyFile(dataDir: string): Promise<AgyModelsFile | undefined> {
  const saved = await readJson(agyModelsFile(dataDir));
  return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved as AgyModelsFile : undefined;
}

/**
 * The models agy offers, grouped by model with their efforts, as it last listed them. The app's
 * default is Gemini 4 Argon wherever agy offers it, else agy's own (by name, in its settings.json).
 */
export async function agyModels(home: string, dataDir: string): Promise<ModelList> {
  const saved = await readAgyFile(dataDir);
  const listed = (Array.isArray(saved?.models) ? saved.models : [])
    .filter(m => typeof m?.id === 'string' && typeof m?.name === 'string');
  const own = (await readCached(join(agyHome(home), 'settings.json'), json))?.model;
  return groupAgyModels(listed, own);
}

/** Whether agy was signed in when last asked for its models; undefined before it has been asked. */
export async function agySignedIn(dataDir: string): Promise<boolean | undefined> {
  const saved = await readAgyFile(dataDir);
  return typeof saved?.signedIn === 'boolean' ? saved.signedIn : undefined;
}

let version: string | undefined;

/** agy's version, as `agy --version` last said. */
export const agyVersion = (): string | undefined => version;

export type AgyRun = (path: string, args: string[], timeoutMs: number) => Promise<{ out: string; signedOut: boolean }>;

/**
 * Asks agy for its version and models and keeps them: every few hours while it is signed in, every
 * time while it is not (so a sign-in is noticed), after it updates, and whenever `everyMs` is 0
 * (Check now). Where agy is not signed in, `agy models` starts its sign-in and waits for it: that is
 * stopped at once, and noted.
 */
export async function refreshAgyModels(path: string, _home: string, dataDir: string, run: AgyRun = runAgy, everyMs = 6 * 3600_000): Promise<void> {
  const saved = await readAgyFile(dataDir);
  const said = (await run(path, ['--version'], 15_000).catch(() => undefined))?.out.trim().split('\n').at(-1)?.trim();
  if (said && /^[\w.+-]{1,40}$/.test(said)) version = said;
  // Asked again sooner after an update, which can bring models.
  if (saved?.signedIn && saved.version === version && Date.now() - Date.parse(saved.at) < everyMs) return;
  const answer = await run(path, ['models'], 60_000).catch(() => undefined);
  if (!answer) return;
  const models = parseAgyModelList(answer.out);
  if (!answer.signedOut && !models.length) return; // something else went wrong: keep what there was
  const next: AgyModelsFile = {
    at: new Date().toISOString(), ...(version ? { version } : {}), signedIn: !answer.signedOut, ...(models.length ? { models } : {}),
  };
  await writeJsonAtomic(agyModelsFile(dataDir), next);
}

/** Runs agy without a window and with the sessions' environment; stopped at once when it says it is signed out. */
export function runAgy(path: string, args: string[], timeoutMs: number): Promise<{ out: string; signedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const shim = /\.(cmd|bat)$/i.test(path);
    // A Windows shim needs cmd.exe; these arguments are fixed words.
    const [file, argv] = shim ? [process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', path, ...args]] : [path, args];
    const child = spawn(file, argv, { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let signedOut = false;
    const timer = setTimeout(() => { child.kill(); reject(new Error('agy did not answer in time')); }, timeoutMs);
    const take = (d: Buffer) => {
      if (out.length < 200_000) out += d.toString('utf8');
      if (!signedOut && agySaysSignedOut(out)) { signedOut = true; child.kill(); }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', () => { clearTimeout(timer); resolve({ out, signedOut }); });
  });
}

// ---- All of them ------------------------------------------------------------------------------

const readers: Partial<Record<ProviderName, (home: string, dataDir: string) => Promise<ModelList>>> = {
  claude: claudeModels, codex: codexModels, grok: grokModels, hermes: hermesModels, agy: agyModels,
};

/** What an AI CLI offers here; nothing for a terminal, or where it keeps no list. */
export async function cliModels(provider: ProviderName, home: string, dataDir: string): Promise<ModelList> {
  try {
    return (await readers[provider]?.(home, dataDir)) ?? {};
  } catch {
    return {};
  }
}
