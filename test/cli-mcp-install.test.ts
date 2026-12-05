// `session-manager mcp install`: each AI app's settings, written in a temporary home folder. The app
// gets an AI app token of its own (kept in a private file the settings name, never in them), made
// once and reused, taken back on --remove; nothing else in the files is lost, and the files as they
// were are kept in Session Manager's own data folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { DASHBOARD_TOKEN, startServer } from './manager-server-helpers.ts';
import { tempHome } from './cli-helpers.ts';
import { MAIN } from './mcp-helpers.ts';

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const firstLine = (path: string) => readFileSync(path, 'utf8').split('\n')[0]!;

async function server() {
  const s = await startServer();
  const tokens = async () => (await s.api('GET', '/api/access')).json.tokens.filter((t: { kind: string }) => t.kind === 'ai') as { id: string; name: string }[];
  const works = async (token: string) => [(await s.api('GET', '/api/state', undefined, token)).status, (await s.api('GET', '/api/access', undefined, token)).status];
  return { s, tokens, works };
}

test('Claude Code: its own token in a private file, named in ~/.claude.json; made once, kept on a re-run, taken back on --remove', async () => {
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
    const file = join(t.home, '.session-manager', 'tokens', 'claude-code.token');
    assert.deepEqual(entry, { type: 'stdio', command: process.execPath, args: [MAIN], env: { SM_URL: s.base, SM_CLIENT: 'Claude Code on laptop', SM_TOKEN_FILE: file } });
    assert.doesNotMatch(readFileSync(join(t.home, '.claude.json'), 'utf8'), /eyJ|SM_TOKEN"/, 'no token in the settings');
    // Its own token, not the dashboard token: it reaches the tools and not the owner's settings.
    const token = firstLine(file);
    assert.notEqual(token, DASHBOARD_TOKEN);
    assert.deepEqual(await works(token), [200, 403]);
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(t.restricted, [join(t.home, '.session-manager', 'tokens')]);
    // The file as it was is kept in the data folder, not beside it.
    const backups = readdirSync(join(t.home, '.session-manager', 'backups'));
    assert.equal(backups.length, 1);
    assert.equal(JSON.parse(readFileSync(join(t.home, '.session-manager', 'backups', backups[0]!), 'utf8')).theme, 'dark');
    assert.equal(existsSync(join(t.home, '.claude.json.before-session-manager')), false);

    // Again: the token it has is kept, and no more pile up.
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base, '--token', DASHBOARD_TOKEN), 0, t.said());
    assert.equal(firstLine(file), token);
    assert.match(t.said(), /Kept the AI app token "Claude Code on laptop" this app already has/);
    assert.deepEqual((await tokens()).map(x => x.name), ['Claude Code on laptop']);
    // Taken back by hand under Access: a re-run makes a new one, and takes back any stale one of that name.
    await s.api('POST', '/api/access/tokens', { name: 'Claude Code on laptop' });
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base, '--token', DASHBOARD_TOKEN, '--name', 'Claude Code on laptop'), 0);
    assert.equal(firstLine(file), token, 'still good: kept');
    assert.equal((await tokens()).length, 2);
    const listed = await tokens();
    await s.api('DELETE', `/api/access/tokens/${listed[0]!.id}`);
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base, '--token', DASHBOARD_TOKEN), 0, t.said());
    assert.notEqual(firstLine(file), token);
    assert.match(t.said(), /Took back 1 earlier token\(s\) called "Claude Code on laptop"/);
    assert.equal((await tokens()).length, 1);

    // Taken out again: everything else stays, the token file goes, and its token is taken back.
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--remove', '--url', s.base, '--token', DASHBOARD_TOKEN), 0, t.said());
    assert.deepEqual(Object.keys(json(join(t.home, '.claude.json')).mcpServers), ['other']);
    assert.equal(json(join(t.home, '.claude.json')).theme, 'dark');
    assert.equal(existsSync(file), false);
    assert.deepEqual(await tokens(), []);
    assert.match(t.said(), /the file as it was before the tools were first added is kept at .*backups/);
  } finally { t.cleanup(); await s.close(); }
});

