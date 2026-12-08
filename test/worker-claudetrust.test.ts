// Claude Code asks about each --add-dir folder it does not trust, every run: the folder holding the
// sessions' Docs folders is marked trusted in its settings once, so no session stops at that question.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliInfo, SessionInfo } from '../src/shared/protocol/index.ts';
import { claude } from '../src/worker/cli/claude.ts';
import { codex } from '../src/worker/cli/codex.ts';
import { claudeFolderKey, claudeSettingsFile, trustFolderForClaude } from '../src/worker/cli/claudetrust.ts';
import { restartArgs, startArgs } from '../src/worker/sessions/launch.ts';

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
const cli = { name: 'claude', path: 'claude', version: '2.1.337' } as unknown as CliInfo;

function home(): { base: string; file: string; settings: () => any } {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-claudetrust-')));
  const file = join(base, '.claude.json');
  return { base, file, settings: () => JSON.parse(readFileSync(file, 'utf8')) };
}

test('the folder is marked trusted in Claude Code\'s settings, keeping everything else there', async () => {
  const h = home();
  try {
    writeFileSync(h.file, JSON.stringify({ numStartups: 3, projects: { '/work/acme-web': { allowedTools: ['Bash'], hasTrustDialogAccepted: true } } }));
    assert.equal(await trustFolderForClaude(h.file, '/data/docs', 'linux'), true);
    const now = h.settings();
    assert.equal(now.numStartups, 3);
    assert.deepEqual(now.projects['/work/acme-web'], { allowedTools: ['Bash'], hasTrustDialogAccepted: true });
    assert.deepEqual(now.projects['/data/docs'], { hasTrustDialogAccepted: true });
    // Already trusted: the file is left as it is.
    const before = statSync(h.file).mtimeMs;
    const text = readFileSync(h.file, 'utf8');
    assert.equal(await trustFolderForClaude(h.file, '/data/docs', 'linux'), true);
    assert.equal(readFileSync(h.file, 'utf8'), text);
    assert.equal(statSync(h.file).mtimeMs, before);
    // An entry Claude Code keeps for the folder keeps what it had.
    writeFileSync(h.file, JSON.stringify({ projects: { '/data/docs': { lastCost: 1, hasTrustDialogAccepted: false } } }));
    assert.equal(await trustFolderForClaude(h.file, '/data/docs', 'linux'), true);
    assert.deepEqual(h.settings().projects['/data/docs'], { lastCost: 1, hasTrustDialogAccepted: true });
  } finally {
    rmSync(h.base, { recursive: true, force: true });
  }
});

test('Claude Code\'s settings are never made or overwritten when they are not there or not JSON', async () => {
  const h = home();
  try {
    assert.equal(await trustFolderForClaude(h.file, '/data/docs', 'linux'), false);
    assert.equal(existsSync(h.file), false);
    writeFileSync(h.file, '{ half written');
    assert.equal(await trustFolderForClaude(h.file, '/data/docs', 'linux'), false);
    assert.equal(readFileSync(h.file, 'utf8'), '{ half written');
    writeFileSync(h.file, '[1, 2]');
    assert.equal(await trustFolderForClaude(h.file, '/data/docs', 'linux'), false);
    assert.equal(readFileSync(h.file, 'utf8'), '[1, 2]');
  } finally {
    rmSync(h.base, { recursive: true, force: true });
  }
});

test('the folder is named as Claude Code names it, and its settings are where it keeps them', () => {
  assert.equal(claudeFolderKey('C:\\Users\\alex\\.session-manager\\docs', 'win32').replace(/^[a-z]:/i, d => d.toUpperCase()).endsWith('/Users/alex/.session-manager/docs'), process.platform === 'win32');
  assert.equal(claudeFolderKey('/home/alex/.session-manager/docs', 'linux'), '/home/alex/.session-manager/docs');
  assert.equal(claudeSettingsFile('/home/alex', {}), join('/home/alex', '.claude.json'));
  assert.equal(claudeSettingsFile('/home/alex', { CLAUDE_CONFIG_DIR: '/etc/claude-alex' }), join('/etc/claude-alex', '.claude.json'));
});

test('a Claude session started or resumed with its Docs folder finds the folder holding them trusted', async () => {
  const h = home();
  const docsRoot = join(h.base, 'data', 'docs');
  const roots = [h.base];
  try {
    writeFileSync(h.file, JSON.stringify({ projects: {} }));
    const started = await startArgs({ provider: 'claude', cwd: h.base, prompt: 'Go' } as any, h.base, 'Go', ID, { provider: claude, cli, home: h.base, roots, docsRoot });
    assert.ok(started.args.includes(join(docsRoot, ID)), 'the Docs folder is given');
    assert.equal(h.settings().projects[claudeFolderKey(docsRoot)].hasTrustDialogAccepted, true);
    // Taken out again (as by hand): a resume puts it back before Claude Code starts.
    writeFileSync(h.file, JSON.stringify({ projects: {} }));
    const info = { id: ID, provider: 'claude', cwd: h.base, providerSessionId: ID, transcriptPath: join(h.base, 't.jsonl') } as unknown as SessionInfo;
    await restartArgs(info, { provider: claude, cli, home: h.base, roots, docsRoot });
    assert.equal(h.settings().projects[claudeFolderKey(docsRoot)]?.hasTrustDialogAccepted, true);
  } finally {
    rmSync(h.base, { recursive: true, force: true });
  }
});

test('other CLIs leave Claude Code\'s settings alone', async () => {
  const h = home();
  try {
    writeFileSync(h.file, JSON.stringify({ projects: {} }));
    const codexCli = { name: 'codex', path: 'codex', version: '1.0.0' } as unknown as CliInfo;
    await startArgs({ provider: 'codex', cwd: h.base, prompt: 'Go' } as any, h.base, 'Go', ID, { provider: codex, cli: codexCli, home: h.base, roots: [h.base], docsRoot: join(h.base, 'docs') });
    assert.deepEqual(h.settings(), { projects: {} });
  } finally {
    rmSync(h.base, { recursive: true, force: true });
  }
});
