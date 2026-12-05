// Pictures and other files sent from the dashboard for an AI session to look at. They are saved in
// the folder the owner chose in the dashboard for the session or its device, which the manager
// sends with each; else in the device's uploads folder (`uploadFolder` in worker.json; the
// account's Downloads folder unless it is set). The prompt names where. A folder chosen in the
// dashboard must be inside that uploads folder or an approved one (confinedUploads).
import { mkdir, open, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { MAX_UPLOAD_BYTES, sanitizeFileName } from '../../shared/protocol/index.ts';
import { insideOrEqual } from '../../shared/transcripts/index.ts';
import { insideGit, localPath, plainPath, realRoots, rootOf } from './roots.ts';

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
/** Any other file: as large as an upload into a repository. */
export const MAX_FILE_BYTES = MAX_UPLOAD_BYTES;

export type UploadKind = 'picture' | 'file';

/** The picture format, from the file's own first bytes rather than its name. */
export function imageType(bytes: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | undefined {
  const starts = (...values: number[]) => values.every((v, i) => bytes[i] === v);
  const ascii = (from: number, text: string) => [...text].every((c, i) => bytes[from + i] === c.charCodeAt(0));
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (starts(0xff, 0xd8, 0xff)) return 'jpg';
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'webp';
  return undefined;
}

/** Where uploads go: `configured` (a leading ~ is the home folder), or the account's Downloads folder. */
export function uploadsFolder(configured: string | undefined, home: string): string {
  const value = configured?.trim();
  if (!value) return join(home, 'Downloads');
  if (value === '~') return home;
  return resolve(/^~[\\/]/.test(value) ? join(home, value.slice(2)) : value);
}

/**
 * A folder the owner chose in the dashboard, for the device or one session: a whole path, or one
 * from the home folder (~). Anything else is refused rather than taken from where the worker runs.
 */
export function chosenFolder(given: string, home: string, shareRoots: string[] = []): string {
  const value = given.trim();
  if (value === '~' || /^~[\\/]/.test(value)) return uploadsFolder(value, home);
  if (!value || !isAbsolute(value) || /[\0\r\n]/.test(value)) throw new Error(`Not a whole path to a folder: ${given.slice(0, 200)}`);
  return resolve(localPath(value, 'Folder', shareRoots));
}

/** The real path `path` will have: its nearest folder that exists, resolved, with the rest after it. */
async function realFuture(path: string): Promise<string> {
  const rest: string[] = [];
  for (let at = resolve(path); ;) {
    try {
      return join(plainPath(await realpath(at)), ...rest.reverse());
    } catch {
      const up = dirname(at);
      if (up === at) throw new Error(`Folder cannot be used: ${path.slice(0, 200)}`);
      rest.push(basename(at));
      at = up;
    }
  }
}

/** Where the worker's uploads may go: its own uploads folder (worker.json) and the approved folders. */
export interface UploadPlaces {
  home: string;
  /** The device's uploads folder (uploadsFolder). */
  uploads: string;
  roots: string[];
}

/**
 * A folder the owner chose in the dashboard (chosenFolder), allowed only inside the device's own
 * uploads folder or inside an approved folder (not in .git), after links are resolved. So a request
 * can never put a file in a place the system runs things from (a Startup or autostart folder).
 */
export async function confinedUploads(given: string, places: UploadPlaces): Promise<string> {
  // A share only inside an approved folder or the uploads folder set on one.
  const folder = chosenFolder(given, places.home, [...places.roots, places.uploads]);
  const real = await realFuture(folder);
  if (insideOrEqual(await realFuture(places.uploads), real)) return real;
  const roots = await realRoots(places.roots);
  const root = rootOf(roots, real);
  if (root && !insideGit(root, real)) return real;
  throw new Error(`Files can only be saved in this device's uploads folder or in an approved folder: ${given.slice(0, 200)}`);
}

/** Files the system opens as links or settings rather than as what they hold: never saved. */
const SHORTCUT = /\.(?:lnk|url|desktop|scf|library-ms|searchconnector-ms|settingcontent-ms)$/i;

/** What the file is saved as: the extension its content (a picture) or its name (another file) says. */
function extension(name: string, bytes: Uint8Array, kind: UploadKind): string {
  if (SHORTCUT.test(name.trim().replace(/[. ]+$/, ''))) throw new Error('Shortcuts and links cannot be sent as files');
  if (!bytes.length) throw new Error(`The ${kind} is empty`);
  if (kind === 'picture') {
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('The picture is larger than 15 MB');
    const type = imageType(bytes);
    if (!type) throw new Error('Only PNG, JPEG, GIF and WebP pictures can be added');
    return type;
  }
  if (bytes.length > MAX_FILE_BYTES) throw new Error(`The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  return name.match(/\.([A-Za-z0-9]{1,10})$/)?.[1] ?? '';
}

/**
 * Saves a picture or another file in `folder` (made if it is missing) and returns its path. A
 * picture must be one (PNG, JPEG, GIF or WebP, told from its first bytes) and is named for what it
 * is; another file keeps the extension of its name. The name is made safe (sanitizeFileName), so
 * it cannot put the file anywhere else, and starts with when it came; nothing there is written over
 * or removed (it may be the owner's own Downloads).
 */
export async function saveUpload(folder: string, name: string, bytes: Uint8Array, kind: UploadKind = 'picture', now = new Date()): Promise<string> {
  // Its own name only, without any folders it was sent with.
  const safe = sanitizeFileName(name.split(/[\\/]/).pop() ?? '', kind);
  const ext = extension(safe, bytes, kind);
  await mkdir(folder, { recursive: true });
  const base = safe.replace(/\.[^.]*$/, '').replace(/[. ]+$/, '') || kind;
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  for (let n = 1; n < 1000; n++) {
    const path = join(folder, `${stamp}-${base}${n > 1 ? `-${n}` : ''}${ext ? `.${ext}` : ''}`);
    let fh;
    try {
      fh = await open(path, 'wx');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw e;
    }
    try {
      await fh.writeFile(bytes);
    } finally {
      await fh.close();
    }
    return path;
  }
  throw new Error('Too many files of that name were saved in that second');
}
