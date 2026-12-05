// A manager with remote access on, in-process: the hub (with a fake worker), the dashboard's server
// on a free local port, and the remote listener in 'proxy' mode on another, reached with the public
// address's Host header. Plus an OAuth client that goes through registration, the owner's approval
// in the dashboard (an approval window, then the request with its matching code) and tokens.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteAccess } from '../src/manager/remote/index.ts';
import { startRemote } from '../src/manager/remote/start.ts';
import { createManagerServer } from '../src/manager/server.ts';
import type { HubOptions } from '../src/manager/hub/index.ts';
import type { RemoteConfig } from '../src/shared/remoteconfig.ts';
import { remoteSettings } from '../src/shared/remoteconfig.ts';
import { DASHBOARD_TOKEN, WORKER_TOKEN, signIn } from './manager-server-helpers.ts';
import { device, makeHub, session, sid, worker } from './manager-helpers.ts';

export const PUBLIC = 'https://session.example.com';
export const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
/** The owner's password, made at run time (no credential-looking literal in the source). */
export const OWNER_PASSWORD = ['owner', 'pass', 'phrase', 'for', 'tests'].join('-');
/** Keys' folders are not given Windows access lists in tests (one test checks that they would be). */
export const noRestrict = async () => {};

export interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: any;
}

/** One HTTP request to a local port, with whatever Host and headers are given. */
export function call(port: number, method: string, path: string, options: { host?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: options.host ?? 'session.example.com', ...options.headers } }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: any;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

export const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

export async function startRemoteManager(over: Record<string, unknown> = {}, hubOptions: HubOptions = {}, now?: () => number) {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-remote-')));
  const webDir = join(dataDir, 'web');
  const hub = makeHub(hubOptions);
  await hub.password.set(OWNER_PASSWORD);
  // A free port (0, which manager.json never takes).
  const config: RemoteConfig = { ...remoteSettings({ enabled: true, host: '127.0.0.1', publicUrl: PUBLIC, tls: 'proxy', ...over }), port: 0 };
  const remote = new RemoteAccess(hub, config);
  const main = createManagerServer(hub, { workerToken: WORKER_TOKEN, dashboardToken: DASHBOARD_TOKEN, webDir, remote });
  await new Promise<void>(resolve => main.server.listen(0, '127.0.0.1', resolve));
  const mainPort = (main.server.address() as AddressInfo).port;
  const listener = await startRemote(remote, config, { dataDir, log: () => {}, restrict: noRestrict, ...(now ? { now } : {}) }).catch(async (e: unknown) => {
    await main.close();
    hub.close();
    throw e;
  });
  // A computer with one Claude session, answering what it is asked.
  const w = worker(hub, m => (m.type === 'start' ? session({ id: sid(2), providerSessionId: 'p-2', startedBy: 'remote' }) : undefined));
  w.hello(device(), [session()]);
  const port = listener.port;

  /** An app registered by itself, as a Claude custom connector does. */
  const register = async (body: Record<string, unknown> = {}) => call(port, 'POST', '/oauth/register', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], ...body }),
  });

  /** Asks for a connection, as the app's browser page does: the answer, and the page it waits on (with its code). */
  const ask = async (clientId: string, challenge: string, params: Record<string, string> = {}, headers: Record<string, string> = {}) => {
    const q = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256',
      state: 'state-1', resource: `${PUBLIC}/mcp`, ...params,
    });
    const page = await call(port, 'GET', `/oauth/authorize?${q}`, { headers });
    const wait = page.status === 303 ? String(page.headers.location) : undefined;
    const waiting = wait ? await call(port, 'GET', wait) : undefined;
    return { page, wait, waiting, code: waiting ? /<p class="code">([A-Z0-9]{6})<\/p>/.exec(waiting.text)?.[1] : undefined };
  };

  /** The app's page asking again: where it is sent once the owner answered. */
  const poll = (wait: string) => call(port, 'GET', wait);

  /** The owner, signed in on the dashboard in a browser. */
  const cookie = await signIn(`http://127.0.0.1:${mainPort}`);
  const owner = async (method: string, path: string, body?: unknown, as: 'browser' | 'token' = 'browser') => {
    const res = await fetch(`http://127.0.0.1:${mainPort}${path}`, {
      method, headers: {
        ...(as === 'browser' ? { cookie, origin: `http://127.0.0.1:${mainPort}` } : { authorization: `Bearer ${DASHBOARD_TOKEN}` }),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => undefined) };
  };

  /** Opens an approval window in the dashboard. */
  const allow = async (body: Record<string, unknown> = {}) => owner('POST', '/api/remote/window', body);
  /** The request waiting with this code, as the dashboard lists it. */
  const waitingWith = async (code: string) => ((await owner('GET', '/api/remote')).json.requests as { id: string; code: string }[]).find(r => r.code === code);
  const approve = async (code: string, scopes: string[]) => owner('POST', `/api/remote/requests/${(await waitingWith(code))!.id}/approve`, { scopes });
  const deny = async (code: string) => owner('POST', `/api/remote/requests/${(await waitingWith(code))!.id}/deny`, {});

  /** Asks and has the owner approve: the code the app gets back. */
  const approved = async (clientId: string, challenge: string, scopes = ['sessions:read'], params: Record<string, string> = {}) => {
    if (!remote.approvals.window()) await allow();
    const asked = await ask(clientId, challenge, params);
    await approve(asked.code!, scopes);
    const back = await poll(asked.wait!);
    return new URL(String(back.headers.location)).searchParams.get('code')!;
  };

  const token = (fields: Record<string, string>, headers: Record<string, string> = {}) => call(port, 'POST', '/oauth/token', {
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields).toString(),
  });

  /** The whole flow: registered, approved with these scopes, code exchanged. */
  const connect = async (scopes = ['sessions:read', 'sessions:control', 'tasks:write']) => {
    await allow();
    const client = (await register()).json;
    const { verifier, challenge } = pkce();
    const code = await approved(client.client_id, challenge, scopes, { scope: scopes.join(' ') });
    const tokens = await token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: CALLBACK, resource: `${PUBLIC}/mcp` });
    return { client, tokens: tokens.json as { access_token: string; refresh_token: string; scope: string } };
  };

  let next = 1;
  /** One MCP request over HTTP; a header given as '' is left out. */
  const rpc = (accessToken: string, method: string, params?: unknown, headers: Record<string, string> = {}) => call(port, 'POST', '/mcp', {
    headers: Object.fromEntries(Object.entries({
      authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18', ...headers,
    }).filter(([, v]) => v !== '')),
    body: JSON.stringify({ jsonrpc: '2.0', id: next++, method, ...(params ? { params } : {}) }),
  });

  return {
    hub, remote, config, dataDir, port, mainPort, worker: w, register, ask, poll, allow, approve, deny, approved, token, connect, rpc, owner, cookie,
    close: async () => {
      await listener.close();
      await main.close();
      hub.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
