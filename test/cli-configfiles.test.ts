// Editing other apps' settings files: only the server's own table or entry changes; a server written
// another way is not guessed at; links, line endings, multi-line strings and an app writing the file
// at the same moment are all respected; the file as it was is kept outside the folder it is in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editJson, editToml } from '../src/cli/configfiles.ts';
import { tomlWithServer } from '../src/cli/toml.ts';

const server = { command: '/usr/bin/node', args: ['/opt/sm/src/mcp/main.ts'], env: { SM_CLIENT: 'Codex on laptop' } };
const TABLE = '[mcp_servers.sessions]\ncommand = "/usr/bin/node"\nargs = ["/opt/sm/src/mcp/main.ts"]\nenv = { SM_CLIENT = "Codex on laptop" }\n';

function temp() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-cfg-')));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('TOML: the table goes in and out without touching anything else, CRLF and multi-line strings included', () => {
  const user = [
    'model = "gpt-test"', '', '', '', 'notes = """', '[mcp_servers.sessions]', 'not a table: inside a string', '"""',
    "path = '''C:\\tools\\'''", '[profiles.work]', 'x = 1  # [mcp_servers.sessions] in a comment', '',
  ].join('\r\n');
  const added = tomlWithServer(user, 'sessions', server);
  assert.ok(added.startsWith(user), 'everything before is byte for byte as it was');
  assert.equal(added.slice(user.length), `\r\n${TABLE.replace(/\n/g, '\r\n')}`);
  assert.equal(tomlWithServer(added, 'sessions', undefined), user);
  assert.equal(tomlWithServer(added, 'sessions', server), added, 'the same again changes nothing');
  // Quoted, and with sub-tables: all of it is the server's.
  const quoted = 'a = 1\n\n[mcp_servers."sessions"]\ncommand = "old"\n\n[mcp_servers.sessions.env]\nSM_TOKEN = "old"\n\n[b]\nc = 2\n';
  assert.equal(tomlWithServer(quoted, 'sessions', undefined), 'a = 1\n\n[b]\nc = 2\n');
});

test('TOML: a server written another way, or a string left open, leaves the file alone with a reason', () => {
  for (const [text, why] of [
    ['mcp_servers.sessions.command = "x"\n', /line 1 already defines the "sessions" server in another form/],
    ['[mcp_servers]\nsessions = { command = "x" }\n', /line 2 already defines/],
    ['[mcp_servers]\n"sessions".command = "x"\n', /line 2 already defines/],
    ['mcp_servers = { sessions = { command = "x" } }\n', /line 1 already defines/],
    ['[[mcp_servers.sessions]]\ncommand = "x"\n', /a list of tables/],
    ['x = """\nnever closed\n', /multi-line string in it is not closed/],
  ] as const) {
    assert.throws(() => tomlWithServer(text, 'sessions', server), why, text);
  }
  // Another server under [mcp_servers] is fine.
  assert.match(tomlWithServer('[mcp_servers]\nother = { command = "y" }\n', 'sessions', server), /other = \{ command = "y" \}\n\n\[mcp_servers\.sessions\]/);
});

test('a linked settings file is edited where it points, and the link stays', async t => {
  const { dir, cleanup } = temp();
  try {
    const real = join(dir, 'dotfiles', 'config.toml');
    mkdirSync(join(dir, 'dotfiles'));
    writeFileSync(real, 'model = "m"\n');
    const link = join(dir, 'config.toml');
    try { symlinkSync(real, link); } catch { t.skip('this account cannot make links here'); return; }
    const edited = await editToml(link, 'sessions', server, { backupDir: join(dir, 'backups') });
    assert.equal(edited.path, real);
    assert.ok(lstatSync(link).isSymbolicLink());
    assert.match(readFileSync(real, 'utf8'), /^model = "m"\n\n\[mcp_servers\.sessions\]/);
  } finally { cleanup(); }
});

test('an app writing the file meanwhile keeps its change; the file as it was is kept once, in the backup folder', async () => {
  const { dir, cleanup } = temp();
  try {
    const file = join(dir, 'project', 'settings.json');
    mkdirSync(join(dir, 'project'));
    writeFileSync(file, '{ "theme": "dark" }');
    let calls = 0;
    const edited = await editJson(file, value => {
      // The app writes the file just as the edit is made.
      if (calls++ === 0) writeFileSync(file, '{ "theme": "dark", "lastSeen": 5 }');
      value.mcpServers = { sessions: { command: 'node' } };
    }, { backupDir: join(dir, 'backups') });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { theme: 'dark', lastSeen: 5, mcpServers: { sessions: { command: 'node' } } });
    assert.equal(calls, 2);
    assert.deepEqual(readdirSync(join(dir, 'project')), ['settings.json'], 'nothing beside it');
    assert.equal(readFileSync(edited.backup!, 'utf8'), '{ "theme": "dark", "lastSeen": 5 }');
    // An app that keeps writing: given up on, not overwritten.
    await assert.rejects(editJson(file, value => { writeFileSync(file, `{ "n": ${Math.random()} }`); value.x = 1; }), /kept changing while it was being edited/);
    // A second change keeps the first backup.
    const again = await editJson(file, value => { value.more = true; }, { backupDir: join(dir, 'backups') });
    assert.equal(again.backup, undefined);
    assert.equal(readdirSync(join(dir, 'backups')).length, 1);
    // Taking out what is not there changes nothing, and makes no file.
    assert.equal((await editJson(join(dir, 'missing.json'), value => { delete value.mcpServers; })).changed, false);
    assert.equal((await editToml(join(dir, 'missing.toml'), 'sessions', undefined)).changed, false);
    assert.deepEqual(readdirSync(dir).sort(), ['backups', 'project']);
  } finally { cleanup(); }
});
