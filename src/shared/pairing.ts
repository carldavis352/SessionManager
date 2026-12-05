// Pairing codes: how a new computer joins without anyone copying a token into a file. The owner
// makes a code (Access → Computers → Add a computer, or `session-manager manager pair`); it is 16
// characters of Crockford base32 (80 bits) in four groups, good for one use within minutes. The
// worker sends it once, in place of a token, and gets its device token back over the same socket.
// Shared by the manager, the command line and the web app (no Node-only imports here).

/** Crockford's base32: no I, L, O or U, so a code read aloud or copied by hand is not misread. */
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 16;
/** What a worker sends as its bearer token: this prefix and the code without dashes. */
export const PAIRING_PREFIX = 'smp_';
export const DEFAULT_PAIRING_MINUTES = 15;
export const MAX_PAIRING_MINUTES = 24 * 60;

/** Random bytes to a code: 5 bits a character, in groups of four (ABCD-EFGH-JKMN-PQRS). */
export function formatCode(bytes: Uint8Array): string {
  if (bytes.length * 8 < CODE_LENGTH * 5) throw new Error('not enough random bytes for a code');
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < CODE_LENGTH) {
      out += CODE_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return out.match(/.{4}/g)!.join('-');
}

/**
 * A code as typed (any case, with or without dashes or spaces, O for 0 and I or L for 1) in its
 * plain form, or undefined when it cannot be one.
 */
export function normalizeCode(text: string): string | undefined {
  const plain = text.trim().toUpperCase().replace(/^SMP_/, '').replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (plain.length !== CODE_LENGTH) return undefined;
  for (const c of plain) if (!CODE_ALPHABET.includes(c)) return undefined;
  return plain;
}

/** The plain form in groups of four, for showing. */
export const groupCode = (plain: string): string => plain.match(/.{1,4}/g)!.join('-');

/** "15m", "2h", "90" (minutes) to minutes; undefined when it is not one of those or out of range. */
export function parseMinutes(text: string): number | undefined {
  const m = /^(\d{1,5})\s*(m|min|h)?$/i.exec(text.trim());
  if (!m) return undefined;
  const minutes = Number(m[1]) * (m[2]?.toLowerCase() === 'h' ? 60 : 1);
  return minutes >= 1 && minutes <= MAX_PAIRING_MINUTES ? minutes : undefined;
}

/** A name for a computer as typed for a code: letters, digits, spaces, dots, dashes; at most 40. */
export function cleanDeviceName(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  const name = text.trim();
  if (!name) return undefined;
  return /^[\w][\w .-]{0,39}$/.test(name) ? name : undefined;
}

/** Quotes a word for a POSIX shell when it needs it. */
const sh = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);
/** Quotes a word for PowerShell when it needs it. */
const ps = (word: string) => (/^[\w@%+=:,./\\-]+$/.test(word) ? word : `'${word.replace(/'/g, "''")}'`);

export interface JoinCommands {
  windows: string;
  linux: string;
  macos: string;
}

/** Where deploy/install.sh is published; a fork sets its own. */
export const INSTALL_SCRIPT_URL = 'https://raw.githubusercontent.com/carldavis352/SessionManager/master/deploy/install.sh';

/**
 * The exact commands that join a computer with this code: on Windows with the CLI the installer
 * puts on PATH, on Linux and macOS through the install script (downloaded, then run: never piped
 * into a shell unseen).
 */
export function joinCommands(managerUrl: string, code: string, name?: string): JoinCommands {
  const extra = name ? [' --name ', name] as const : undefined;
  const tail = (quote: (w: string) => string) => `${quote(managerUrl)} ${quote(code)}${extra ? `${extra[0]}${quote(extra[1])}` : ''}`;
  const script = `curl -fsSLo install-session-manager.sh ${INSTALL_SCRIPT_URL}\nless install-session-manager.sh   # read it first\nbash install-session-manager.sh worker ${tail(sh)}`;
  return {
    windows: `session-manager worker join ${tail(ps)}`,
    linux: script,
    macos: script,
  };
}
