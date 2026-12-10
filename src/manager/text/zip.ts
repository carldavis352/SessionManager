// Reading a zip the owner imports (a skill folder): its files' names and contents, nothing more.
// Only what a zip made by any common tool has: entries stored or deflated, not encrypted, not
// zip64, names as UTF-8 (or plain ASCII). Every limit is checked before anything is unpacked, and
// again while it is: sizes as the zip claims them, then as inflating really gives, so a small zip
// cannot unpack to gigabytes. Links and anything else that is not a plain file are refused. Names
// are returned as the zip has them (with \ between folders made /); the caller checks each
// (skillFileProblem) before using it.
import { promisify } from 'node:util';
import { crc32, inflateRaw } from 'node:zlib';

/** Inflating off the event loop (zlib's thread pool): an import never holds up the terminals. */
const inflate = promisify(inflateRaw) as (data: Buffer, options: { maxOutputLength: number }) => Promise<Buffer>;

export interface ZipLimits {
  /** Files (not counting folders). */
  files: number;
  /** All the files' bytes, unpacked. */
  bytes: number;
}

export interface ZipEntry {
  name: string;
  data: Buffer;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
/** A file's kind in the Unix mode a zip may keep (high 16 bits of its external attributes). */
const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;

export class ZipError extends Error {}

/** The end-of-central-directory record: within the last 64 KB (its comment) and 22 bytes. */
function findEnd(zip: Buffer): number {
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at--) {
    if (zip.readUInt32LE(at) === EOCD) return at;
  }
  throw new ZipError('That is not a zip file');
}

/** Every file in the zip (folders left out), checked against the limits. */
export async function readZip(zip: Buffer, limits: ZipLimits): Promise<ZipEntry[]> {
  if (zip.length < 22) throw new ZipError('That is not a zip file');
  const end = findEnd(zip);
  if (zip.readUInt16LE(end + 4) !== 0 || zip.readUInt16LE(end + 6) !== 0) throw new ZipError('A zip split over several files cannot be read');
  const count = zip.readUInt16LE(end + 10);
  const size = zip.readUInt32LE(end + 12);
  const start = zip.readUInt32LE(end + 16);
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) throw new ZipError('That zip is too large (zip64) to read here');
  if (start + size > end) throw new ZipError('That zip is damaged');
  if (count > limits.files * 2 + 50) throw new ZipError(`That zip has too many files (at most ${limits.files})`);

  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let claimed = 0;
  let at = start;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || zip.readUInt32LE(at) !== CENTRAL) throw new ZipError('That zip is damaged');
    const madeBy = zip.readUInt16LE(at + 4) >> 8;
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const packed = zip.readUInt32LE(at + 20);
    const unpacked = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const external = zip.readUInt32LE(at + 38);
    const offset = zip.readUInt32LE(at + 42);
    const nameEnd = at + 46 + nameLength;
    if (nameEnd > end) throw new ZipError('That zip is damaged');
    const raw = zip.subarray(at + 46, nameEnd);
    at = nameEnd + extraLength + commentLength;

    // UTF-8 when the zip says so; else only plain ASCII is taken (old code pages would misread).
    if (!(flags & 0x800) && raw.some(b => b > 0x7e)) throw new ZipError('A file in that zip has a name that is not UTF-8; zip it again with a current tool');
    let name: string;
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      throw new ZipError('A file in that zip has a name that cannot be read');
    }
    // Windows PowerShell's Compress-Archive (and some older tools) write \ between folders.
    name = name.replaceAll('\\', '/');
    const mode = madeBy === 3 ? external >>> 16 : 0;
    const folder = name.endsWith('/') || (mode & S_IFMT) === S_IFDIR || (madeBy === 0 && (external & 0x10) !== 0);
    if (folder) {
      if (unpacked) throw new ZipError('That zip is damaged');
      continue;
    }
    if (mode && (mode & S_IFMT) !== S_IFREG) throw new ZipError(`${name.slice(0, 120)} in that zip is a link or another special file; only plain files can be imported`);
    if (flags & 0x1) throw new ZipError('That zip is encrypted');
    if (method !== 0 && method !== 8) throw new ZipError(`${name.slice(0, 120)} in that zip is packed in a way that cannot be read here; zip it again with a current tool`);
    if (packed === 0xffffffff || unpacked === 0xffffffff || offset === 0xffffffff) throw new ZipError('That zip is too large (zip64) to read here');
    if (seen.has(name)) throw new ZipError(`${name.slice(0, 120)} is in that zip twice`);
    seen.add(name);
    if (seen.size > limits.files) throw new ZipError(`That zip has too many files (at most ${limits.files})`);
    claimed += unpacked;
    if (claimed > limits.bytes) throw new ZipError(`That zip unpacks to more than ${limits.bytes / 1024 / 1024} MB`);

    if (offset + 30 > start || zip.readUInt32LE(offset) !== LOCAL) throw new ZipError('That zip is damaged');
    const dataStart = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    if (dataStart + packed > start) throw new ZipError('That zip is damaged');
    const body = zip.subarray(dataStart, dataStart + packed);
    let data: Buffer;
    if (method === 0) {
      if (packed !== unpacked) throw new ZipError('That zip is damaged');
      data = Buffer.from(body);
    } else {
      try {
        // Never more than it claims (and no more than all may hold): a lie is caught here.
        data = await inflate(body, { maxOutputLength: Math.max(1, unpacked) });
      } catch {
        throw new ZipError(`${name.slice(0, 120)} in that zip is damaged`);
      }
    }
    if (data.length !== unpacked || crc32(data) !== crc) throw new ZipError(`${name.slice(0, 120)} in that zip is damaged`);
    entries.push({ name, data });
  }
  return entries;
}
