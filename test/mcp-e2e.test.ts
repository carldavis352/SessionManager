// The session tools end to end: their stdio server, started as an AI app starts it, against a real
// manager on a free port and a fake worker over a real socket. With an AI app's own token, and as a
// session the owner gave the tools to on its page (the worker's token file, read on each call).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ManagerMessage, SessionInfo } from '../src/shared/protocol/index.ts';
import { addressProblem } from '../src/shared/address.ts';
import { SessionToolsFiles } from '../src/worker/sessiontools.ts';
import { device, session, sid, until } from './manager-helpers.ts';
import { DASHBOARD_TOKEN, signIn, socketWorker, startServer } from './manager-server-helpers.ts';
import { MAIN, stdioServer } from './mcp-helpers.ts';

const STARTED = 'a1b2c3d4-0000-4000-8000-00000000abcd';
const S1 = sid(1);

/** A worker that starts what it is asked to as session STARTED, and takes everything else. */
const answer = (m: ManagerMessage) => (m.type === 'start'
  ? { session: { id: STARTED, deviceId: 'dev-1', provider: m.provider, cwd: m.cwd, status: 'running', createdAt: new Date().toISOString(), startedBy: m.startedBy } as SessionInfo }
  : undefined);

async function setup() {
  const s = await startServer();
  const w = await socketWorker(s.port, device({ sessionTools: true }), [session()], answer);
  const data = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-mcp-e2e-')));
  const prompts = () => w.received.filter(m => m.type === 'prompt').map(m => (m as { text: string }).text);
  const starts = () => w.received.filter(m => m.type === 'start') as Extract<ManagerMessage, { type: 'start' }>[];
  return {
    s, w, data, prompts, starts,
    close: async () => { w.close(); await s.close(); rmSync(data, { recursive: true, force: true }); },
  };
}

