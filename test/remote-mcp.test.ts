// Remote access end to end: an MCP client over Streamable HTTP (initialize, tools/list, tools/call,
// as JSON and as Server-Sent Events) against an in-process manager with a fake worker, and what
// each connection's scopes let it see and do. Plus AI app tokens allowed over remote access, and
// the tokens that never are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeRefusal } from '../src/manager/remote/inprocess.ts';
import { TOOL_SCOPES } from '../src/mcp/scopes.ts';
import { tools } from '../src/mcp/server.ts';
import { DASHBOARD_TOKEN } from './manager-server-helpers.ts';
import { sid, until } from './manager-helpers.ts';
import { startRemoteManager } from './remote-helpers.ts';

test('every tool is placed in a scope on purpose', () => {
  assert.deepEqual(tools.map(t => t.name).filter(n => !TOOL_SCOPES[n]), []);
});

test('an MCP client initializes, lists the tools and calls them over HTTP', async () => {
  const m = await startRemoteManager();
  try {
    const { tokens } = await m.connect();
    assert.equal(tokens.scope, 'sessions:read sessions:control tasks:write');
    const init = await m.rpc(tokens.access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }, { 'mcp-protocol-version': '' });
    assert.equal(init.status, 200);
    assert.equal(init.json.result.protocolVersion, '2025-06-18');
    assert.equal(init.json.result.serverInfo.name, 'session-manager');
    // No session is kept: nothing to send back.
    assert.equal(init.headers['mcp-session-id'], undefined);
    // An unknown revision is answered with the one this server speaks.
    const odd = await m.rpc(tokens.access_token, 'initialize', { protocolVersion: '1999-01-01' });
    assert.equal(odd.json.result.protocolVersion, '2025-06-18');
    assert.equal((await m.rpc(tokens.access_token, 'notifications/initialized')).status, 200);

    const list = await m.rpc(tokens.access_token, 'tools/list', undefined, { accept: 'application/json' });
    assert.equal(list.status, 200);
    assert.equal(list.json.result.tools.length, tools.length);

    // A tool call as JSON.
    const listed = await m.rpc(tokens.access_token, 'tools/call', { name: 'list_sessions', arguments: {} }, { accept: 'application/json' });
    assert.equal(listed.headers['content-type'], 'application/json');
    assert.match(listed.json.result.content[0].text, new RegExp(sid(1)));
    assert.equal(listed.json.result.isError, undefined);

    // ...and as a stream of events, which a client that takes both gets for a tool call.
    const started = await m.rpc(tokens.access_token, 'tools/call', { name: 'start_session', arguments: { device: 'workstation', cli: 'claude', folder: '/home/alex/projects/app' } });
    assert.match(String(started.headers['content-type']), /^text\/event-stream/);
    const event = /^event: message\ndata: (.+)$/m.exec(started.text);
    const reply = JSON.parse(event![1]!);
    assert.equal(reply.result.isError, undefined, reply.result.content[0].text);
    assert.match(reply.result.content[0].text, /Started/);
    const start = m.worker.received.find(x => x.type === 'start') as { source?: string } | undefined;
    assert.ok(start, 'the worker was asked to start a session');

    // Every call is in the log, with who made it.
    const view = await m.owner('GET', '/api/remote');
    const calls = view.json.calls.map((c: { call: string; who: string; outcome: string }) => `${c.who} | ${c.call} | ${c.outcome}`);
    assert.ok(calls.includes('Claude (remote) | tools/call start_session | ok'), calls.join('\n'));
    assert.ok(calls.includes('Claude (remote) | tools/list | ok'));
    // And what it changed is in the dashboard's own record of what AI apps did.
    assert.ok(m.hub.ctx.store.audit.list().some(a => a.actor === 'Claude (remote)' && a.method === 'POST' && a.path === '/api/sessions'));
  } finally { await m.close(); }
});

