// What is running on this machine: enough to tell which AI CLI processes are alive and, for a CLI
// that keeps no registry of its own (Codex, agy), which folder it works in. Everything here is
// asynchronous: it runs on the worker's periodic scans, beside every terminal it serves.
import { execFile } from 'node:child_process';
import { readFile, readdir, readlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { windowsTool } from './wintools.ts';

export interface ProcessDetails {
  pid: number;
  name: string;
  /** ISO time the process started. */
  started?: string;
  cwd?: string;
  /** Parent, grandparent, ... names, nearest first. */
  ancestors: string[];
}

export interface ProcessProbe {
  /** Every running process: pid -> image name. Cheap; called on every scan. */
  names(): Promise<Map<number, string>>;
  /**
   * Start time, working folder and ancestry for specific processes. A pid mapped to null was looked
   * at and is not known (gone, or not readable); a pid left out has not been looked at yet (the
   * Windows probe looks at most every 20 s), so ask again on a later scan.
   */
  details(pids: number[]): Promise<Map<number, ProcessDetails | null>>;
  /**
   * One environment variable of a process this user owns, where the OS makes that readable
   * (Linux). Used to find a Claude that was given its own config folder by another program.
   */
  env(pid: number, name: string): Promise<string | undefined>;
  /**
   * When a process started (ISO), asked now and never from a cache, so a PID reused by another
   * process tells as a different time. undefined: gone or not known.
   */
  startTime(pid: number): Promise<string | undefined>;
}

/** Whether two start times are the same process's (they may be written with different precision). */
export const sameStart = (a: string | undefined, b: string | undefined, toleranceMs = 2_000): boolean =>
  !!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) <= toleranceMs;

/** /proc/<pid>/environ is NUL-separated NAME=value entries. */
export function parseEnviron(raw: string, name: string): string | undefined {
  const prefix = `${name}=`;
  return raw.split('\0').find(entry => entry.startsWith(prefix))?.slice(prefix.length) || undefined;
}

export type RunProgram = (file: string, args: string[], timeoutMs: number, env?: Record<string, string | undefined>) => Promise<string>;

const run: RunProgram = (file, args, timeout, env) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...(env ? { env } : {}) }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
});

/** ps answering in the C locale, so a date it prints ("Thu Dec  4 09:00:00 2026") can be read. */
export const C_LOCALE = (env: Record<string, string | undefined> = process.env) => ({ ...env, LC_ALL: 'C', LANG: 'C', LC_TIME: 'C' });

/** When ps says a process started (`ps -o lstart=`), read in the C locale; undefined when it cannot be read. */
export async function psStartTime(pid: number, exec: RunProgram = run): Promise<string | undefined> {
  try {
    const when = Date.parse((await exec('ps', ['-o', 'lstart=', '-p', String(pid)], 10_000, C_LOCALE())).trim().replace(/\s+/g, ' '));
    return Number.isNaN(when) ? undefined : new Date(when).toISOString();
  } catch {
    return undefined;
  }
}

// ---- Windows ----------------------------------------------------------------------

/** `tasklist /FO CSV /NH` lines look like "claude.exe","17316","Console","1","412,000 K". */
export function parseTasklist(csv: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of csv.split(/\r?\n/)) {
    const m = line.match(/^"([^"]+)","(\d+)"/);
    if (m) out.set(Number(m[2]), m[1]!);
  }
  return out;
}

/** The PowerShell script's JSON, as details by pid. */
export function parseWindowsDetails(json: string): Map<number, ProcessDetails> {
  const out = new Map<number, ProcessDetails>();
  let list: unknown;
  try { list = JSON.parse(json.replace(/^﻿/, '') || '[]'); } catch { return out; }
  for (const p of Array.isArray(list) ? list : []) {
    if (!p || !Number.isInteger(p.pid)) continue;
    out.set(p.pid, {
      pid: p.pid, name: String(p.name ?? ''), started: typeof p.started === 'string' ? p.started : undefined,
      cwd: typeof p.cwd === 'string' ? p.cwd : undefined,
      ancestors: Array.isArray(p.ancestors) ? p.ancestors.filter((a: unknown) => typeof a === 'string') : [],
    });
  }
  return out;
}

export interface WindowsProbeOptions {
  run?: RunProgram;
  /** PowerShell is started at most this often (it takes a second or more, and a lot of CPU). */
  minIntervalMs?: number;
  now?: () => number;
  script?: string;
}

/**
 * The Windows probe. Names come from tasklist. Details need PowerShell, which is started at most
 * once every `minIntervalMs`: pids asked for meanwhile are queued and looked at together as soon as
 * that is allowed; until then they are left out of the answer (not yet known).
 */
