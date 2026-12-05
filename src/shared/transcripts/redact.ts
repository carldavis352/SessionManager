// Secret redaction for what is read from CLIs' conversations.
//
// Conservative: it redacts what is shaped like a credential (a known token shape, a private key
// block, a password in a URL, a quoted or token-shaped value given to a setting named as secret)
// and leaves ordinary code and prose alone ("password: string", "const token = await getToken()",
// "Reset your password and try again").
//
// Every pattern runs in time linear in the text: quantifiers that could take the same characters
// are kept apart or bounded, and key blocks are found by scanning rather than by a pattern. Long
// text is cut before it is redacted (redactShort).

// Tokens recognisable by their shape alone.
const TOKENS = new RegExp([
  'sk-[A-Za-z0-9_-]+', // OpenAI, Anthropic
  'AIza[A-Za-z0-9_-]+', // Google
  'gh[pousr]_[A-Za-z0-9_]+', // GitHub
  'github_pat_[A-Za-z0-9_]+',
  'glpat-[A-Za-z0-9_-]+', // GitLab
  'xox[abprs]-[A-Za-z0-9-]+', // Slack
  'npm_[A-Za-z0-9]{20,}', // npm
  'AKIA[0-9A-Z]{16}', // AWS access key id
  'eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+', // JWT
].map(p => `\\b${p}\\b`).join('|'), 'g');