test('the transport: notifications 202, no batches, no GET stream, versions checked, content types', async () => {
  const m = await startRemoteManager();
  try {
    const { tokens } = await m.connect(['sessions:read']);
    const auth = { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    const post = (body: string, headers: Record<string, string> = {}) =>
      import('./remote-helpers.ts').then(h => h.call(m.port, 'POST', '/mcp', { headers: { ...auth, ...headers }, body }));
    assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).status, 202);
    assert.equal((await post(JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }]))).status, 400);
    assert.equal((await post('{not json')).json.error.code, -32700);
    assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }), { 'mcp-protocol-version': '2024-01-01' })).status, 400);
    assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }), { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }), { accept: 'text/html' })).status, 406);
    assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }))).json.result !== undefined, true);
    const h = await import('./remote-helpers.ts');
    assert.equal((await h.call(m.port, 'GET', '/mcp', { headers: { authorization: auth.authorization, accept: 'text/event-stream' } })).status, 405);
    assert.equal((await h.call(m.port, 'DELETE', '/mcp', { headers: { authorization: auth.authorization } })).status, 405);
  } finally { await m.close(); }
});

test('a connection sees and runs only the tools its scopes cover', async () => {
  const m = await startRemoteManager();
  try {
    const { tokens } = await m.connect(['sessions:read']);
    assert.equal(tokens.scope, 'sessions:read');
    const list = await m.rpc(tokens.access_token, 'tools/list', undefined, { accept: 'application/json' });
    const names: string[] = list.json.result.tools.map((t: { name: string }) => t.name);
    assert.ok(names.includes('list_sessions') && names.includes('read_session'));
    for (const hidden of ['start_session', 'send_prompt', 'stop_session', 'add_task', 'save_skill', 'continue_task']) assert.ok(!names.includes(hidden), hidden);
    // Calling one anyway: refused before it runs, as the authorization spec says (insufficient_scope).
    const refused = await m.rpc(tokens.access_token, 'tools/call', { name: 'stop_session', arguments: { session_id: sid(1) } });
    assert.equal(refused.status, 403);
    assert.match(String(refused.headers['www-authenticate']), /error="insufficient_scope"/);
    assert.match(String(refused.headers['www-authenticate']), /sessions:control/);
    assert.equal(m.worker.received.filter(x => x.type === 'stop').length, 0);
    // A tool that is not one of these is unknown.
    assert.equal((await m.rpc(tokens.access_token, 'tools/call', { name: 'delete_everything', arguments: {} }, { accept: 'application/json' })).json.error.code, -32602);
    const view = await m.owner('GET', '/api/remote');
    assert.ok(view.json.calls.some((c: { call: string; outcome: string }) => c.call === 'tools/call stop_session' && /refused/.test(c.outcome)));
  } finally { await m.close(); }
});

test('in-process, a remote connection reaches only the routes the tools use, by scope', () => {
  const read = ['sessions:read'] as const;
  assert.equal(routeRefusal('GET', '/api/state', [...read]), undefined);
  assert.equal(routeRefusal('GET', `/api/sessions/${sid(1)}/messages`, [...read]), undefined);
  assert.match(routeRefusal('POST', `/api/sessions/${sid(1)}/prompt`, [...read])!, /sessions:control/);
  assert.match(routeRefusal('POST', '/api/tasks/4/continue', ['tasks:write'])!, /sessions:control/);
  for (const [method, path] of [
    ['GET', `/api/sessions/${sid(1)}/text`], ['GET', '/api/access'], ['POST', '/api/access/tokens'], ['GET', '/api/devices/dev-1/terminals'],
    ['POST', `/api/sessions/${sid(1)}/input-line`], ['DELETE', `/api/sessions/${sid(1)}`], ['GET', '/api/devices/dev-1/files'], ['GET', '/api/remote'],
    ['PUT', `/api/sessions/${sid(1)}/tools`], ['POST', '/api/sessions/remove'],
  ]) {
    assert.match(routeRefusal(method!, path!, ['sessions:read', 'sessions:control', 'tasks:write'])!, /does not reach/, `${method} ${path}`);
  }
});

