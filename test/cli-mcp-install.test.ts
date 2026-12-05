// `session-manager mcp install`: each AI app's settings, written in a temporary home folder, with an
// AI app token of its own made from the dashboard token, and nothing else in the files lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { DASHBOARD_TOKEN, startServer } from './manager-server-helpers.ts';
import { tempHome } from './cli-helpers.ts';
import { MAIN } from './mcp-helpers.ts';

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };

async function server() {
  const s = await startServer();
  const tokens = async () => (await s.api('GET', '/api/access')).json.tokens.filter((t: { kind: string }) => t.kind === 'ai');
  const works = async (token: string) => [(await s.api('GET', '/api/state', undefined, token)).status, (await s.api('GET', '/api/access', undefined, token)).status];
  return { s, tokens, works };
}

test('Claude Code: an AI app token of its own in ~/.claude.json for every folder, or a token file for one project', async () => {
  const { s, tokens, works } = await server();
  const t = tempHome('linux');
  try {
    write(join(t.home, '.claude.json'), JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } }, projects: { '/a': {} } }));
    t.input.stdin = `${DASHBOARD_TOKEN}\n`;
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base, '--token-stdin'), 0, t.said());
    const config = json(join(t.home, '.claude.json'));
    assert.equal(config.theme, 'dark');
    assert.deepEqual(Object.keys(config.mcpServers), ['other', 'sessions']);
    const entry = config.mcpServers.sessions;
    assert.deepEqual([entry.type, entry.command, entry.args], ['stdio', process.execPath, [MAIN]]);
    assert.deepEqual(Object.keys(entry.env), ['SM_URL', 'SM_CLIENT', 'SM_TOKEN']);
    assert.deepEqual([entry.env.SM_URL, entry.env.SM_CLIENT], [s.base, 'Claude Code on laptop']);
    // Its own token, not the dashboard token: it reaches the tools and not the owner's settings.
    assert.notEqual(entry.env.SM_TOKEN, DASHBOARD_TOKEN);
    assert.deepEqual(await works(entry.env.SM_TOKEN), [200, 403]);
    assert.deepEqual((await tokens()).map((x: { name: string }) => x.name), ['Claude Code on laptop']);
    assert.ok(existsSync(join(t.home, '.claude.json.before-session-manager')), 'the file as it was is kept');
    assert.match(t.said(), /Made an AI app token "Claude Code on laptop"/);
    assert.match(t.said(), /The manager answers: 1 device|The manager answers: 0 device/);

    // For one project: the token in a private file, never in the project's .mcp.json.
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base, '--token', DASHBOARD_TOKEN, '--scope', 'project', '--name', 'Claude Code (example-project)'), 0, t.said());
    const project = json(join(t.cwd, '.mcp.json')).mcpServers.sessions;
    assert.equal(project.env.SM_TOKEN, undefined);
    assert.ok(project.env.SM_TOKEN_FILE.startsWith(join(t.home, '.session-manager', 'tokens')));
    assert.deepEqual(await works(readFileSync(project.env.SM_TOKEN_FILE, 'utf8').trim()), [200, 403]);
    assert.doesNotMatch(readFileSync(join(t.cwd, '.mcp.json'), 'utf8'), /eyJ/);

    // Taken out again: everything else stays; the project's token file goes.
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--remove'), 0);
    assert.deepEqual(Object.keys(json(join(t.home, '.claude.json')).mcpServers), ['other']);
    assert.equal(json(join(t.home, '.claude.json')).theme, 'dark');
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--remove', '--scope', 'project'), 0);
    assert.equal(existsSync(project.env.SM_TOKEN_FILE), false);
  } finally { t.cleanup(); await s.close(); }
});

