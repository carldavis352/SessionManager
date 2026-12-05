// `session-manager overseer setup` (the overseer's folder on the manager's machine) and
// `session-manager mcp doctor` (whether the tools can work here), in temporary home folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadManagerConfig } from '../src/shared/config.ts';
import { DASHBOARD_TOKEN, socketWorker, startServer } from './manager-server-helpers.ts';
import { device } from './manager-helpers.ts';
import { tempHome } from './cli-helpers.ts';
import { MAIN } from './mcp-helpers.ts';

const write = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const WORKER_TOKEN = ['worker', 'token', 'for', 'cli', 'tests', '0123456789'].join('-');

/** A manager's machine that also runs a worker, as the overseer needs. */
function managerMachine(t: ReturnType<typeof tempHome>, withWorker = true) {
  const data = join(t.home, '.session-manager');
  const roots = join(t.home, 'projects');
  write(join(data, 'manager.json'), JSON.stringify({ port: 7410, dashboardToken: DASHBOARD_TOKEN, workerToken: WORKER_TOKEN, publicNames: ['manager.example.ts.net'] }, null, 2));
  write(join(data, 'worker.json'), JSON.stringify({ managerUrl: 'ws://127.0.0.1:7410/worker', token: WORKER_TOKEN, roots: [roots] }));
  if (withWorker) write(join(data, 'worker-state.json'), JSON.stringify({ deviceId: 'dev-host', sessions: [] }));
  return { data, roots };
}

