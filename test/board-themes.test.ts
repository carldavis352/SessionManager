import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { boardThemes } from '../src/manager/board-themes.ts';
import { isBoardTheme, palette } from '../src/shared/protocol/board-theme.ts';

const colors = Object.fromEntries(palette.map(key => [key, '#123abc']));
const valid = { name: 'Example', font: 'system', shape: 'square', compact: false, colors };

test('board themes allow only known styles and literal colors', () => {
  const theme = { ...valid, id: 'example' };
  assert.ok(isBoardTheme(theme));
  for (const change of [
    { id: 'default' }, { id: '../other' }, { font: 'url(remote)' }, { shape: null },
    { labels: { missing: 'Unknown' } }, { logo: 'https://example.com/logo.png' },
    { colors: { ...colors, bg: 'url(remote)' } }, { colors: { ...colors, extra: '#111111' } },
  ]) assert.equal(isBoardTheme({ ...theme, ...change }), false);
});

test('optional private packages are isolated from broken and linked directories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'board-themes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.deepEqual(await boardThemes(root), []);
  const folder = join(root, 'themes');
  async function add(id: string, body: string) {
    await mkdir(join(folder, id), { recursive: true });
    await writeFile(join(folder, id, 'theme.json'), body);
  }
  await add('broken', '{');
  await add('large', JSON.stringify(valid) + ' '.repeat(8192));
  await add('missing-logo', JSON.stringify({ ...valid, logo: true }));
  await add('example', JSON.stringify({ ...valid, id: 'override', script: 'unused' }));
  await symlink(join(folder, 'example'), join(folder, 'linked'), 'junction');
  assert.deepEqual(JSON.parse(JSON.stringify(await boardThemes(root))), [{ ...valid, id: 'example' }]);
});