// "https://user:secret@host", "postgres://u:p@h": the password; a user name as long as a token, whole.
const URL_USERINFO = /\b([a-z][a-z0-9+.-]{0,30}:\/\/)([^\s/?#@:]{1,256})(?::([^\s/?#@]{0,1024}))?@/gi;
// "Authorization: Bearer x", "authorization=Basic x": the scheme is kept, the credentials are not.
const AUTH_HEADER = /(?<![\w-])((?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?)(?:(bearer|basic|token|digest|negotiate|bot)[ \t]+)?([^\s"',;]+)/gi;
// "Cookie: a=b; c=d": the pairs.
const COOKIE = /(?<![\w-])((?:set-)?cookie["']?[ \t]*:[ \t]*)([^\r\n"'`]{1,8192})/gi;
// "Bearer x" on its own.
const SCHEME = /\b((?:[Bb]earer|BEARER|Basic|BASIC|Token|TOKEN)[ \t]+)([A-Za-z0-9._~+/=-]{8,})/g;
// A setting whose name says it is secret ("SM_TOKEN", "workerToken", "AWS_SECRET_ACCESS_KEY",
// "private_key", "--password"; not "max_tokens"), in env, JSON, YAML, code or flag form.
const NAME = String.raw`(?<![\w-])([\w-]{0,64}?(?:token(?!s\b)|secret|passw(?:or)?d|passphrase|api[_-]?key|private[_-]?key|access[_-]?key)[\w-]{0,64})`;
const QUOTED = String.raw`"(?:[^"\\\r\n]|\\.){0,4096}"|'[^'\r\n]{0,4096}'`;
const ASSIGNED = new RegExp(String.raw`${NAME}(["']?[ \t]*[:=][ \t]*)(${QUOTED}|[^\s,;"'\x60{}()[\]<>&]{1,4096})`, 'gi');
// Names of settings about secrets that are not themselves secret: "token_count", "secret_name", "tokenizer".
const NOT_SECRET_NAME = /(?:count|size|len|length|limit|max|min|type|kind|name|names|id|ids|path|file|dir|url|uri|endpoint|field|header|prefix|suffix|expiry|expires|ttl|tokeniz\w*)$/i;
// "the password is k8Fz2q9x": said in words, when what follows is shaped like one.
const SPOKEN = /\b((?:password|passwd|passphrase|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret)[ \t]+(?:(?:is|was)[ \t]+)?)([^\s,;"'`]{1,4096})/gi;
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;
const NOT_SECRET = /^(?:null|true|false|undefined|none|nil)$/i;
/** A value that names a secret held elsewhere: $VAR, ${VAR}, %VAR%, process.env.X, os.environ[...]. */
const REFERENCE = /^(?:\$|%\w+%$|process\.env\b|os\.environ\b|env\.)/;

/** Shaped like a credential, as after "Bearer": 8+ characters of the token alphabet with a digit, inner capitals or a + / =. */
function credentialLike(v: string): boolean {
  const s = v.replace(/[.,]+$/, '');
  return s.length >= 8 && /^[A-Za-z0-9._~+/=:-]+$/.test(s) && !/^\d+$/.test(s) && (/\d/.test(s) || /[a-z][A-Z]/.test(s) || /[+/=]/.test(s));
}

/**
 * A bare value given to a setting named as secret, when it looks like one: 8+ characters, no
 * spaces, letters and digits mixed (or base64), and not an identifier, a type, a number, a call
 * or a reference ("string", "await", "process.env.SECRET", "512").
 */
function secretWord(v: string): boolean {
  if (v.length < 8 || !/^[A-Za-z0-9._~+/=:@%!#^*-]+$/.test(v) || REFERENCE.test(v) || /^\d+$/.test(v)) return false;
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(v)) return false; // config.token, process.env.X
  return (/\d/.test(v) && /[A-Za-z]/.test(v)) || /[+/]/.test(v) || v.length >= 32;
}

/** A quoted value given to a setting named as secret: anything 8+ long but an enum-like word ("same-origin") or a reference. */
function secretQuoted(inner: string): boolean {
  return inner.length >= 8 && !REFERENCE.test(inner) && !NOT_SECRET.test(inner) && !/^\d+$/.test(inner) && !/^[a-z]+(?:[-_.][a-z]+)*$/.test(inner);
}

/** The value of `name = value` or `name: value`, redacted when it looks like a secret. */
function assigned(match: string, name: string, sep: string, value: string): string {
  if (NOT_SECRET_NAME.test(name)) return match;
  const q = value[0];
  if (q === '"' || q === "'") return secretQuoted(value.slice(1, -1)) ? `${name}${sep}${q}[REDACTED]${q}` : match;
  return secretWord(value) ? `${name}${sep}[REDACTED]` : match;
}

// ---- Private key blocks ----------------------------------------------------------------------

const KEY_MARK = /-----(BEGIN|END) [A-Z0-9 ]{0,40}PRIVATE KEY-----/g;
/** The longest key body taken as one (an 8192-bit RSA key is about 6,500 characters). */
const MAX_KEY = 20_000;
const BODY_LINE = /^[A-Za-z0-9+/=]{16,}$/;

/** Whether the text between a BEGIN and an END is a key: base64 lines, and PEM headers ("Proc-Type: …"). */
function keyBody(between: string): boolean {
  const lines = between.split('\n').map(l => l.trim()).filter(Boolean);
  return lines.length > 0 && lines.every(l => /^[A-Za-z0-9+/=]+$/.test(l) || /^[A-Za-z-]{1,40}: \S/.test(l));
}

/** The base64 lines just after `pos` (the end of a BEGIN line): [start, end), or undefined. */
function bodyAfter(text: string, pos: number): [number, number] | undefined {
  let i = pos;
  if (text[i] === '\r') i++;
  if (text[i] !== '\n') return undefined;
  const start = ++i;
  let end = -1;
  while (i < text.length && i - start <= MAX_KEY) {
    let nl = text.indexOf('\n', i);
    if (nl < 0) nl = text.length;
    if (nl - i > 4096 || !BODY_LINE.test(text.slice(i, nl).trim())) break;
    end = nl;
    i = nl + 1;
  }
  return end > start ? [start, end] : undefined;
}

/** The base64 lines just before `pos` (the start of an END line): [start, end), or undefined. */
function bodyBefore(text: string, pos: number): [number, number] | undefined {
  if (pos === 0 || text[pos - 1] !== '\n') return undefined;
  const end = pos - 1;
  let start = -1;
  let j = end;
  while (j > 0 && end - j <= MAX_KEY) {
    const prev = text.lastIndexOf('\n', j - 1);
    if (j - prev > 4096 || !BODY_LINE.test(text.slice(prev + 1, j).trim())) break;
    start = prev + 1;
    j = prev;
    if (prev < 0) break;
  }
  return start >= 0 && start < end ? [start, end] : undefined;
}

/**
 * Private keys: a BEGIN and the END after it (within MAX_KEY) are redacted whole. A marker alone
 * (a key cut off, or one named in prose) is kept, and only the base64 lines beside it are redacted.
 */
function redactKeys(text: string): string {
  if (!text.includes('PRIVATE KEY-----')) return text;
  const marks: { begin: boolean; start: number; end: number }[] = [];
  KEY_MARK.lastIndex = 0;
  for (let m = KEY_MARK.exec(text); m; m = KEY_MARK.exec(text)) marks.push({ begin: m[1] === 'BEGIN', start: m.index, end: m.index + m[0].length });
  const cuts: [number, number][] = [];
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i]!;
    const next = marks[i + 1];
    if (m.begin && next && !next.begin && next.start - m.end <= MAX_KEY && keyBody(text.slice(m.end, next.start))) {
      cuts.push([m.start, next.end]);
      i++;
      continue;
    }
    const body = m.begin ? bodyAfter(text, m.end) : bodyBefore(text, m.start);
    if (body && (!cuts.length || body[0] >= cuts.at(-1)![1])) cuts.push(body);
  }
  if (!cuts.length) return text;
  let out = '';
  let from = 0;
  for (const [start, end] of cuts.sort((a, b) => a[0] - b[0])) {
    if (start < from) continue;
    out += `${text.slice(from, start)}[REDACTED]`;
    from = end;
  }
  return out + text.slice(from);
}

/** Text with secrets replaced by [REDACTED] and control characters (other than tab and newline) removed. */
export function redact(text: string): string {
  // Each pattern runs only where its words appear at all: a quick scan, saving a slower one.
  let out = redactKeys(text);
  if (out.includes('://')) {
    out = out.replace(URL_USERINFO, (m, scheme: string, user: string, password: string | undefined) =>
      password !== undefined ? `${scheme}${user}:[REDACTED]@` : user.length >= 16 ? `${scheme}[REDACTED]@` : m);
  }
  out = out.replace(TOKENS, '[REDACTED]');
  if (/authorization/i.test(out)) {
    out = out.replace(AUTH_HEADER, (m, head: string, scheme: string | undefined, value: string) =>
      credentialLike(value) ? `${head}${scheme ? `${scheme} ` : ''}[REDACTED]` : m);
  }
  if (/cookie/i.test(out)) out = out.replace(COOKIE, (m, head: string, value: string) => (value.includes('=') ? `${head}[REDACTED]` : m));
  if (/bearer|basic|token/i.test(out)) {
    out = out.replace(SCHEME, (m, head: string, value: string) => (credentialLike(value) ? `${head}[REDACTED]${/[.,]+$/.exec(value)?.[0] ?? ''}` : m));
  }
  if (/token|secret|passw|passphrase|api[_ -]?key|access[_-]?key|private[_-]?key/i.test(out)) {
    out = out.replace(ASSIGNED, assigned).replace(SPOKEN, (m, head: string, value: string) => (secretWord(value) ? `${head}[REDACTED]` : m));
  }
  return out.replace(CONTROL, '');
}

// ---- Long text ---------------------------------------------------------------------------------

/** The most of one message's text that is kept (its start and its end); a paste longer than this is cut. */
export const MAX_MESSAGE_TEXT = 256 * 1024;

/** Text cut to about `max` characters, keeping its start and its end (where a command's errors are). */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  return `${text.slice(0, head)}\n… ${(text.length - head - tail).toLocaleString('en')} characters left out …\n${text.slice(-tail)}`;
}

/** Where to cut near `at` without cutting a word: back to the whitespace before it (0 when there is none). */
function cutBack(text: string, at: number): number {
  if (at >= text.length || /\s/.test(text[at]!) || (at > 0 && /\s/.test(text[at - 1]!))) return at;
  let i = at;
  while (i > 0 && !/\s/.test(text[i - 1]!)) i--;
  return i;
}

/** Where to cut near `at` without cutting a word: on to the whitespace after it (the end when there is none). */
function cutOn(text: string, at: number): number {
  if (at <= 0 || /\s/.test(text[at - 1]!) || /\s/.test(text[at] ?? ' ')) return at;
  let i = at;
  while (i < text.length && !/\s/.test(text[i]!)) i++;
  return i;
}

/**
 * Text cut to about max characters, keeping its start and its end (as shorten), and redacted. The
 * cut is made first, so redaction works on at most max characters however long the text is. A
 * cut never falls inside a word: the word it would fall in (a secret, however long) is left out
 * whole, so no part of one is ever shown unredacted.
 */
export function redactShort(text: string, max: number): string {
  if (text.length <= max) return shorten(redact(text), max);
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  const headEnd = cutBack(text, head);
  const tailStart = cutOn(text, text.length - tail);
  const start = redact(text.slice(0, headEnd)).slice(0, head);
  const end = tailStart < text.length ? redact(text.slice(tailStart)).slice(-tail) : '';
  return `${start}\n… ${(text.length - start.length - end.length).toLocaleString('en')} characters left out …\n${end}`;
}
