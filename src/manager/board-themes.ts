import { lstat, readFile, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { type BoardTheme, isBoardTheme, themeId } from '../shared/protocol/board-theme.ts';

async function smallFile(path: string, limit: number) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid theme file');
  return readFile(path);
}

/** Owner-installed directories only. Never follow a package or asset link. */
export async function boardThemes(root: string): Promise<BoardTheme[]> {
  const themes: BoardTheme[] = [];
  try {
    const folder = join(root, 'themes');
    if (!(await lstat(folder)).isDirectory()) return [];
    for await (const entry of await opendir(folder)) {
      if (!entry.isDirectory() || !themeId(entry.name)) continue;
      try {
        const dir = join(folder, entry.name);
        const manifest = JSON.parse((await smallFile(join(dir, 'theme.json'), 8192)).toString('utf8'));
        const { name, colors, shape, font, compact, heading, labels } = manifest;
        const theme: Record<string, unknown> = { id: entry.name, name, colors, shape, font, compact, heading, labels };
        if (manifest.overview !== undefined) theme.overview = manifest.overview;
        if (manifest.stylesheet === true) {
          theme.stylesheet = (await smallFile(join(dir, 'styles.css'), 16384)).toString('utf8');
        }
        if (manifest.logo !== undefined && typeof manifest.logo !== 'boolean') continue;
        if (manifest.logo === true) {
          const png = await smallFile(join(dir, 'logo.png'), 128 * 1024);
          theme.logo = 'data:image/png;base64,' + png.toString('base64');
        }
        if (isBoardTheme(theme)) themes.push(theme);
        if (themes.length === 24) break;
      } catch { /* A broken package must not disable the others. */ }
    }
  } catch { /* A themes folder is optional. */ }
  return themes.sort((a, b) => a.name.localeCompare(b.name));
}