test('an AI app token works remotely only when the owner allows it, with the scopes given; others never', async () => {
  const m = await startRemoteManager();
  try {
    const { token, info } = m.hub.tokens.issue('ai', 'Script on laptop');
    const ping = (bearer: string) => m.rpc(bearer, 'tools/list', undefined, { accept: 'application/json' });
    assert.equal((await ping(token)).status, 401, 'not allowed remotely until the owner says so');
    assert.equal((await m.owner('PUT', `/api/remote/tokens/${info.id}`, { scopes: ['sessions:control'] })).status, 400);
    assert.equal((await m.owner('PUT', `/api/remote/tokens/${info.id}`, { scopes: ['sessions:read'] })).status, 200);
    const listed = await ping(token);
    assert.equal(listed.status, 200);
    assert.ok(!listed.json.result.tools.some((t: { name: string }) => t.name === 'start_session'));
    assert.deepEqual((await m.owner('GET', '/api/remote')).json.tokens, [{ tokenId: info.id, name: 'Script on laptop', scopes: ['sessions:read'] }]);
    // Taken back under Access: refused remotely at once.
    assert.equal((await m.owner('DELETE', `/api/access/tokens/${info.id}`)).status, 200);
    assert.equal((await ping(token)).status, 401);
    assert.deepEqual((await m.owner('GET', '/api/remote')).json.tokens, []);

    // The dashboard token, a browser's sign-in and a session's token never work remotely.
    const browserToken = m.hub.tokens.issue('browser', 'Chrome on Windows').token;
    const sessionToken = m.hub.tokens.forSession(sid(1), 'dev-1', 'Claude on workstation');
    for (const bearer of [DASHBOARD_TOKEN, browserToken, sessionToken]) {
      const res = await ping(bearer);
      assert.equal(res.status, 401);
      assert.match(String(res.headers['www-authenticate']), /^Bearer resource_metadata="https:\/\/session\.example\.com\/\.well-known\/oauth-protected-resource\/mcp", error="invalid_token"$/);
    }
    const none = await import('./remote-helpers.ts').then(h => h.call(m.port, 'POST', '/mcp', { headers: { 'content-type': 'application/json' }, body: '{}' }));
    assert.equal(none.status, 401);
    assert.doesNotMatch(String(none.headers['www-authenticate']), /error=/);
  } finally { await m.close(); }
});

test('a connection taken back under Access is refused at once, its tokens and all', async () => {
  const m = await startRemoteManager();
  try {
    const { tokens } = await m.connect(['sessions:read']);
    const view = await m.owner('GET', '/api/remote');
    assert.equal(view.json.grants.length, 1);
    assert.equal(view.json.grants[0].clientName, 'Claude');
    assert.equal(view.json.grants[0].redirectHost, 'claude.ai');
    assert.deepEqual(view.json.grants[0].scopes, ['sessions:read']);
    assert.equal(view.json.mcpUrl, 'https://session.example.com/mcp');
    assert.equal((await m.owner('DELETE', `/api/remote/grants/${view.json.grants[0].id}`)).status, 200);
    assert.equal((await m.rpc(tokens.access_token, 'tools/list')).status, 401);
    assert.equal((await m.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: view.json.grants[0].clientId })).json.error, 'invalid_grant');
    // Removing the app takes every connection it has.
    const again = await m.connect(['sessions:read']);
    assert.equal((await m.owner('DELETE', `/api/remote/clients/${again.client.client_id}`)).status, 200);
    assert.equal((await m.rpc(again.tokens.access_token, 'tools/list')).status, 401);
  } finally { await m.close(); }
});

test('a client that goes away cancels its call', async () => {
  const m = await startRemoteManager();
  try {
    const { tokens } = await m.connect(['sessions:read']);
    const { request } = await import('node:http');
    const req = request({ host: '127.0.0.1', port: m.port, method: 'POST', path: '/mcp', headers: {
      host: 'session.example.com', authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json', accept: 'application/json',
    } });
    req.on('error', () => {});
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 'slow', method: 'tools/call', params: { name: 'list_sessions', arguments: {} } }));
    req.destroy();
    await until(() => m.remote.running.size === 0);
  } finally { await m.close(); }
});