test('overseer setup: its folder inside the approved ones, its instructions and tools for each CLI, and manager.json told', async () => {
  const t = tempHome('linux');
  try {
    const { data, roots } = managerMachine(t);
    assert.equal(await t.run('overseer', 'setup', '--dry-run'), 0, t.said());
    assert.equal(existsSync(join(roots, 'session-overseer')), false, 'a dry run writes nothing');
    assert.equal(JSON.parse(readFileSync(join(data, 'manager.json'), 'utf8')).overseer, undefined);

    assert.equal(await t.run('overseer', 'setup'), 0, t.said());
    const folder = join(roots, 'session-overseer');
    assert.match(readFileSync(join(folder, 'AGENTS.md'), 'utf8'), /^# Session overseer/);
    assert.equal(readFileSync(join(folder, 'CLAUDE.md'), 'utf8').trim(), '@AGENTS.md');
    assert.deepEqual(JSON.parse(readFileSync(join(folder, '.claude', 'settings.json'), 'utf8')), { permissions: { allow: ['mcp__sessions'] }, enabledMcpjsonServers: ['sessions'] });
    // No token in any of them: on this account the tools read manager.json.
    assert.deepEqual(JSON.parse(readFileSync(join(folder, '.mcp.json'), 'utf8')).mcpServers.sessions,
      { type: 'stdio', command: process.execPath, args: [MAIN], env: { SM_CLIENT: 'Claude overseer' } });
    assert.match(readFileSync(join(folder, '.grok', 'config.toml'), 'utf8'), /env = \{ SM_CLIENT = "Grok overseer" \}/);
    assert.match(readFileSync(join(folder, '.codex', 'config.toml'), 'utf8'), /env = \{ SM_CLIENT = "ChatGPT overseer" \}/);
    for (const file of ['.mcp.json', join('.grok', 'config.toml'), join('.codex', 'config.toml')]) {
      assert.doesNotMatch(readFileSync(join(folder, file), 'utf8'), /SM_TOKEN|dashboard-token/, file);
    }
    // manager.json: the overseer added, nothing else changed, and the manager reads it.
    const manager = JSON.parse(readFileSync(join(data, 'manager.json'), 'utf8'));
    assert.deepEqual(manager.overseer, { deviceId: 'dev-host', folder });
    assert.deepEqual(manager.publicNames, ['manager.example.ts.net']);
    assert.deepEqual((await loadManagerConfig(join(data, 'manager.json'), {})).overseer, { deviceId: 'dev-host', folder });
    assert.match(t.said(), /Restart the manager, then use Overseer in the dashboard \(Claude, Codex or Grok; agy is never the overseer\)/);

    // Again after the owner edited its instructions: theirs are kept.
    writeFileSync(join(folder, 'AGENTS.md'), '# Mine\n');
    assert.equal(await t.run('overseer', 'setup'), 0, t.said());
    assert.equal(readFileSync(join(folder, 'AGENTS.md'), 'utf8'), '# Mine\n');
    assert.match(t.said(), /already names this folder as the overseer's/);

    // A folder outside the approved ones is warned about.
    assert.equal(await t.run('overseer', 'setup', '--folder', join(t.base, 'elsewhere')), 0);
    assert.match(t.said(), /is not inside this machine's approved folders/);
  } finally { t.cleanup(); }
});

test('overseer setup keeps every setting of a manager.json saved with a byte-order mark, and keeps it as it was first', async () => {
  const t = tempHome('linux');
  try {
    const { data } = managerMachine(t);
    const path = join(data, 'manager.json');
    const before = `﻿${JSON.stringify({ port: 7410, dashboardToken: DASHBOARD_TOKEN, workerToken: WORKER_TOKEN }, null, 2)}\r\n`;
    writeFileSync(path, before);
    assert.equal(await t.run('overseer', 'setup'), 0, t.said());
    const after = JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''));
    assert.deepEqual([after.port, after.dashboardToken, after.workerToken], [7410, DASHBOARD_TOKEN, WORKER_TOKEN]);
    assert.equal(after.overseer.deviceId, 'dev-host');
    const backups = join(data, 'backups');
    assert.equal(readFileSync(join(backups, readdirSync(backups).find(f => f.startsWith('manager.json.'))!), 'utf8'), before);
    // One that is not a JSON object is left alone.
    writeFileSync(path, '[1, 2]');
    assert.equal(await t.run('overseer', 'setup', '--folder', join(t.home, 'projects', 'other')), 2);
    assert.equal(readFileSync(path, 'utf8'), '[1, 2]');
  } finally { t.cleanup(); }
});

test('overseer setup refuses where there is no manager, or no worker on its account', async () => {
  const t = tempHome('linux');
  try {
    assert.equal(await t.run('overseer', 'setup'), 2);
    assert.match(t.said(), /No manager here: .* has no dashboard token/);
    managerMachine(t, false);
    assert.equal(await t.run('overseer', 'setup'), 2);
    assert.match(t.said(), /No worker has run as this account here/);
  } finally { t.cleanup(); }
});

test('mcp doctor: the manager answers, the token is taken, the tools start; and which apps have them', async () => {
  const s = await startServer();
  const w = await socketWorker(s.port, device());
  const t = tempHome('linux');
  try {
    const app = (await s.api('POST', '/api/access/tokens', { name: 'Doctor test' })).json.token;
    assert.equal(await t.run('mcp', 'install', 'claude-code', '--url', s.base, '--token', app), 0, t.said());
    t.lines.length = 0;
    assert.equal(await t.run('mcp', 'doctor', '--url', s.base, '--token', app), 0, t.said());
    const said = t.said();
    assert.match(said, /^ok {7}Node \d+/);
    assert.match(said, /ok {7}The manager answers and takes the token: 1 device\(s\) \(1 connected\), 0 session\(s\)/);
    assert.match(said, /ok {7}An AI app \(or session\) token/);
    assert.match(said, /ok {7}The tools start and answer: 24 tools; list_devices: "workstation: connected \(linux\)"/);
    assert.match(said, new RegExp(`Apps with the session tools here:\\n {2}Claude Code: ${join(t.home, '.claude.json').replace(/\\/g, '\\\\')}`));
    assert.doesNotMatch(said, /PROBLEM/);

    t.lines.length = 0;
    assert.equal(await t.run('mcp', 'doctor', '--url', s.base, '--token', 'wrong'), 1);
    assert.match(t.said(), /PROBLEM {2}The manager did not take this token/);
    t.lines.length = 0;
    assert.equal(await t.run('mcp', 'doctor', '--url', s.base, '--token', DASHBOARD_TOKEN), 0, t.said());
    assert.match(t.said(), /note {5}That is the owner's token/);
  } finally { t.cleanup(); w.close(); await s.close(); }
});
