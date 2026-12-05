// The app's version: one source. A release is its tag (v1.2.3); the repository itself says
// "0.0.0-development", and whatever makes a copy from a tag (the Windows installer, the source
// tarball, deploy/install.sh) writes that version into package.json. Everything that shows or acts
// on the version (the join commands, `session-manager manager pair`, the dashboard's Add a computer)
// reads it from package.json through here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The folder with package.json (the app folder). */
export const APP_ROOT = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\/]+$/, '');

/** package.json's version in that folder, or '' when it cannot be read. */
export function readAppVersion(appDir: string = APP_ROOT): string {
  try {
    return String(JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')).version ?? '');
  } catch {
    return '';
  }
}
