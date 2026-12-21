// Answers and request bodies: JSON out (compressed when large and the client takes it), JSON in
// (only as application/json, so no other site's form can post here, and never larger than the
// route allows), and the security headers every answer carries.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { HubError } from '../hub/errors.ts';

export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; " +
    "worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  // same-origin, not no-referrer: with no-referrer a browser sends "Origin: null" on its own form posts and
  // fetches, which the manager's same-site check then refuses. Other sites are still told nothing.
  'referrer-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  // The microphone for the dashboard's own voice (speaking a prompt); never for anything framed or elsewhere.
  'permissions-policy': 'camera=(), microphone=(self), geolocation=()',
};

/** JSON bodies are at most this large unless a route says otherwise. */
export const BODY_LIMIT = 1024 * 1024;
/** Answers smaller than this go as they are: compressing them costs more than it saves. */
const COMPRESS_FROM = 8 * 1024;

export type Encoding = 'br' | 'gzip' | undefined;

export function encodingFor(req: IncomingMessage): Encoding {
  const accepts = String(req.headers['accept-encoding'] ?? '');
  return /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : undefined;
}

export function compress(data: Buffer, encoding: 'br' | 'gzip'): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const done = (e: Error | null, out: Buffer) => (e ? reject(e) : resolve(out));
    if (encoding === 'br') brotliCompress(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } }, done);
    else gzip(data, { level: 6 }, done);
  });
}

/** Sends a body, compressed (off the main thread) when it is large and the client takes it. */
export async function send(req: IncomingMessage, res: ServerResponse, status: number, body: Buffer, headers: Record<string, string>): Promise<void> {
  const encoding = body.length >= COMPRESS_FROM ? encodingFor(req) : undefined;
  if (!encoding) {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers, 'content-length': String(body.length) });
    return void res.end(body);
  }
  const packed = await compress(body, encoding).catch(() => undefined);
  if (!packed) {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
    return void res.end(body);
  }
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers, 'content-encoding': encoding, vary: 'accept-encoding', 'content-length': String(packed.length) });
  res.end(packed);
}

export function json(req: IncomingMessage, res: ServerResponse, status: number, value: unknown): Promise<void> {
  return send(req, res, status, Buffer.from(JSON.stringify(value ?? null)), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
}

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw new HubError('Request too large', 413);
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HubError('Request too large', 413);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** A JSON body: only as application/json (a cross-site form or simple request cannot send that), an object, within the limit. */
export async function readJson(req: IncomingMessage, limit = BODY_LIMIT): Promise<Record<string, unknown>> {
  const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json') throw new HubError('Expected application/json', 415);
  const text = (await readBody(req, limit)).toString('utf8');
  if (!text.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text, (key, v) => {
      if (key === '__proto__') throw new Error('refused');
      return v;
    });
  } catch {
    throw new HubError('Invalid JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HubError('The request must be a JSON object');
  return value as Record<string, unknown>;
}
