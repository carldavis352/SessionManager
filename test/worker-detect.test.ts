// Which CLIs a device offers: AI CLIs where installed, terminals only where switched on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectClis } from '../src/worker/cli/detect.ts';

async function dirs() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'sm-detect-')));
  return { home: join(base, 'home'), data: join(base, 'data'), cleanup: () => rm(base, { recursive: true, force: true }) };
}

const installed = (...names: string[]) => {
  const asked: string[] = [];
  const find = async (name: string) => { asked.push(name); return names.includes(name) ? `/opt/tools/${name}` : undefined; };
  return { find, asked };
};

test('AI CLIs found are listed with their models; missing ones are left out', async () => {
  const d = await dirs();
  try {
    const { find } = installed('claude', 'codex', 'tmux');
    const clis = await detectClis(false, 'linux', d.home, d.data, find);
    assert.deepEqual(clis.map(c => [c.provider, c.path]), [['claude', '/opt/tools/claude'], ['codex', '/opt/tools/codex']]);
    assert.deepEqual(clis[0]!.models!.map(m => m.id), ['fable', 'opus', 'sonnet', 'haiku']);
  } finally {
    await d.cleanup();
  }
});

test('terminals are offered only where switched on: tmux off Windows, PowerShell on it', async () => {
  const d = await dirs();
  try {
    const all = installed('tmux', 'powershell');
    assert.deepEqual(await detectClis(false, 'linux', d.home, d.data, all.find), []);
    assert.ok(!all.asked.includes('tmux') && !all.asked.includes('powershell'), 'not even looked for');
    assert.deepEqual((await detectClis(true, 'linux', d.home, d.data, all.find)).map(c => c.provider), ['tmux']);
    assert.deepEqual((await detectClis(true, 'win32', d.home, d.data, all.find)).map(c => c.provider), ['powershell']);
    const ps = (await detectClis(true, 'win32', d.home, d.data, all.find))[0]!;
    assert.equal(ps.models, undefined, 'a terminal has no models');
  } finally {
    await d.cleanup();
  }
});
