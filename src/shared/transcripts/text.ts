// Text helpers for what is read from CLIs' conversations: secret redaction, text parts, display titles.

// Every pattern below runs in time linear in the text it is given: quantifiers that could take the
// same characters are kept apart or bounded, so no input makes one backtrack across the text. And
// long text is cut before it is redacted (redactShort), with room either side of the cut.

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
// A private key block. One whose end is missing (cut off, or far too long to be a key) is redacted
// to the end of the text; an end whose start was cut off, from the start of the text.
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----(?:[\s\S]{0,20000}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|[\s\S]*)/g;
const KEY_END = /^[\s\S]{0,20000}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/;
// "https://user:secret@host", "postgres://u:p@h": the password; a user name as long as a token, whole.
const URL_USERINFO = /\b([a-z][a-z0-9+.-]{0,30}:\/\/)([^\s/?#@:]{1,256})(?::([^\s/?#@]{0,1024}))?@/gi;
// "Authorization: Bearer x", "authorization=Basic x": the scheme is kept, the credentials are not.
const AUTH_HEADER = /(?<![\w-])((?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?)(?:(bearer|basic|token|digest|negotiate|bot)[ \t]+)?[^\s"',;]+/gi;
const COOKIE = /(?<![\w-])((?:set-)?cookie["']?[ \t]*[:=][ \t]*["']?)[^\r\n"'`]{1,8192}/gi;
// "Bearer x" on its own: x when it looks like a credential (it has a digit or a symbol, or is long),
// so "Basic setup" is left alone.
const SCHEME = /\b((?:[Bb]earer|BEARER|Basic|BASIC|Token|TOKEN)[ \t]+)(?=[A-Za-z]{0,19}[0-9._~+/=-]|[A-Za-z]{20})[A-Za-z0-9._~+/=-]{8,}/g;
// A setting whose name says it is secret ("SM_TOKEN", "workerToken", "AWS_SECRET_ACCESS_KEY",
// "private_key", "--password"; not "max_tokens"), in env, JSON, YAML or flag form.
const NAME = String.raw`(?<![\w-])([\w-]{0,64}?(?:token(?!s\b)|secret|passw(?:or)?d|passphrase|api[_-]?key|private[_-]?key|access[_-]?key|credentials?)[\w-]{0,64})`;
const QUOTED = String.raw`"(?:[^"\\\r\n]|\\.){0,4096}"|'[^'\r\n]{0,4096}'`;
const WORD = String.raw`[^\s,;"'\x60{}[\]<>]`;
// With =, the value is one word (and stops at & as in a URL's query).
const ASSIGNED_EQ = new RegExp(String.raw`${NAME}(["']?[ \t]*=[ \t]*)(${QUOTED}|["']?[^\s,;"'\x60{}[\]<>&]+)`, 'gi');
// With :, it runs to the end of the line ("password: my pass phrase").
const ASSIGNED_COLON = new RegExp(String.raw`${NAME}(["']?[ \t]*:[ \t]*)(${QUOTED}|["']?${WORD}+(?:[ \t]+${WORD}+)*)`, 'gi');
// "password hunter2", "the api key is abc": said in words.
const SPOKEN = /\b((?:password|passwd|passphrase|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret)[ \t]+(?:(?:is|was)[ \t]+)?)[^\s,;"'`[][^\s,;"'`]*/gi;
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;
const NOT_SECRET = /^(?:null|true|false|undefined|none)$/i;

/** A value replaced by [REDACTED], keeping the quotes around it. */
function masked(value: string): string {
  const q = value[0];
  if (q !== '"' && q !== "'") return NOT_SECRET.test(value) ? value : '[REDACTED]';
  return value.length > 1 && value.endsWith(q) ? `${q}[REDACTED]${q}` : `${q}[REDACTED]`;
}

/** Text with secrets replaced by [REDACTED] and control characters (other than tab and newline) removed. */
export function redact(text: string): string {
  return text
    .replace(PRIVATE_KEY, '[REDACTED]')
    .replace(KEY_END, '[REDACTED]')
    .replace(URL_USERINFO, (m, scheme: string, user: string, password: string | undefined) =>
      password !== undefined ? `${scheme}${user}:[REDACTED]@` : user.length >= 16 ? `${scheme}[REDACTED]@` : m)
    .replace(TOKENS, '[REDACTED]')
    .replace(AUTH_HEADER, (_m, head: string, scheme: string | undefined) => `${head}${scheme ? `${scheme} ` : ''}[REDACTED]`)
    .replace(COOKIE, '$1[REDACTED]')
    .replace(SCHEME, '$1[REDACTED]')
    .replace(ASSIGNED_EQ, (_m, name: string, sep: string, value: string) => name + sep + masked(value))
    .replace(ASSIGNED_COLON, (_m, name: string, sep: string, value: string) => name + sep + masked(value))
    .replace(SPOKEN, '$1[REDACTED]')
    .replace(CONTROL, '');
}

/** The most of one message's text that is kept (its start and its end); a paste longer than this is cut. */
export const MAX_MESSAGE_TEXT = 256 * 1024;
/** Room either side of a cut, so that a secret the cut falls in is redacted whole before the cut. */
const CUT_MARGIN = 1024;

/** Drops a partial line (or word) at the end of a piece cut from longer text. */
function dropPartialEnd(piece: string): string {
  const from = piece.length - CUT_MARGIN;
  const nl = piece.lastIndexOf('\n');
  if (nl >= from) return piece.slice(0, nl);
  const space = piece.search(/\s\S*$/);
  return space >= from ? piece.slice(0, space) : piece;
}

/** Drops a partial line (or word) at the start of a piece cut from longer text. */
function dropPartialStart(piece: string): string {
  const nl = piece.indexOf('\n');
  if (nl >= 0 && nl < CUT_MARGIN) return piece.slice(nl + 1);
  const space = piece.search(/\s/);
  return space >= 0 && space < CUT_MARGIN ? piece.slice(space + 1) : piece;
}

/**
 * Text cut to about max characters, keeping its start and its end (as shorten), and redacted. The
 * cut is made first, so redaction works on at most about max + 2 KB however long the text is; the
 * partial lines at the cuts are dropped, so half a secret is never shown.
 */
export function redactShort(text: string, max: number): string {
  if (text.length <= max + 2 * CUT_MARGIN) return shorten(redact(text), max);
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  const start = redact(dropPartialEnd(text.slice(0, head + CUT_MARGIN))).slice(0, head);
  const end = redact(dropPartialStart(text.slice(text.length - tail - CUT_MARGIN))).slice(-tail);
  return `${start}\n… ${(text.length - head - tail).toLocaleString('en')} characters left out …\n${end}`;
}

/** The text of a message's content: a string, or the text parts of a list of parts. */
export function textParts(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(x => x && ['text', 'input_text', 'output_text'].includes(x.type) && typeof x.text === 'string')
    .map(x => x.text)
    .join('\n');
}

/** Text cut to about `max` characters, keeping its start and its end (where a command's errors are). */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  return `${text.slice(0, head)}\n… ${(text.length - head - tail).toLocaleString('en')} characters left out …\n${text.slice(-tail)}`;
}

/** Only the start of a prompt matters for its title; this bounds the regular expressions below. */
const TITLE_INPUT = 20_000;
const SETUP = 'environment_context|user_info|git_status|rules|user_rules|system[-_]reminder|instructions|permissions_instructions|skills_instructions';
const SETUP_BLOCK = new RegExp(`<(${SETUP})\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>`, 'gi');
const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'" };

/** Display-only title from the first readable user prompt. Never sent to a model. */
export function promptTitle(raw: string): string | undefined {
  let text = raw.slice(0, TITLE_INPUT).trim();
  if (/^#\s*AGENTS\.md\s+instructions\b/i.test(text)) return undefined;
  // Codex environment_context and Grok user_info/git_status/rules records describe the environment, not the topic.
  text = text.replace(SETUP_BLOCK, '').trim();
  const query = text.match(/<(user_query|user_request)\b[^>]*>([\s\S]*?)<\/\1\s*>/i);
  if (query) text = query[2]!.trim();
  else if (/^</.test(text)) return undefined;
  text = text
    .replace(/<\/?[a-zA-Z_][\w:-]*(?:\s[^<>]*?)?\s*\/?>/g, ' ')
    .replace(/&(?:lt|gt|amp|quot|apos);/g, s => ENTITIES[s]!);
  let title = redact(text).trim().split(/\n\s*\n/)[0]!.replace(/\s+/g, ' ').trim();
  if (/^(?:hi|hello|hey|continue|try again|yes|ok|okay|thanks)[.!?]*$/i.test(title)) return undefined;
  title = title
    .replace(/^(?:please\s+)?(?:can you|could you|would you|i want you to|i need you to|i would like you to|i want to|i need to|i would like to|help me(?: to)?)\s+/i, '')
    .replace(/^please\s+/i, '')
    .replace(/^get (?:a )?(?:(?:full|complete|better) )?understanding of\s+/i, 'Understand ')
    .replace(/\brepo\b/gi, 'repository');
  title = title.split(/[.!?](?:\s|$)/)[0]!.replace(/[.!?]+$/, '').trim();
  if (!title) return undefined;
  title = title[0]!.toUpperCase() + title.slice(1);
  if (title.length > 60) {
    const cut = title.slice(0, 57);
    const space = cut.lastIndexOf(' ');
    title = cut.slice(0, space > 30 ? space : 57) + '…';
  }
  return title;
}