test('an AI app with its own token lists, starts and prompts sessions; the manager\'s refusals reach it in words', async t => {
  const { s, data, prompts, starts, close } = await setup();
  try {
    const app = (await s.api('POST', '/api/access/tokens', { name: 'Helper app' })).json;
    const mcp = stdioServer({ SM_URL: s.base, SM_TOKEN: app.token, SM_CLIENT: 'Claude Desktop on laptop', SM_DATA_DIR: data });
    t.after(mcp.kill);
    const hello = await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(hello.result.serverInfo.name, 'session-manager');
    mcp.send('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    assert.equal((await mcp.request('tools/list')).result.tools.length, 24);

    assert.match((await mcp.tool('list_devices')).text, /^workstation: connected \(linux\)\n {2}CLIs: claude, codex/);
    assert.match((await mcp.tool('list_sessions')).text, new RegExp(`^${S1} {2}`));
    const started = await mcp.tool('start_session', { device: 'workstation', cli: 'claude', folder: '/home/alex/projects/app', prompt: 'Hello' });
    assert.equal(started.text, `Started session ${STARTED} on workstation in /home/alex/projects/app.`);
    // An AI app is who its token says, whatever SM_CLIENT says.
    assert.equal(starts()[0]!.startedBy, 'Helper app');

    // A short ID is enough; the prompt is text only, so a shell command arrives as words.
    assert.match((await mcp.tool('send_prompt', { session_id: S1.slice(0, 8), text: 'Carry on', wait_seconds: 0 })).text, new RegExp(`^Prompt delivered to ${S1} `));
    await mcp.tool('send_prompt', { session_id: S1, text: '!rm -rf build', wait_seconds: 0 });
    // One that has not drawn its screen yet may be waiting for a key: the prompt is held, and the agent told.
    assert.match((await mcp.tool('send_prompt', { session_id: STARTED, text: 'Hi', wait_seconds: 0 })).text, new RegExp(`^Held, not sent: ${STARTED} .* is waiting in its terminal`));
    await until(() => prompts().length === 2);
    assert.deepEqual(prompts(), ['Carry on', 'Prompt:\n!rm -rf build']);

    // What this manager cannot do yet, as the manager says it.
    assert.deepEqual(await mcp.tool('list_repos'), { text: 'Not available yet: repositories come in a later version.', isError: true });
    // A new skill it may add (written down under its name); changing it stays the owner's.
    assert.deepEqual(await mcp.tool('save_skill', { name: 'style', instructions: 'Two spaces.' }), { text: 'Added the skill style.', isError: false });
    const rewrite = await mcp.tool('save_skill', { name: 'style', instructions: 'Tabs.' });
    assert.equal(rewrite.isError, true);
    assert.match(rewrite.text, /only the owner can change it/);
    const audit = (await s.api('GET', '/api/access')).json.changes as { actor: string; method: string; path: string }[];
    assert.ok(audit.some(c => c.actor === 'Helper app' && c.method === 'POST' && c.path === '/api/skills'));

    // Taken back under Access: the next call says so, and what to do.
    assert.equal((await s.api('DELETE', `/api/access/tokens/${app.info.id}`)).status, 200);
    const refused = await mcp.tool('list_devices');
    assert.equal(refused.isError, true);
    assert.match(refused.text, /did not take this token: it was taken back \(under Access in the dashboard\)/);
    assert.equal(await mcp.close(), 0, mcp.stderr());
    assert.ok(mcp.stdout.every(line => JSON.parse(line).jsonrpc === '2.0'), 'nothing but JSON-RPC on stdout');
  } finally { await close(); }
});

test('an unreachable manager, a missing token and a broken line are each said plainly', async t => {
  const data = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-mcp-e2e-')));
  const closed = createServer();
  await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
  const port = (closed.address() as AddressInfo).port;
  await new Promise<void>(resolve => closed.close(() => resolve()));
  try {
    const away = stdioServer({ SM_URL: `http://127.0.0.1:${port}`, SM_TOKEN: DASHBOARD_TOKEN, SM_DATA_DIR: data });
    t.after(away.kill);
    const unreachable = await away.tool('list_devices');
    assert.equal(unreachable.isError, true);
    assert.match(unreachable.text, new RegExp(`^The session manager at http://127\\.0\\.0\\.1:${port} did not answer \\(ECONNREFUSED\\)\\. Is it running`));
    // A line that is not JSON gets a parse error, and the server carries on.
    away.send('not json\n');
    await until(() => away.stdout.some(line => line.includes('-32700')));
    assert.equal((await away.request('ping')).result !== undefined, true);
    await away.close();

    // No token anywhere: not in the environment, and no manager.json in this data folder.
    const none = stdioServer({ SM_URL: `http://127.0.0.1:${port}`, SM_DATA_DIR: data });
    t.after(none.kill);
    assert.match((await none.tool('list_devices')).text, /^No token for the session manager: run `session-manager mcp install`/);
    await none.close();
  } finally { rmSync(data, { recursive: true, force: true }); }
});

test('manager.json\'s token goes only to this machine\'s manager, and no token over plain http beyond the tailnet', async t => {
  const data = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-mcp-e2e-')));
  // A server that records the authorization it was sent.
  const seen: string[] = [];
  const spy = createHttpServer((req, res) => { seen.push(String(req.headers.authorization ?? '')); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"devices":[],"tailnet":[],"sessions":[],"queued":[]}'); });
  await new Promise<void>(resolve => spy.listen(0, '127.0.0.1', resolve));
  const port = (spy.address() as AddressInfo).port;
  writeFileSync(join(data, 'manager.json'), JSON.stringify({ port, dashboardToken: DASHBOARD_TOKEN, workerToken: 'w'.repeat(30) }));
  try {
    // Another manager named in SM_URL: manager.json's token does not go there.
    const elsewhere = stdioServer({ SM_URL: 'https://manager.example.ts.net', SM_DATA_DIR: data });
    t.after(elsewhere.kill);
    assert.match((await elsewhere.tool('list_devices')).text, /^No token for the session manager/);
    await elsewhere.close();
    // This machine's manager: its own token, as before.
    const here = stdioServer({ SM_DATA_DIR: data });
    t.after(here.kill);
    assert.equal((await here.tool('list_devices')).isError, false);
    await here.close();
    assert.deepEqual(seen, [`Bearer ${DASHBOARD_TOKEN}`]);

    // Plain http to an address outside this machine and the tailnet: refused before anything is sent.
    const open = stdioServer({ SM_URL: 'http://manager.example.com:7400', SM_TOKEN: 'an-ai-app-token', SM_DATA_DIR: data });
    t.after(open.kill);
    assert.match((await open.tool('list_devices')).text, /^http:\/\/manager\.example\.com:7400 is plain http to a machine outside this computer and the tailnet/);
    await open.close();
    for (const [url, allowed] of [['http://100.64.0.10:7400', true], ['http://manager.example.ts.net:7400', true], ['http://[fd7a:115c:a1e0::1]:7400', true], ['http://192.168.1.20:7400', false]] as const) {
      assert.equal(addressProblem(url) === undefined, allowed, url);
    }
    assert.equal(addressProblem('http://192.168.1.20:7400', true), undefined, 'unless allowed');
    // A user name or password in the address is refused, and never shown.
    assert.doesNotMatch(addressProblem('https://alex:hunter2@manager.example.ts.net')!, /hunter2/);
  } finally {
    await new Promise<void>(resolve => spy.close(() => resolve()));
    rmSync(data, { recursive: true, force: true });
  }
});

test('a token file holds a token on its first line; anything else is refused without being echoed', async t => {
  const data = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-mcp-e2e-')));
  try {
    const file = join(data, 'app.token');
    writeFileSync(file, 'not a token\r\nX-Injected: 1\n');
    const mcp = stdioServer({ SM_URL: 'http://127.0.0.1:9', SM_TOKEN_FILE: file, SM_DATA_DIR: data });
    t.after(mcp.kill);
    const bad = await mcp.tool('list_devices');
    assert.equal(bad.isError, true);
    assert.match(bad.text, /does not hold a token on its first line/);
    assert.doesNotMatch(bad.text, /not a token|Injected/);
    await mcp.close();
    const env = stdioServer({ SM_URL: 'http://127.0.0.1:9', SM_TOKEN: 'secret value\nX-Injected: 1', SM_DATA_DIR: data });
    t.after(env.kill);
    const refused = await env.tool('list_devices');
    assert.match(refused.text, /^SM_TOKEN does not hold a token/);
    assert.doesNotMatch(refused.text, /secret/);
    await env.close();
  } finally { rmSync(data, { recursive: true, force: true }); }
});

test('a line longer than any message is refused and the server stops; a cancelled call gets no answer', async t => {
  const { s, data, close } = await setup();
  try {
    const big = stdioServer({ SM_URL: s.base, SM_TOKEN: DASHBOARD_TOKEN, SM_DATA_DIR: data });
    t.after(big.kill);
    big.send('x'.repeat(9 * 1024 * 1024));
    assert.equal(await big.exited, 1);
    assert.match(big.stdout.join('\n'), /Message too large/);

    const mcp = stdioServer({ SM_URL: s.base, SM_TOKEN: DASHBOARD_TOKEN, SM_DATA_DIR: data });
    t.after(mcp.kill);
    const waiting = mcp.request('tools/call', { name: 'send_prompt', arguments: { session_id: S1, text: 'Go on', wait_seconds: 60 } });
    await until(() => s.hub.state().sessions.length > 0);
    await new Promise(resolve => setTimeout(resolve, 300));
    mcp.send(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1, reason: 'test' } })}\n`);
    assert.equal(await Promise.race([waiting.then(() => 'answered'), new Promise(resolve => setTimeout(() => resolve('none'), 2_500))]), 'none');
    // It is free again at once.
    assert.equal((await mcp.request('ping')).result !== undefined, true);
    await mcp.close();
  } finally { await close(); }
});

test('a session given the tools on its page uses them through its worker\'s token file, until they are taken back', async t => {
  const { s, w, data, starts, close } = await setup();
  try {
    const page = { cookie: await signIn(s.base), origin: s.base };
    const tokensSent = () => w.received.filter(m => m.type === 'sessionTools').map(m => (m as { tokens: Record<string, string> }).tokens);
    // The worker's side, as it runs: one folder per session, the token in it, Claude's --mcp-config beside it.
    const files = new SessionToolsFiles(join(data, 'worker'), `ws://127.0.0.1:${s.port}/worker`, undefined, { restrict: async () => {}, log: () => {} });
    const take = async () => { await until(() => tokensSent().length > 0); await files.set(tokensSent().at(-1)!); };

    assert.equal((await s.api('PUT', `/api/sessions/${S1}/tools`, { on: true }, false, page)).status, 200);
    await until(() => !!tokensSent().at(-1)?.[S1]);
    await take();
    const tools = files.current(S1)!;
    // The tools it is given are this server, run by this node.
    assert.deepEqual([tools.command, tools.args], [process.execPath, [MAIN]]);
    assert.ok(existsSync(tools.args[0]!));
    const config: { command: string; args: string[]; env: Record<string, string> } = JSON.parse(readFileSync(tools.claudeConfig, 'utf8')).mcpServers.sessions;
    assert.deepEqual(config, { command: tools.command, args: tools.args, env: { SM_URL: s.base, SM_TOKEN_FILE: tools.env.SM_TOKEN_FILE! } });

    // Started as Claude starts it: the config's command and environment, and which session it is in.
    const mcp = stdioServer({ ...config.env, SM_SESSION_ID: S1, SM_DATA_DIR: data }, config.args[0]);
    t.after(mcp.kill);
    assert.match((await mcp.tool('list_sessions')).text, new RegExp(`^${S1} {2}`));
    await mcp.tool('start_session', { device: 'workstation', cli: 'codex', folder: '/home/alex/projects/app' });
    assert.equal(starts().at(-1)!.startedBy, 'Claude on workstation', 'named after the session whose token it is');
    assert.equal(s.hub.state().origins?.[STARTED]?.from, S1);

    // Taken back under Access while its file is still there: refused at once, and said so.
    const listed = (await s.api('GET', '/api/access')).json.tokens.find((t: { sessionId?: string }) => t.sessionId === S1);
    const sent = tokensSent().length;
    assert.equal((await s.api('DELETE', `/api/access/tokens/${listed.id}`)).status, 200);
    const refused = await mcp.tool('list_devices');
    assert.equal(refused.isError, true);
    assert.match(refused.text, /did not take this session's token for the session tools: the owner took them back/);
    // The worker is told, and the file goes: then there is no token at all.
    await until(() => tokensSent().length > sent);
    assert.deepEqual(tokensSent().at(-1), {});
    await take();
    assert.equal(existsSync(tools.env.SM_TOKEN_FILE!), false);
    assert.match((await mcp.tool('list_devices')).text, /^This session has no token for the session tools: the owner has not given it them, or took them back/);

    // Given again on its page: the same file is written again, and the same server (still running) works again.
    assert.equal((await s.api('PUT', `/api/sessions/${S1}/tools`, { on: true }, false, page)).status, 200);
    await until(() => !!tokensSent().at(-1)?.[S1]);
    await take();
    assert.equal((await mcp.tool('list_devices')).isError, false);
    // Off on its page.
    assert.equal((await s.api('PUT', `/api/sessions/${S1}/tools`, { on: false }, false, page)).status, 200);
    await until(() => !Object.keys(tokensSent().at(-1)!).length);
    await take();
    assert.equal((await mcp.tool('list_devices')).isError, true);
    assert.equal(await mcp.close(), 0, mcp.stderr());
  } finally { await close(); }
});
