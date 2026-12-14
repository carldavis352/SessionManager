// Documents a session writes for the owner: files in a folder of its own, shown on its page (the
// Docs tab) to read, copy and download, instead of somewhere in a project to go and find. The
// folder is the session's only (removed with it), and nothing outside it is listed or read. Its name
// is the session's ID, which must be one this app gives (a UUID), so no ID can name a folder elsewhere.
import { mkdir, opendir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { CarriedDoc, DocFile, DocInfo } from '../../shared/protocol/index.ts';
import { MAX_CARRIED_BYTES, MAX_CARRIED_DOCS, isAppSessionId } from '../../shared/protocol/index.ts';
import { insideOrEqual } from '../../shared/transcripts/index.ts';

/** The most documents listed for one session, and how deep in its folder. */
export const MAX_DOCS = 200;
const MAX_DEPTH = 3;
/** The largest document read for the page. */
export const MAX_DOC_BYTES = 10 * 1024 * 1024;

/**
 * What a session is told about its folder. Plain words, with nothing cmd.exe would take apart, as it
 * can be an argument; the folder's path is the only thing in it that varies.
 */
export function docsNote(folder: string): string {
  return `Documents for the owner: whenever you produce something for them to read, keep or copy that is more than a few lines ` +
    `and is not a change to the project, such as a report, findings, notes, a plan, a draft, a checklist or a list, ` +
    `write it as a file in ${folder}, as Markdown for text, and name the file in your reply. ` +
    `Files there show on their page for this session with Copy and Download, so they do not have to look for them. ` +
    `This folder, not a scratchpad or temporary folder, is where such documents go: a scratchpad is only for your own working files ` +
    `that the owner will not read, and they cannot see it. ` +
    `Keep such documents out of the project and other folders, unless they ask for that.`;
}

/** The session's folder for documents (not made): only for an ID this app gives, directly inside `root`. */
export function docsPath(root: string, sessionId: string): string {
  const folder = resolve(root, String(sessionId));
  if (!isAppSessionId(sessionId) || dirname(folder) !== resolve(root)) throw new Error('That is not a session with documents');
  return folder;
}

/** The real path of a session's folder, checked again on disk to be directly inside the real root. */
async function realDocsFolder(root: string, sessionId: string): Promise<string> {
  const folder = docsPath(root, sessionId);
  const [own, top] = await Promise.all([realpath(folder), realpath(root)]);
  if (dirname(own) !== top) throw new Error('That is not a session with documents');
  return own;
}

/** The session's folder for documents, made when it is not there yet. */
export async function docsFolder(root: string, sessionId: string): Promise<string> {
  const folder = docsPath(root, sessionId);
  await mkdir(folder, { recursive: true });
  return folder;
}

/** A session's documents (and those in folders in its folder, a few deep), newest first; none of what is hidden. */
export async function listDocs(root: string, sessionId: string): Promise<DocInfo[]> {
  let folder: string;
  try { folder = await realDocsFolder(root, sessionId); } catch { return []; }
  const docs: DocInfo[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries;
    try { entries = await opendir(dir); } catch { return; }
    try {
      for await (const entry of entries) {
        if (entry.name.startsWith('.') || docs.length >= MAX_DOCS * 2) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < MAX_DEPTH) await walk(path, depth + 1);
        } else if (entry.isFile()) {
          try {
            const s = await stat(path);
            docs.push({ path: relative(folder, path).replaceAll('\\', '/'), size: s.size, at: s.mtime.toISOString() });
          } catch { /* gone meanwhile */ }
        }
      }
    } catch { /* the folder went away while it was read */ }
  };
  await walk(folder, 1);
  return docs.sort((a, b) => b.at.localeCompare(a.at) || a.path.localeCompare(b.path)).slice(0, MAX_DOCS);
}

/** A byte-order mark at the start of a text file. */
const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`);

/** Text when the bytes are UTF-8 without NULs near the start; undefined for anything else. */
function asText(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8000).includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(BOM, '');
  } catch {
    return undefined;
  }
}

/** One of a session's documents: its text, or its bytes (base64) when it is not text; only from inside its folder. */
export async function readDoc(root: string, sessionId: string, path: unknown): Promise<DocFile> {
  if (typeof path !== 'string' || !path.trim() || isAbsolute(path) || /^[\\/]/.test(path) || path.includes('\0') || path.split(/[\\/]/).some(part => part === '..')) {
    throw new Error('Which document?');
  }
  const own = await realDocsFolder(root, sessionId).catch(() => undefined);
  if (!own) return { path, size: 0, missing: true };
  let real: string;
  try { real = await realpath(resolve(own, path)); } catch { return { path, size: 0, missing: true }; }
  if (!insideOrEqual(own, real) || real === own) throw new Error('Which document?');
  const s = await stat(real);
  if (!s.isFile()) throw new Error('That is not a document');
  if (s.size > MAX_DOC_BYTES) return { path, size: s.size, tooBig: true };
  const bytes = await readFile(real);
  const text = asText(bytes);
  return text !== undefined ? { path, size: s.size, text } : { path, size: s.size, data: bytes.toString('base64') };
}

/**
 * Writes the documents a moved session wrote into the new session's folder, as they were named
 * there: only plain names inside it (no "..", no hidden ones, at most a few folders deep), never over
 * a file already there, and no more than MAX_CARRIED_* in all. Returns the paths written.
 */
export async function carryDocs(folder: string, docs: readonly CarriedDoc[]): Promise<string[]> {
  const written: string[] = [];
  let bytes = 0;
  for (const doc of docs.slice(0, MAX_CARRIED_DOCS)) {
    const parts = typeof doc.path === 'string' ? doc.path.split(/[\\/]/) : [];
    if (!parts.length || parts.length > MAX_DEPTH || parts.some(p => !p || p === '..' || p === '.' || p.startsWith('.') || p.includes('\0') || /^[a-z]:/i.test(p))) continue;
    const body = doc.text !== undefined ? Buffer.from(doc.text, 'utf8') : doc.data !== undefined ? Buffer.from(doc.data, 'base64') : undefined;
    if (!body || (bytes += body.length) > MAX_CARRIED_BYTES) continue;
    const target = resolve(folder, ...parts);
    if (dirname(target) !== resolve(folder, ...parts.slice(0, -1)) || !insideOrEqual(folder, target) || target === resolve(folder)) continue;
    try {
      await mkdir(dirname(target), { recursive: true });
      // wx: never over a file (or a link) already there.
      await writeFile(target, body, { flag: 'wx' });
      written.push(parts.join('/'));
    } catch { /* one that cannot be written is left out */ }
  }
  return written;
}

/** Removes a session's folder, with what is in it; only ever one inside the documents root. */
export async function removeDocs(root: string, sessionId: string): Promise<void> {
  let folder: string;
  try { folder = docsPath(root, sessionId); } catch { return; }
  await rm(folder, { recursive: true, force: true });
}