test('for one project, Claude Code keeps the tools in ~/.claude.json under that folder, never in the project', async () => {
  const { s, works } = await server();
  const t = tempHome('win32');
  try {
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base, '--token', DASHBOARD_TOKEN, '--scope', 'project'), 0, t.said());
    assert.equal(existsSync(join(t.cwd, '.mcp.json')), false);
    const key = t.cwd.replace(/\\/g, '/');
    const entry = json(join(t.home, '.claude.json')).projects[key].mcpServers.sessions;
    assert.equal(entry.env.SM_TOKEN, undefined);
    assert.deepEqual(await works(firstLine(entry.env.SM_TOKEN_FILE)), [200, 403]);
    assert.deepEqual(readdirSync(t.cwd), [], 'nothing written into the project');
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--remove', '--scope', 'project'), 0);
    assert.deepEqual(json(join(t.home, '.claude.json')).projects[key].mcpServers, {});
  } finally { t.cleanup(); await s.close(); }
});

test('Claude Desktop on Windows: every install\'s settings (Store and installer), one left out that moved', async () => {
  const { s, works } = await server();
  const t = tempHome('win32');
  try {
    const local = t.ctx.env.LOCALAPPDATA!;
    const store = join(local, 'Claude-Data', 'claude_1a2b3c', 'claude_desktop_config.json');
    const installer = join(t.ctx.env.APPDATA!, 'Claude', 'claude_desktop_config.json');
    const packaged = join(local, 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Claude');
    const moved = join(local, 'Packages', 'Claude_old456', 'LocalCache', 'Roaming', 'Claude');
    write(store, '﻿{\r\n  "preferences": { "sidebar": true }\r\n}\r\n');
    mkdirSync(dirname(installer), { recursive: true });
    mkdirSync(packaged, { recursive: true });
    write(join(moved, '.user-data-left-2026'), '');
    const app = (await s.api('POST', '/api/access/tokens', { name: 'Given app' })).json.token;
    assert.equal(await t.run('mcp', 'install', 'claude-desktop', '--url', s.base, '--token', app), 0, t.said());
    assert.match(t.said(), /Using the AI app token given/);
    const file = join(t.home, '.session-manager', 'tokens', 'claude-desktop.token');
    for (const config of [store, installer, join(packaged, 'claude_desktop_config.json')]) {
      const entry = json(config).mcpServers.sessions;
      assert.deepEqual([entry.command, entry.args, entry.env.SM_TOKEN_FILE, entry.env.SM_CLIENT, entry.type], [process.execPath, [MAIN], file, 'Claude Desktop on laptop', undefined], config);
    }
    assert.equal(firstLine(file), app);
    assert.deepEqual(json(store).preferences, { sidebar: true });
    assert.match(readFileSync(store, 'utf8'), /\r\n/, 'its line endings kept');
    assert.equal(existsSync(join(moved, 'claude_desktop_config.json')), false, 'an install whose data moved out is left alone');
    assert.deepEqual(await works(app), [200, 403]);
    assert.match(t.said(), /Quit Claude Desktop completely/);
  } finally { t.cleanup(); await s.close(); }
});

test('Claude Desktop on macOS and Linux; a dry run makes no token and writes nothing', async () => {
  for (const [platform, dir] of [['darwin', ['Library', 'Application Support', 'Claude']], ['linux', ['.config', 'Claude']]] as const) {
    const t = tempHome(platform);
    try {
      assert.equal(await t.run('mcp', 'install', 'claude-desktop', '--url', 'https://manager.example.ts.net', '--dry-run'), 0, t.said());
      assert.equal(existsSync(join(t.home, ...dir)), false);
      assert.equal(existsSync(join(t.home, '.session-manager')), false);
      const fake: typeof fetch = async url => new Response(JSON.stringify(String(url).endsWith('/api/access') ? { error: 'no' } : { devices: [], sessions: [] }),
        { status: String(url).endsWith('/api/access') ? 403 : 200 });
      t.ctx.fetch = fake;
      t.input.stdin = 'an-ai-app-token';
      assert.equal(await t.run('mcp', 'install', 'claude-desktop', '--url', 'https://manager.example.ts.net', '--token-stdin'), 0, t.said());
      const entry = json(join(t.home, ...dir, 'claude_desktop_config.json')).mcpServers.sessions;
      assert.equal(entry.env.SM_URL, 'https://manager.example.ts.net');
      assert.equal(firstLine(entry.env.SM_TOKEN_FILE), 'an-ai-app-token');
    } finally { t.cleanup(); }
  }
});

test('Codex and Grok: their table replaced, the rest kept; a project\'s Grok file is kept out of git', async () => {
  const { s } = await server();
  const t = tempHome('linux');
  try {
    const codex = join(t.home, 'codex-home', 'config.toml');
    t.ctx.env.CODEX_HOME = dirname(codex);
    write(codex, ['model = "gpt-test"', '', '[mcp_servers.sessions]', 'command = "old"', '', '[mcp_servers.sessions.env]', 'SM_TOKEN = "old"', '', '[mcp_servers.other]', 'command = "keep-me"', ''].join('\n'));
    assert.equal(await t.run('mcp', 'install', 'codex', '--url', s.base, '--token', DASHBOARD_TOKEN), 0, t.said());
    const text = readFileSync(codex, 'utf8');
    assert.match(text, /^model = "gpt-test"\n\n\[mcp_servers\.other\]\ncommand = "keep-me"\n\n\[mcp_servers\.sessions\]\n/);
    assert.doesNotMatch(text, /old|SM_TOKEN =/);
    assert.match(text, /\ntool_timeout_sec = 660\n/);
    assert.ok(text.includes(`env = { SM_URL = ${JSON.stringify(s.base)}, SM_CLIENT = "Codex on laptop", SM_TOKEN_FILE = ${JSON.stringify(join(t.home, '.session-manager', 'tokens', 'codex.token'))} }`));
    assert.equal(await t.run('mcp', 'install', 'codex', '--url', s.base, '--scope', 'project'), 2);
    assert.match(t.said(), /Codex keeps its MCP servers for the whole account/);
    assert.equal(await t.run('mcp', 'install', 'codex', '--remove'), 0);
    assert.equal(readFileSync(codex, 'utf8'), 'model = "gpt-test"\n\n[mcp_servers.other]\ncommand = "keep-me"\n');

    mkdirSync(join(t.cwd, '.git', 'info'), { recursive: true });
    assert.equal(await t.run('mcp', 'install', 'grok', '--url', s.base, '--token', DASHBOARD_TOKEN, '--scope', 'project'), 0, t.said());
    assert.match(readFileSync(join(t.cwd, '.grok', 'config.toml'), 'utf8'), /SM_TOKEN_FILE = /);
    assert.match(readFileSync(join(t.cwd, '.git', 'info', 'exclude'), 'utf8'), /^\/\.grok\/config\.toml$/m);
    assert.match(t.said(), /kept out of git here/);
    assert.deepEqual(readdirSync(join(t.cwd, '.grok')), ['config.toml'], 'no backup beside it');
  } finally { t.cleanup(); await s.close(); }
});

test('Hermes: its own `hermes mcp add`, with the token in a file; without Hermes no token is made', async () => {
  const { s, tokens } = await server();
  const t = tempHome('linux');
  try {
    assert.equal(await t.run('mcp', 'install', 'hermes', '--url', s.base, '--token', DASHBOARD_TOKEN), 1);
    assert.match(t.said(), /Hermes was not found here/);
    assert.deepEqual(await tokens(), [], 'nothing made for an install that could not happen');
    t.programs.hermes = '/usr/local/bin/hermes';
    assert.equal(await t.run('mcp', 'install', 'hermes', '--url', s.base, '--token', DASHBOARD_TOKEN, '--name', 'Hermes on Telegram'), 0, t.said());
    const [file, args] = t.ran[0]!;
    assert.equal(file, '/usr/local/bin/hermes');
    const tokenFile = join(t.home, '.session-manager', 'tokens', 'hermes.token');
    assert.deepEqual(args, ['mcp', 'add', 'sessions', '--command', process.execPath, '--env', `SM_URL=${s.base}`, 'SM_CLIENT=Hermes on Telegram', `SM_TOKEN_FILE=${tokenFile}`, '--args', MAIN]);
    assert.ok(!args.some(a => a.includes(DASHBOARD_TOKEN) || /eyJ/.test(a)), 'no token on the command line');
    assert.match(readFileSync(tokenFile, 'utf8'), /^[\w-]+\.[\w-]+\.[\w-]+\nHermes on Telegram\n$/);
    // Hermes refusing: the token made for it is taken back again, and no file is left.
    t.ctx.run = async () => 1;
    assert.equal(await t.run('mcp', 'install', 'hermes', '--url', s.base, '--token', DASHBOARD_TOKEN, '--name', 'Hermes elsewhere'), 1);
    assert.deepEqual((await tokens()).map(x => x.name), ['Hermes on Telegram']);
    t.ctx.run = async (f, a) => { t.ran.push([f, a]); return 0; };
    assert.equal(await t.run('mcp', 'install', 'hermes', '--remove', '--url', s.base, '--token', DASHBOARD_TOKEN), 0);
    assert.deepEqual(t.ran.at(-1), ['/usr/local/bin/hermes', ['mcp', 'remove', 'sessions']]);
    assert.equal(existsSync(tokenFile), false);
    assert.deepEqual(await tokens(), [], 'its token taken back by its name');
  } finally { t.cleanup(); await s.close(); }
});

test('a settings file that cannot be edited stops the install before any token is made', async () => {
  const { s, tokens } = await server();
  const t = tempHome('linux');
  try {
    write(join(t.home, '.claude.json'), '{ "broken": ');
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base, '--token', DASHBOARD_TOKEN), 1);
    assert.match(t.said(), /\.claude\.json is not valid JSON, so it was left as it is/);
    write(join(t.home, '.grok', 'config.toml'), '[mcp_servers]\nsessions = { command = "x" }\n');
    assert.equal(await t.run('mcp', 'install', 'grok', '--url', s.base, '--token', DASHBOARD_TOKEN), 1);
    assert.match(t.said(), /already defines the "sessions" server in another form/);
    assert.deepEqual(await tokens(), []);
    assert.equal(readFileSync(join(t.home, '.grok', 'config.toml'), 'utf8'), '[mcp_servers]\nsessions = { command = "x" }\n');
  } finally { t.cleanup(); await s.close(); }
});