test('Claude Desktop on Windows: every install\'s settings (Store and installer), kept as they were, one left out that moved', async () => {
  const { s, works } = await server();
  const t = tempHome('win32');
  try {
    const local = t.ctx.env.LOCALAPPDATA!;
    const store = join(local, 'Claude-Data', 'claude_1a2b3c', 'claude_desktop_config.json');
    const installer = join(t.ctx.env.APPDATA!, 'Claude', 'claude_desktop_config.json');
    const packaged = join(local, 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Claude');
    const moved = join(local, 'Packages', 'Claude_old456', 'LocalCache', 'Roaming', 'Claude');
    write(store, '﻿{ "preferences": { "sidebar": true } }');
    mkdirSync(dirname(installer), { recursive: true });
    mkdirSync(packaged, { recursive: true });
    write(join(moved, '.user-data-left-2026'), '');
    const app = (await s.api('POST', '/api/access/tokens', { name: 'Given app' })).json.token;
    assert.equal(await t.run('mcp', 'install', 'claude-desktop', '--url', s.base, '--token', app), 0, t.said());
    assert.match(t.said(), /Using the AI app token given/);
    for (const file of [store, installer, join(packaged, 'claude_desktop_config.json')]) {
      const entry = json(file).mcpServers.sessions;
      assert.deepEqual([entry.command, entry.args, entry.env.SM_TOKEN, entry.env.SM_CLIENT, entry.type], [process.execPath, [MAIN], app, 'Claude Desktop on laptop', undefined], file);
    }
    assert.deepEqual(json(store).preferences, { sidebar: true });
    assert.ok(existsSync(`${store}.before-session-manager`));
    assert.equal(existsSync(join(moved, 'claude_desktop_config.json')), false, 'an install whose data moved out is left alone');
    assert.deepEqual(await works(app), [200, 403]);
    assert.match(t.said(), /Quit Claude Desktop completely/);
  } finally { t.cleanup(); await s.close(); }
});

test('Claude Desktop on macOS and Linux, made where it goes when there are no settings yet', async () => {
  for (const [platform, dir] of [['darwin', ['Library', 'Application Support', 'Claude']], ['linux', ['.config', 'Claude']]] as const) {
    const t = tempHome(platform);
    try {
      assert.equal(await t.run('mcp', 'install', 'claude-desktop', '--url', 'https://manager.example.ts.net', '--dry-run'), 0, t.said());
      assert.equal(existsSync(join(t.home, ...dir)), false, 'a dry run writes nothing');
      assert.match(t.said(), /"SM_TOKEN": "<token>"/);
      t.input.stdin = 'an-ai-app-token';
      const fake: typeof fetch = async (_url, init) => new Response(JSON.stringify(String(init?.method) === 'GET' && String(_url).endsWith('/api/access') ? { error: 'no' } : { devices: [], sessions: [] }),
        { status: String(_url).endsWith('/api/access') ? 403 : 200 });
      t.ctx.fetch = fake;
      assert.equal(await t.run('mcp', 'install', 'claude-desktop', '--url', 'https://manager.example.ts.net', '--token-stdin'), 0, t.said());
      const entry = json(join(t.home, ...dir, 'claude_desktop_config.json')).mcpServers.sessions;
      assert.deepEqual([entry.env.SM_URL, entry.env.SM_TOKEN], ['https://manager.example.ts.net', 'an-ai-app-token']);
    } finally { t.cleanup(); }
  }
});

test('Codex and Grok: their TOML table replaced whole, the rest of the file kept, with time for send_prompt', async () => {
  const { s } = await server();
  const t = tempHome('linux');
  try {
    const codex = join(t.home, 'codex-home', 'config.toml');
    t.ctx.env.CODEX_HOME = dirname(codex);
    write(codex, [
      'model = "gpt-test"', '', '[mcp_servers.sessions]', 'command = "old"', '', '[mcp_servers.sessions.env]', 'SM_TOKEN = "old"', '',
      '[mcp_servers.other]', 'command = "keep-me"', '',
    ].join('\n'));
    assert.equal(await t.run('mcp', 'install', 'codex', '--url', s.base, '--token', DASHBOARD_TOKEN), 0, t.said());
    const text = readFileSync(codex, 'utf8');
    assert.match(text, /^model = "gpt-test"\n\n\[mcp_servers\.other\]\ncommand = "keep-me"\n\n\[mcp_servers\.sessions\]\n/);
    assert.doesNotMatch(text, /old/);
    assert.match(text, /\ntool_timeout_sec = 660\n/);
    assert.ok(text.includes(`command = ${JSON.stringify(process.execPath)}`));
    assert.ok(text.includes(`args = [${JSON.stringify(MAIN)}]`));
    assert.match(text, /env = \{ SM_URL = "http:\/\/127\.0\.0\.1:\d+", SM_CLIENT = "Codex on laptop", SM_TOKEN = "[\w.-]+" \}\n$/);
    assert.equal(await t.run('mcp', 'install', 'codex', '--url', s.base, '--scope', 'project'), 2);
    assert.match(t.said(), /Codex keeps its MCP servers for the whole account/);
    assert.equal(await t.run('mcp', 'install', 'codex', '--remove'), 0);
    assert.equal(readFileSync(codex, 'utf8'), 'model = "gpt-test"\n\n[mcp_servers.other]\ncommand = "keep-me"\n');

    assert.equal(await t.run('mcp', 'install', 'grok', '--url', s.base, '--token', DASHBOARD_TOKEN), 0, t.said());
    assert.match(readFileSync(join(t.home, '.grok', 'config.toml'), 'utf8'), /^\[mcp_servers\.sessions\]\n[\s\S]*SM_CLIENT = "Grok on laptop", SM_TOKEN = /);
    assert.equal(await t.run('mcp', 'install', 'grok', '--url', s.base, '--token', DASHBOARD_TOKEN, '--scope', 'project'), 0, t.said());
    const project = readFileSync(join(t.cwd, '.grok', 'config.toml'), 'utf8');
    assert.match(project, /SM_TOKEN_FILE = /);
    assert.doesNotMatch(project, /SM_TOKEN = /);
  } finally { t.cleanup(); await s.close(); }
});

test('Hermes: its own `hermes mcp add`, with the token in a file rather than on the command line', async () => {
  const { s } = await server();
  const t = tempHome('linux');
  try {
    t.programs.hermes = '/usr/local/bin/hermes';
    assert.equal(await t.run('mcp', 'install', 'hermes', '--url', s.base, '--token', DASHBOARD_TOKEN, '--name', 'Hermes on Telegram'), 0, t.said());
    const [file, args] = t.ran[0]!;
    assert.equal(file, '/usr/local/bin/hermes');
    const tokenFile = join(t.home, '.session-manager', 'tokens', 'hermes.token');
    assert.deepEqual(args, ['mcp', 'add', 'sessions', '--command', process.execPath, '--env', `SM_URL=${s.base}`, 'SM_CLIENT=Hermes on Telegram', `SM_TOKEN_FILE=${tokenFile}`, '--args', MAIN]);
    assert.ok(!args.some(a => a.includes(DASHBOARD_TOKEN) || /eyJ/.test(a)), 'no token on the command line');
    assert.match(readFileSync(tokenFile, 'utf8'), /^[\w-]+\.[\w-]+\.[\w-]+\n$/);
    assert.match(t.said(), /Restart Hermes, and its gateway if you use it from Telegram/);
    // Without Hermes here: the command to run, and no failure hidden.
    delete t.programs.hermes;
    assert.equal(await t.run('mcp', 'install', 'hermes', '--url', s.base, '--token', DASHBOARD_TOKEN), 1);
    assert.match(t.said(), /Hermes was not found here\. Run: hermes mcp add sessions --command /);
    t.programs.hermes = '/usr/local/bin/hermes';
    assert.equal(await t.run('mcp', 'install', 'hermes', '--remove'), 0);
    assert.deepEqual(t.ran.at(-1), ['/usr/local/bin/hermes', ['mcp', 'remove', 'sessions']]);
    assert.equal(existsSync(tokenFile), false);
  } finally { t.cleanup(); await s.close(); }
});

test('a dry run makes no token; a wrong token, a manager that does not answer and a missing address are said plainly', async () => {
  const { s, tokens } = await server();
  const t = tempHome('linux');
  try {
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base, '--token', DASHBOARD_TOKEN, '--dry-run'), 0);
    assert.deepEqual(await tokens(), []);
    assert.equal(existsSync(join(t.home, '.claude.json')), false);
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base, '--token', 'wrong-token'), 1);
    assert.match(t.said(), /Error: The manager did not take this token: it was taken back, mistyped, or is from another manager\./);
    const closed = createServer();
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>(resolve => closed.close(() => resolve()));
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', `http://127.0.0.1:${port}`, '--token', 'x'), 1);
    assert.match(t.said(), /did not answer \(ECONNREFUSED\)/);
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--token', 'x'), 2);
    assert.match(t.said(), /Which manager\? Give its address with --url/);
    assert.equal(await t.run('mcp', 'install', 'vscode'), 2);
    assert.match(t.said(), /Which app\? One of claude-code, claude-desktop, codex, grok, hermes/);
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--colour'), 2);
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base), 2);
    assert.match(t.said(), /No token: give the dashboard token or an AI app token/);
    assert.equal(existsSync(join(t.home, '.claude.json')), false, 'nothing written by any of them');
  } finally { t.cleanup(); await s.close(); }
});

test('on a worker\'s computer the manager\'s address comes from worker.json; on the manager\'s, both from manager.json', async () => {
  const { s, tokens } = await server();
  const t = tempHome('linux');
  try {
    write(join(t.home, '.session-manager', 'worker.json'), JSON.stringify({ managerUrl: `ws://127.0.0.1:${s.port}/worker`, token: 'w', roots: ['/srv'] }));
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--token', DASHBOARD_TOKEN), 0, t.said());
    assert.equal(json(join(t.home, '.claude.json')).mcpServers.sessions.env.SM_URL, s.base);
    write(join(t.home, '.session-manager', 'manager.json'), JSON.stringify({ port: s.port, dashboardToken: DASHBOARD_TOKEN }));
    assert.equal(await t.run('mcp', 'install', 'grok'), 0, t.said());
    assert.equal((await tokens()).length, 2);
  } finally { t.cleanup(); await s.close(); }
});
