// A real manager server on a free local port, with a web folder of its own, and fake workers and
// pages over real sockets.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import type { DeviceInfo, ManagerMessage, SessionInfo, WorkerMessage, WorkerReply } from '../src/shared/protocol/index.ts';
import type { Hub, HubOptions } from '../src/manager/hub/index.ts';
import { createManagerServer } from '../src/manager/server.ts';
import { device, makeHub, until } from './manager-helpers.ts';

export const WORKER_TOKEN = ['worker', 'token', 'for', 'tests', '0123456789'].join('-');
export const DASHBOARD_TOKEN = ['dashboard', 'token', 'for', 'tests', '0123456789'].join('-');

/** The hub behind each test server, by port, so a fake worker can be given its device's own token. */
const hubs = new Map<number, Hub>();

export async function startServer(options: HubOptions = {}) {
  const webDir = mkdtempSync(join(tmpdir(), 'sm-web-'));
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>app</title>');
  writeFileSync(join(webDir, 'style.css'), 'body { color: black; }\n'.repeat(200));
  mkdirSync(join(webDir, 'assets'));
  writeFileSync(join(webDir, 'assets', 'app-3f9a1c2b.js'), 'console.log("app");\n'.repeat(500));
  const hub = makeHub(options);
  const { server, close } = createManagerServer(hub, { workerToken: WORKER_TOKEN, dashboardToken: DASHBOARD_TOKEN, webDir });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  hubs.set(port, hub);
  const base = `http://127.0.0.1:${port}`;
  /** An API call; `token` false sends none. */
  const api = async (method: string, path: string, body?: unknown, token: string | false = DASHBOARD_TOKEN, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, json, text, headers: res.headers };
  };
  return {
    hub, port, base, api, webDir,
    close: async () => {
      await close();
      hub.close();
      rmSync(webDir, { recursive: true, force: true });
    },
  };
}

/** Signs a browser in with the dashboard token; returns its cookie. */
export async function signIn(base: string, password = DASHBOARD_TOKEN): Promise<string> {
  const res = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0' },
    body: new URLSearchParams({ password }),
  });
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  if (res.status !== 303 || !cookie) throw new Error(`sign-in failed: ${res.status}`);
  return cookie;
}

/** A fake worker over a real socket: says hello, answers requests with `answer`. */
export async function socketWorker(port: number, d: DeviceInfo = device(), sessions: SessionInfo[] = [],
  answer: (m: ManagerMessage) => Partial<Omit<WorkerReply, 'type' | 'requestId'>> | undefined = () => undefined, given?: string) {
  // An enrolled device, with its own token, unless a token (the shared one, say) is given.
  const token = given ?? hubs.get(port)!.ctx.deviceTokens.issue(d.id);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/worker`, { headers: { authorization: `Bearer ${token}` }, perMessageDeflate: false });
  const state = { closed: false };
  ws.on('close', () => { state.closed = true; });
  const received: ManagerMessage[] = [];
  const send = (m: WorkerMessage) => ws.send(JSON.stringify(m));
  ws.on('message', raw => {
    const m = JSON.parse(String(raw)) as ManagerMessage;
    received.push(m);
    // Asked for a fresh screen after hello: a quiet prompt, as a worker would send.
    if (m.type === 'resend' && m.snapshot) send({ type: 'snapshot', sessionId: m.sessionId, data: '' });
    if ('requestId' in m) send({ type: 'reply', requestId: m.requestId, ok: true, ...(answer(m) ?? {}) } as WorkerReply);
  });
  await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
  send({ type: 'hello', device: d, sessions });
  // An enrolled one is taken in at once: wait for that, and for the fresh screen it is asked for to arrive.
  const hub = hubs.get(port);
  if (hub && !given) {
    await until(() => hub.ctx.workers.has(d.id));
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  return { ws, received, send, state, enrolled: () => (received.find(m => m.type === 'enrolled') as { token?: string } | undefined)?.token, close: () => ws.close() };
}

/** A page over a real socket; JSON messages and binary output frames are kept apart. */
export async function socketPage(port: number, headers: Record<string, string>) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ui`, { headers });
  const messages: any[] = [];
  const frames: Buffer[] = [];
  ws.on('message', (raw, binary) => { if (binary) frames.push(raw as Buffer); else messages.push(JSON.parse(String(raw))); });
  await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); ws.once('unexpected-response', (_q, r) => reject(new Error(`refused ${r.statusCode}`))); });
  await until(() => messages.some(m => m.type === 'state'));
  return { ws, messages, frames, send: (m: unknown) => ws.send(JSON.stringify(m)), close: () => ws.close() };
}