test('where a token may go: wrong tokens, unreachable and insecure managers, and manager.json\'s token kept at home', async () => {
  const { s, tokens } = await server();
  const t = tempHome('linux');
  try {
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
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--colour'), 2);
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base), 2);
    assert.match(t.said(), /No token: give the dashboard token or an AI app token/);
    // Plain http outside this machine and the tailnet; a name and password in the address.
    t.lines.length = 0;
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', 'http://manager.example.com:7400', '--token', 'x'), 2);
    assert.match(t.said(), /is plain http to a machine outside this computer and the tailnet/);
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', 'https://alex:hunter2@manager.example.ts.net', '--token', 'x'), 2);
    assert.doesNotMatch(t.said(), /hunter2/);
    // manager.json's token is not sent to another manager named with --url.
    write(join(t.home, '.session-manager', 'manager.json'), JSON.stringify({ port: s.port, dashboardToken: DASHBOARD_TOKEN }));
    let sent = 0;
    t.ctx.fetch = async () => { sent++; return new Response('{}', { status: 500 }); };
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', 'https://manager.example.ts.net'), 2);
    assert.match(t.said(), /No token: give the dashboard token/);
    assert.equal(sent, 0);
    t.ctx.fetch = fetch;
    // ...but used for this machine's own manager.
    assert.equal(await t.run('mcp', 'install', 'grok'), 0, t.said());
    assert.equal((await tokens()).length, 1);
    assert.equal(existsSync(join(t.home, '.claude.json')), false, 'nothing written by the refused ones');
  } finally { t.cleanup(); await s.close(); }
});
