// Remote AI connections for the demo world: remote access switched on (behind an imaginary TLS
// proxy at an example address), one cloud app already connected and another asking, so Access has
// both to show. The requests really go through the manager's OAuth listener.
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import type { Hub } from '../../src/manager/hub/index.ts';
import { RemoteAccess } from '../../src/manager/remote/index.ts';
import { startRemote } from '../../src/manager/remote/start.ts';
import type { RemoteListener } from '../../src/manager/remote/start.ts';
import { remoteSettings } from '../../src/shared/remoteconfig.ts';

const PUBLIC = 'https://sessions.example.com';
const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const CHATGPT_CALLBACK = 'https://chatgpt.com/connector_platform_oauth_redirect';

export function makeRemote(hub: Hub): RemoteAccess {
  return new RemoteAccess(hub, { ...remoteSettings({ enabled: true, host: '127.0.0.1', publicUrl: PUBLIC, tls: 'proxy' }), port: 0 });
}

function call(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; location?: string; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: 'sessions.example.com', 'x-forwarded-for': '203.0.113.42', 'x-forwarded-proto': 'https', ...headers } }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, ...(res.headers.location ? { location: String(res.headers.location) } : {}), text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function register(port: number, name: string, redirect: string): Promise<string> {
  const res = await call(port, 'POST', '/oauth/register', { 'content-type': 'application/json' }, JSON.stringify({
    client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'],
  }));
  return (JSON.parse(res.text) as { client_id: string }).client_id;
}

const authorize = (port: number, clientId: string, redirect: string, challenge: string) => call(port, 'GET', `/oauth/authorize?${new URLSearchParams({
  response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256',
  state: 'demo', resource: `${PUBLIC}/mcp`, scope: 'sessions:read sessions:control',
})}`);

export async function startDemoRemote(hub: Hub, remote: RemoteAccess, dataDir: string): Promise<RemoteListener> {
  const listener = await startRemote(remote, remote.config, { dataDir, log: () => {} });
  const port = listener.port;
  const challenge = () => { const verifier = randomBytes(32).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }; };

  // ChatGPT: asked, approved and connected a while ago.
  remote.approvals.open({ app: 'ChatGPT' });
  const chatgpt = await register(port, 'ChatGPT', CHATGPT_CALLBACK);
  const first = challenge();
  const asked = await authorize(port, chatgpt, CHATGPT_CALLBACK, first.challenge);
  const waiting = remote.approvals.list()[0];
  if (asked.status === 303 && waiting) {
    remote.approvals.approve(waiting.id, ['sessions:read']);
    const back = await call(port, 'GET', asked.location!);
    const code = back.location ? new URL(back.location).searchParams.get('code') : null;
    if (code) {
      await call(port, 'POST', '/oauth/token', { 'content-type': 'application/x-www-form-urlencoded' }, new URLSearchParams({
        grant_type: 'authorization_code', code, code_verifier: first.verifier, client_id: chatgpt, redirect_uri: CHATGPT_CALLBACK, resource: `${PUBLIC}/mcp`,
      }).toString());
    }
  }

  // Claude: asking now, waiting for the owner's approval.
  remote.approvals.open({ app: 'Claude' });
  const claude = await register(port, 'Claude', CLAUDE_CALLBACK);
  await authorize(port, claude, CLAUDE_CALLBACK, challenge().challenge);
  void hub;
  return listener;
}
