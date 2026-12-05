// Text helpers for what is read from CLIs' conversations: secret redaction, text parts, display titles.

// Tokens recognisable by their shape alone.
const TOKENS = new RegExp([
  'sk-[A-Za-z0-9_-]+', // OpenAI, Anthropic
  'AIza[A-Za-z0-9_-]+', // Google
  'gh[pousr]_[A-Za-z0-9_]+', // GitHub
  'github_pat_[A-Za-z0-9_]+',
  'glpat-[A-Za-z0-9_-]+', // GitLab
  'xox[abprs]-[A-Za-z0-9-]+', // Slack
  'AKIA[0-9A-Z]{16}', // AWS access key id
  'eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+', // JWT
].map(p => `\\b${p}\\b`).join('|'), 'g');
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
// "password: hunter2", "Authorization: Bearer x", "cookie x"
const NAMED = /((?:authorization|bearer|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|cookie|password)\s*[:=]?\s+)[^\s,;]+/gi;
// "password=hunter2", "\"api_key\": \"x\"": with = or :, with or without spaces and quotes.
const ASSIGNED = /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret)["']?\s*[:=]\s*["']?)[^\s,;"']+/gi;
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;

/** Text with secrets replaced by [REDACTED] and control characters (other than tab and newline) removed. */
export function redact(text: string): string {
  return text
    .replace(PRIVATE_KEY, '[REDACTED]')
    .replace(TOKENS, '[REDACTED]')
    .replace(NAMED, '$1[REDACTED]')
    .replace(ASSIGNED, '$1[REDACTED]')
    .replace(CONTROL, '');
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
