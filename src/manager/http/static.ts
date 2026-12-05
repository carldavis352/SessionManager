// The web app's files, as built: kept in memory with their gzip and brotli forms (made once per
// version of a file, off the main thread), an ETag, and caching that suits each: files whose
// name carries a build hash are kept by browsers for a year; the rest are checked each time. The
// build lists its hashed files in assets.json; without one, a hashed name in assets/ counts.
import { readFile, realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, sep } from 'node:path';
import { SECURITY_HEADERS, compress, encodingFor } from './respond.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};
/** Files larger than this are sent from disk each time rather than kept. */
const KEEP_MAX = 8 * 1024 * 1024;
/** A name with a build hash in it ("assets/app-3f9a1c2b.js") never changes. */
const HASHED = /[\\/]assets[\\/][^\\/]*[.-][0-9a-zA-Z_-]{8,}\.(?:js|mjs|css|woff2|png|svg)$/;

interface Kept {
  mtime: number;
  size: number;
  etag: string;
  raw: Buffer;
  gzip?: Promise<Buffer>;
  br?: Promise<Buffer>;
}

export class StaticFiles {
  private root: string;
  private realRoot?: Promise<string>;
  private kept = new Map<string, Kept>();
  /** The build's list of hashed files (assets.json), as last read. */
  private listed?: { mtime: number; files: Set<string> | undefined };

  constructor(root: string) {
    this.root = root;
  }

  /** The file for a URL path inside the web folder, or undefined (never above it, never a dotfile). */
  private async resolve(urlPath: string): Promise<string | undefined> {
    let path: string;
    try { path = decodeURIComponent(urlPath); } catch { return undefined; }
    const parts = path.split('/').filter(Boolean);
    if (!parts.length || parts.some(p => p.startsWith('.') || p.includes('\\') || p.includes('\0'))) return undefined;
    this.realRoot ??= realpath(this.root).catch(() => this.root);
    const root = await this.realRoot;
    const file = await realpath(join(root, ...parts)).catch(() => undefined);
    return file && file.startsWith(root + sep) ? file : undefined;
  }

  /** Whether a file never changes: listed as hashed by the build, or (no list) named so in assets/. */
  private async hashed(file: string): Promise<boolean> {
    const list = join(this.root, 'assets.json');
    const info = await stat(list).catch(() => undefined);
    if (!info) return HASHED.test(file);
    if (this.listed?.mtime !== info.mtimeMs) {
      let files: Set<string> | undefined;
      try {
        const parsed = JSON.parse(await readFile(list, 'utf8')) as { hashed?: unknown };
        if (Array.isArray(parsed.hashed)) files = new Set(parsed.hashed.filter((f): f is string => typeof f === 'string'));
      } catch { /* not a list: nothing counts as hashed */ }
      this.listed = { mtime: info.mtimeMs, files };
    }
    const root = await (this.realRoot ??= realpath(this.root).catch(() => this.root));
    return !!this.listed.files?.has(file.slice(root.length + 1).split(sep).join('/'));
  }

  /** Whether the built app is there at all. */
  async has(urlPath: string): Promise<boolean> {
    return !!(await this.resolve(urlPath));
  }

  /** Sends a file; false when there is none at that path. */
  async serve(req: IncomingMessage, res: ServerResponse, urlPath: string, cacheControl?: string): Promise<boolean> {
    const file = await this.resolve(urlPath);
    if (!file) return false;
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) return false;
    const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
    const cache = cacheControl ?? ((await this.hashed(file)) ? 'public, max-age=31536000, immutable' : 'no-cache');
    const etag = `"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
    const headers = { ...SECURITY_HEADERS, 'content-type': type, 'cache-control': cache, etag, vary: 'accept-encoding' };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }
    if (info.size > KEEP_MAX) {
      res.writeHead(200, { ...headers, 'content-length': String(info.size) });
      res.end(await readFile(file));
      return true;
    }
    let kept = this.kept.get(file);
    if (!kept || kept.mtime !== info.mtimeMs || kept.size !== info.size) {
      kept = { mtime: info.mtimeMs, size: info.size, etag, raw: await readFile(file) };
      this.kept.set(file, kept);
    }
    const textual = /^(text\/|application\/(json|manifest|javascript)|image\/svg)/.test(type);
    const encoding = textual && kept.raw.length > 1024 ? encodingFor(req) : undefined;
    let body = kept.raw;
    if (encoding) {
      const packed = encoding === 'br' ? (kept.br ??= compress(kept.raw, 'br')) : (kept.gzip ??= compress(kept.raw, 'gzip'));
      body = await packed;
    }
    res.writeHead(200, { ...headers, ...(encoding ? { 'content-encoding': encoding } : {}), 'content-length': String(body.length) });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  }
}
