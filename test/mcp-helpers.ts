// A dashboard state and a fake manager API for the session tools' tests, and their stdio server
// started as an AI app starts it.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { DashboardState } from '../src/shared/protocol/index.ts';
import { handleMessage } from '../src/mcp/server.ts';
import type { Api } from '../src/mcp/server.ts';

export const MAIN = fileURLToPath(new URL('../src/mcp/main.ts', import.meta.url));

export const state: DashboardState = {
  devices: [
    { id: 'dev-1', name: 'pi-kitchen', hostname: 'pi-kitchen', platform: 'linux', arch: 'arm64', connected: true, chooseModel: true,
      clis: [{ provider: 'claude', path: '/usr/bin/claude', models: [{ id: 'opus' }, { id: 'haiku', efforts: ['low'] }], efforts: ['low', 'high'], defaultModel: 'opus' }],
      roots: ['/home/alex/projects'] },
    { id: 'dev-2', name: 'workstation', hostname: 'workstation', platform: 'win32', arch: 'x64', connected: false,
      lastSeen: '2026-10-04T10:00:00Z', clis: [], roots: ['C:/work'] },
  ],
  tailnet: [{ name: 'laptop', os: 'windows', online: true }],
  sessions: [
    { id: 's-1', deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app', title: 'Fix the login bug',
      status: 'running', createdAt: '2026-10-04T10:00:00Z', startedBy: 'dashboard' },
    { id: 'ext-1', deviceId: 'dev-2', provider: 'codex', cwd: 'C:/work/app', status: 'running',
      createdAt: '2026-10-04T10:00:00Z', startedBy: 'outside', external: { match: 'exact' } },
  ],
  queued: [],
  assistant: { available: false },
  models: { claude: { model: 'opus', effort: 'high' } },
};

/** A fake manager API that records what was asked of it. */
export function fakeApi(routes: Record<string, (body: any) => unknown> = {}) {
  const calls: [string, string, unknown][] = [];
  const api: Api = async (method, path, body) => {
    calls.push([method, path, body]);
    const route = routes[`${method} ${path}`];
    if (route) return route(body);
    if (path === '/api/state') return state;
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { api, calls };
}

export async function call(api: Api, name: string, args: object = {}) {
  const reply: any = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, api);
  return reply.result as { content: { type: string; text: string }[]; isError?: boolean };
}

/** The session tools' stdio server as an AI app starts it: `node src/mcp/main.ts`, with only the environment given. */
export function stdioServer(env: Record<string, string>, script = MAIN) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SM_')));
  const child = spawn(process.execPath, [script], { env: { ...clean, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map<number, (reply: any) => void>();
  const stdout: string[] = [];
  let stderr = '';
  let next = 1;
  createInterface({ input: child.stdout }).on('line', line => {
    stdout.push(line);
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.(reply);
    waiting.delete(reply.id);
  });
  child.stderr.on('data', d => { stderr += String(d); });
  // A server that stopped reading (a refused line) makes later writes fail: that is what is tested.
  child.stdin.on('error', () => {});
  const request = (method: string, params?: unknown): Promise<any> => new Promise(resolve => {
    const id = next++;
    waiting.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) + '\n');
  });
  /** A tool's answer, as the agent reads it. */
  const tool = async (name: string, args: object = {}) => {
    const reply = await request('tools/call', { name, arguments: args });
    return { text: reply.result.content[0].text as string, isError: reply.result.isError === true };
  };
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
  return {
    request, tool, stdout, stderr: () => stderr, exited,
    send: (raw: string) => child.stdin.write(raw),
    close: async () => { child.stdin.end(); return exited; },
    /** Ends it whatever state it is in (after a failed test). */
    kill: () => { if (child.exitCode === null) child.kill(); },
  };
}
