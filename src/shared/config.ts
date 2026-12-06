// Where Session Manager keeps its files, and its two config files (manager.json, worker.json):
// read, checked, and overridden by SM_* environment variables. A config that is wrong stops the
// program with a message that says which file, which setting and what it should be.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { isFullPath } from './executables.ts';
import { ensurePrivateDir, writeJsonAtomic } from './files.ts';
import type { OverseerInfo } from './protocol/index.ts';
import { proxyRange } from './proxies.ts';
import type { RemoteConfig } from './remoteconfig.ts';
import { remoteSettings } from './remoteconfig.ts';

type Env = Record<string, string | undefined>;

/** Config, state and database live here: SM_DATA_DIR, or ~/.session-manager. */
export const dataDir = (env: Env = process.env): string => env.SM_DATA_DIR?.trim() || join(homedir(), '.session-manager');

/** A path with a leading ~ meaning the home folder. */
export function expandHome(path: string, home = homedir()): string {
  if (path === '~') return home;
  return /^~[/\\]/.test(path) ? join(home, path.slice(2)) : path;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/**
 * Where JSON.parse stopped, as " (line 3, column 7)": from the position its message gives (or the
 * line and column, where it gives those instead). Never any of the text, which may hold a token.
 */
function jsonErrorPlace(text: string, message: string): string {
  const at = /\bposition (\d+)/.exec(message);
  if (at) {
    const before = text.slice(0, Number(at[1]));
    return ` (line ${before.split('\n').length}, column ${before.length - before.lastIndexOf('\n')})`;
  }
  const lc = /\bline (\d+),? column (\d+)/.exec(message);
  return lc ? ` (line ${lc[1]}, column ${lc[2]})` : '';
}

/** A config file's settings: {} when there is no file; an error when it is not a JSON object. */
export async function readConfigFile(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new ConfigError(`Cannot read ${path}: ${(e as Error).message}`);
  }
  let value: unknown;
  try {
    text = text.replace(/^﻿/, '');
    value = JSON.parse(text);
  } catch (e) {
    // Only where: the parser's own message can quote the file's text, and a token with it.
    throw new ConfigError(`${path} is not valid JSON${jsonErrorPlace(text, (e as Error).message)}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConfigError(`${path} must hold a JSON object ({ … })`);
  return value as Record<string, unknown>;
}

/** Reads settings of one file, collecting every problem so they can be reported together. */
class Settings {
  problems: string[] = [];
  private file: Record<string, unknown>;
  private env: Env;
  constructor(file: Record<string, unknown>, env: Env) {
    this.file = file;
    this.env = env;
  }
  private raw(key: string, envName: string): { value: unknown; from: string } {
    const fromEnv = this.env[envName];
    return fromEnv !== undefined && fromEnv !== '' ? { value: fromEnv, from: envName } : { value: this.file[key], from: `"${key}"` };
  }
  string(key: string, envName: string): string | undefined {
    const { value, from } = this.raw(key, envName);
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') { this.problems.push(`${from} must be text`); return undefined; }
    return value.trim() || undefined;
  }
  bool(key: string, envName: string, fallback: boolean): boolean {
    const { value, from } = this.raw(key, envName);
    if (value === undefined) return fallback;
    if (typeof value === 'boolean') return value;
    if (value === '1' || value === 'true') return true;
    if (value === '0' || value === 'false') return false;
    this.problems.push(`${from} must be true or false`);
    return fallback;
  }
  int(key: string, envName: string, fallback: number, min: number, max: number): number {
    const { value, from } = this.raw(key, envName);
    if (value === undefined) return fallback;
    const n = typeof value === 'string' ? Number(value) : value;
    if (!Number.isInteger(n) || (n as number) < min || (n as number) > max) {
      this.problems.push(`${from} must be a whole number from ${min} to ${max}`);
      return fallback;
    }
    return n as number;
  }
  /** Addresses or ranges (proxies.ts); from the environment, separated by commas or spaces (IPv6 has colons). */
  addresses(key: string, envName: string): string[] {
    const { value, from } = this.raw(key, envName);
    if (value === undefined) return [];
    const list = typeof value === 'string' && from === envName ? value.split(/[\s,]+/).filter(Boolean)
      : Array.isArray(value) && value.every(v => typeof v === 'string') ? value.map(v => v.trim()).filter(Boolean) : undefined;
    if (!list) {
      this.problems.push(`${from} must be a list of addresses or ranges, like ["192.168.1.5", "10.0.10.0/24"]`);
      return [];
    }
    const bad = list.filter(a => !proxyRange(a));
    if (bad.length) {
      this.problems.push(`${from}: ${bad.map(b => JSON.stringify(b.slice(0, 60))).join(', ')} is not a proxy address or range to believe (like 192.168.1.5 or 10.0.10.0/24; not loopback, not wider than /8 or IPv6 /16)`);
    }
    return list.filter(a => proxyRange(a));
  }
  oneOf<T extends string>(key: string, envName: string, values: readonly T[], fallback: T): T {
    const value = this.string(key, envName);
    if (value === undefined) return fallback;
    if (values.includes(value as T)) return value as T;
    this.problems.push(`"${key}" must be one of ${values.join(', ')} (it is "${value}")`);
    return fallback;
  }
  list(key: string, envName: string): string[] {
    const { value, from } = this.raw(key, envName);
    if (value === undefined) return [];
    // From the environment: one string, separated like PATH.
    if (typeof value === 'string' && from === envName) return value.split(delimiter).map(s => s.trim()).filter(Boolean);
    if (!Array.isArray(value) || !value.every(v => typeof v === 'string')) { this.problems.push(`${from} must be a list of folders`); return []; }
    return value.map(v => v.trim()).filter(Boolean);
  }
  require(ok: boolean, problem: string): void {
    if (!ok) this.problems.push(problem);
  }
  done(path: string, hint = ''): void {
    if (this.problems.length) throw new ConfigError(`${path} has problems:\n- ${this.problems.join('\n- ')}${hint ? `\n${hint}` : ''}`);
  }
}

// ---- Worker ----------------------------------------------------------------------------------

export interface WorkerConfig {
  /** The manager's worker socket, e.g. ws://manager.example.ts.net:7400/worker. */
  managerUrl: string;
  token: string;
  /** Folders sessions may run in (a leading ~ is the home folder). Nothing outside these is allowed. */
  roots: string[];
  deviceName?: string;
  /** Sessions started outside the app, shown read-only. approved: those inside `roots`. all: every one. off: none. */
  discover: 'approved' | 'all' | 'off';
  /** Allows a plain command line on this device from the dashboard. It is not confined to `roots`. Off unless set. */
  terminals: boolean;
  /** Where pictures and files sent for a session are saved (a full path; a leading ~ is the home folder). Downloads unless set. */
  uploadFolder?: string;
  /** Lets the owner give an AI session here the session tools. false: none can be given them on this computer. */
  sessionTools: boolean;
}

export const workerConfigPath = (env: Env = process.env): string => env.SM_WORKER_CONFIG?.trim() || join(dataDir(env), 'worker.json');

/** `paired`: this computer has a device token of its own (`session-manager worker join`), so it needs no shared token. */
export async function loadWorkerConfig(path = workerConfigPath(), env: Env = process.env, options: { paired?: boolean } = {}): Promise<WorkerConfig> {
  const s = new Settings(await readConfigFile(path), env);
  const managerUrl = s.string('managerUrl', 'SM_MANAGER_URL') ?? '';
  const token = s.string('token', 'SM_TOKEN') ?? '';
  const roots = s.list('roots', 'SM_ROOTS').map(r => expandHome(r));
  const relative = roots.filter(r => !isFullPath(r));
  s.require(!!managerUrl, '"managerUrl" is missing (the manager\'s address, like ws://manager.example.ts.net:7400/worker)');
  s.require(!managerUrl || /^wss?:\/\/[^\s/]+/.test(managerUrl), '"managerUrl" must start with ws:// or wss://');
  s.require(!!token || !!options.paired, '"token" is missing (the worker token from the manager), and this computer has not joined with a pairing code: run session-manager worker join <manager> <code>');
  s.require(roots.length > 0, '"roots" is missing (the folders sessions may run in)');
  s.require(!relative.length, `"roots" must be full paths (like ${process.platform === 'win32' ? 'C:\\work' : '/home/alex/work'} or ~/work), not ${relative.map(r => JSON.stringify(r.slice(0, 200))).join(', ')}`);
  const uploadText = s.string('uploadFolder', 'SM_UPLOAD_FOLDER');
  const uploadFolder = uploadText ? expandHome(uploadText) : undefined;
  s.require(!uploadFolder || isFullPath(uploadFolder), '"uploadFolder" must be a full path (or start with ~)');
  const config: WorkerConfig = {
    managerUrl, token, roots,
    deviceName: s.string('deviceName', 'SM_DEVICE_NAME'),
    discover: s.oneOf('discover', 'SM_DISCOVER', ['approved', 'all', 'off'] as const, 'approved'),
    terminals: s.bool('terminals', 'SM_TERMINALS', false),
    ...(uploadFolder ? { uploadFolder } : {}),
    sessionTools: s.bool('sessionTools', 'SM_SESSION_TOOLS', true),
  };
  s.done(path);
  return config;
}

// ---- Manager ---------------------------------------------------------------------------------

export interface ManagerConfig {
  /** 127.0.0.1 behind `tailscale serve`, or this machine's Tailscale address. */
  host: string;
  port: number;
  /** Workers present this to connect. */
  workerToken: string;
  /** Dashboard sign-in and API bearer token. */
  dashboardToken: string;
  dbPath: string;
  /** Session summaries and questions; its fields are checked where they are used. */
  assistant: Record<string, unknown>;
  /** The device and folder an overseeing AI is started in. */
  overseer?: OverseerInfo;
  /** A folder on this machine that Claude Code trusts, for listing the owner's claude.ai artifacts. */
  artifactsFolder?: string;
  /**
   * More names the manager answers to (the Host a browser uses), besides this machine's name, its
   * tailnet name and addresses, localhost and the address it listens on. Any other is refused.
   */
  publicNames?: string[];
  /**
   * Believe X-Forwarded-For from a proxy on this machine (for rate limits and the address shown for a
   * waiting computer). Only for a proxy that sets it itself; `tailscale serve --tcp` does not.
   */
  trustProxy: boolean;
  /**
   * Reverse proxies on other computers (addresses or ranges) whose X-Forwarded-Proto, -Host and -For
   * are believed, as a proxy's on this machine are. None: only a proxy on this machine is.
   */
  trustedProxies?: string[];
  /** Remote access for cloud AI apps (experimental, off by default): see remoteconfig.ts. Its problems keep it off, not the manager. */
  remote?: RemoteConfig;
}

/** The shortest token accepted: a guessable one would let anyone on the tailnet in. */
export const MIN_TOKEN_LENGTH = 24;
export const DEFAULT_PORT = 7400;

export const managerConfigPath = (env: Env = process.env): string => env.SM_MANAGER_CONFIG?.trim() || join(dataDir(env), 'manager.json');

export async function loadManagerConfig(path = managerConfigPath(), env: Env = process.env): Promise<ManagerConfig> {
  const file = await readConfigFile(path);
  const s = new Settings(file, env);
  const workerToken = s.string('workerToken', 'SM_WORKER_TOKEN') ?? '';
  const dashboardToken = s.string('dashboardToken', 'SM_DASHBOARD_TOKEN') ?? '';
  s.require(workerToken.length >= MIN_TOKEN_LENGTH, `"workerToken" must be at least ${MIN_TOKEN_LENGTH} characters`);
  s.require(dashboardToken.length >= MIN_TOKEN_LENGTH, `"dashboardToken" must be at least ${MIN_TOKEN_LENGTH} characters`);
  s.require(!workerToken || workerToken !== dashboardToken, '"workerToken" and "dashboardToken" must differ');
  const assistant = file.assistant ?? {};
  s.require(!!assistant && typeof assistant === 'object' && !Array.isArray(assistant), '"assistant" must be an object');
  const o = file.overseer as Record<string, unknown> | undefined;
  s.require(o === undefined || (typeof o?.deviceId === 'string' && typeof o?.folder === 'string'), '"overseer" must have "deviceId" and "folder"');
  const artifactsFolder = s.string('artifactsFolder', 'SM_ARTIFACTS_FOLDER');
  const publicNames = s.list('publicNames', 'SM_PUBLIC_NAMES');
  const trustedProxies = s.addresses('trustedProxies', 'SM_TRUSTED_PROXIES');
  const config: ManagerConfig = {
    host: s.string('host', 'SM_HOST') ?? '127.0.0.1',
    port: s.int('port', 'SM_PORT', DEFAULT_PORT, 1, 65_535),
    workerToken, dashboardToken,
    dbPath: s.string('dbPath', 'SM_DB') ?? join(dataDir(env), 'manager.db'),
    assistant: assistant as Record<string, unknown>,
    ...(o ? { overseer: { deviceId: o.deviceId as string, folder: o.folder as string } } : {}),
    ...(artifactsFolder ? { artifactsFolder } : {}),
    ...(publicNames.length ? { publicNames } : {}),
    trustProxy: s.bool('trustProxy', 'SM_TRUST_PROXY', false),
    ...(trustedProxies.length ? { trustedProxies } : {}),
    remote: remoteSettings(file.remote),
  };
  s.done(path, 'Run `session-manager manager init` to make a manager.json with fresh tokens.');
  return config;
}

export interface ManagerInit {
  host?: string;
  port?: number;
  publicNames?: string[];
}

/** Writes manager.json with fresh random tokens (and the address and names given). */
export async function initManagerConfig(path = managerConfigPath(), env: Env = process.env, options: ManagerInit = {}): Promise<ManagerConfig> {
  const token = () => randomBytes(24).toString('base64url');
  const config: ManagerConfig = {
    host: options.host ?? '127.0.0.1',
    port: options.port ?? DEFAULT_PORT,
    workerToken: token(),
    dashboardToken: token(),
    dbPath: join(dataDir(env), 'manager.db'),
    assistant: {},
    trustProxy: false,
    ...(options.publicNames?.length ? { publicNames: options.publicNames } : {}),
  };
  await ensurePrivateDir(dataDir(env));
  await writeJsonAtomic(path, config);
  return config;
}
