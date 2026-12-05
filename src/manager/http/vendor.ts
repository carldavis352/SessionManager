// The editor in the Repos view (Monaco): its ready-made browser build, served as it is installed
// under /vendor/monaco/, to signed-in pages only. Its files with a build hash in their names never
// change; the rest are checked against the installed copy each time.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { StaticFiles } from './static.ts';

export const VENDOR_MONACO = '/vendor/monaco/';
const HASHED = /-[\w-]{8}\.(?:js|css|ttf)$/;

export function vendorFiles(projectRoot: string): (req: IncomingMessage, res: ServerResponse, path: string) => Promise<boolean> {
  const monaco = new StaticFiles(join(projectRoot, 'node_modules', 'monaco-editor', 'min'));
  return (req, res, path) => {
    if (!path.startsWith(VENDOR_MONACO)) return Promise.resolve(false);
    const rest = path.slice(VENDOR_MONACO.length - 1);
    return monaco.serve(req, res, rest, HASHED.test(rest) ? 'public, max-age=31536000, immutable' : 'no-cache');
  };
}