export function createWindowsProbe(options: WindowsProbeOptions = {}): ProcessProbe & { runs: () => number } {
  const exec = options.run ?? run;
  const interval = options.minIntervalMs ?? 20_000;
  const now = options.now ?? Date.now;
  const script = options.script ?? fileURLToPath(new URL('./win-processes.ps1', import.meta.url));
  const known = new Map<number, ProcessDetails | null>();
  const queued = new Set<number>();
  let lastRun = -Infinity;
  let running: Promise<void> | undefined;
  let later: ReturnType<typeof setTimeout> | undefined;
  let runs = 0;

  const lookUp = (): Promise<void> => {
    const pids = [...queued];
    queued.clear();
    lastRun = now();
    runs++;
    running = exec(windowsTool('powershell'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Pids', pids.join(',')], 30_000)
      .then(json => {
        const found = parseWindowsDetails(json);
        for (const pid of pids) known.set(pid, found.get(pid) ?? null);
      }, () => { for (const pid of pids) known.set(pid, null); })
      .finally(() => { running = undefined; });
    return running;
  };

  return {
    runs: () => runs,
    async names() {
      return parseTasklist(await exec(windowsTool('tasklist'), ['/FO', 'CSV', '/NH'], 20_000));
    },
    async details(pids) {
      if (running) await running;
      for (const pid of pids) if (!known.has(pid)) queued.add(pid);
      if (queued.size) {
        const wait = lastRun + interval - now();
        if (wait <= 0) {
          clearTimeout(later);
          later = undefined;
          await lookUp();
        } else if (!later) {
          // As soon as it is allowed, so the next scan has the answer.
          later = setTimeout(() => { later = undefined; if (queued.size) void lookUp(); }, wait);
          later.unref?.();
        }
      }
      // Keep only what is still asked about, so the cache does not grow with every process ever seen.
      const asked = new Set(pids);
      for (const pid of known.keys()) if (!asked.has(pid) && known.size > 500) known.delete(pid);
      const out = new Map<number, ProcessDetails | null>();
      for (const pid of pids) if (known.has(pid)) out.set(pid, known.get(pid)!);
      return out;
    },
    env: async () => undefined,
    // Asked now, outside the paced and cached look-ups: only before ending a process.
    async startTime(pid) {
      try {
        const json = await exec(windowsTool('powershell'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Pids', String(pid)], 30_000);
        return parseWindowsDetails(json).get(pid)?.started;
      } catch {
        return undefined;
      }
    },
  };
}

// ---- Linux -------------------------------------------------------------------------

/** /proc/<pid>/stat: "pid (comm) state ppid ... starttime ...". comm may contain spaces and parentheses. */
export function parseProcStat(stat: string): { name: string; parentPid: number; startTicks: number } | undefined {
  const open = stat.indexOf('(');
  const close = stat.lastIndexOf(')');
  if (open < 0 || close < open) return undefined;
  const rest = stat.slice(close + 2).split(' ');
  return { name: stat.slice(open + 1, close), parentPid: Number(rest[1]), startTicks: Number(rest[19]) };
}

async function linuxStat(pid: number) {
  try { return parseProcStat(await readFile(`/proc/${pid}/stat`, 'utf8')); } catch { return undefined; }
}

/** Runs `work` over `items`, `size` at a time. */
async function inBatches<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(work));
}

const linuxProbe: ProcessProbe = {
  async names() {
    const out = new Map<number, string>();
    const pids = (await readdir('/proc')).filter(e => /^\d+$/.test(e)).map(Number);
    await inBatches(pids, 64, async pid => {
      const stat = await linuxStat(pid);
      if (stat) out.set(pid, stat.name);
    });
    return out;
  },
  async details(pids) {
    const out = new Map<number, ProcessDetails | null>();
    let bootSeconds = 0;
    try { bootSeconds = Number((await readFile('/proc/stat', 'utf8')).match(/^btime (\d+)/m)?.[1] ?? 0); } catch { /* unknown */ }
    for (const pid of pids) {
      const stat = await linuxStat(pid);
      if (!stat) { out.set(pid, null); continue; }
      const ancestors: string[] = [];
      let parent = stat.parentPid;
      for (let i = 0; i < 6 && parent > 1; i++) {
        const p = await linuxStat(parent);
        if (!p) break;
        ancestors.push(p.name);
        parent = p.parentPid;
      }
      const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => undefined);
      // Clock ticks are 100 per second on every Linux build Node supports.
      const started = bootSeconds ? new Date((bootSeconds + stat.startTicks / 100) * 1000).toISOString() : undefined;
      out.set(pid, { pid, name: stat.name, started, cwd, ancestors });
    }
    return out;
  },
  async env(pid, name) {
    // Readable only for this user's own processes; anything else is simply unknown.
    try { return parseEnviron(await readFile(`/proc/${pid}/environ`, 'utf8'), name); } catch { return undefined; }
  },
  async startTime(pid) {
    return (await linuxProbe.details([pid])).get(pid)?.started;
  },
};

// ---- macOS and others: names only ----------------------------------------------------

const psProbe: ProcessProbe = {
  async names() {
    const out = new Map<number, string>();
    for (const line of (await run('ps', ['-axo', 'pid=,comm='], 20_000)).split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(.+)$/);
      if (m) out.set(Number(m[1]), m[2]!.split('/').pop()!);
    }
    return out;
  },
  async details(pids) {
    // Only when each started, which is what tells a reused PID apart.
    return new Map(await Promise.all(pids.map(async pid => {
      const started = await psProbe.startTime(pid);
      return [pid, started ? { pid, name: '', started, ancestors: [] } : null] as const;
    })));
  },
  env: async () => undefined,
  startTime: pid => psStartTime(pid),
};

export const systemProbe: ProcessProbe =
  process.platform === 'win32' ? createWindowsProbe() : process.platform === 'linux' ? linuxProbe : psProbe;
