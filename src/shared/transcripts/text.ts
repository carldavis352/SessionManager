// Text helpers for what is read from CLIs' conversations: text parts, display titles (and redaction, from redact.ts).

import { redact } from './redact.ts';

export { MAX_MESSAGE_TEXT, redact, redactShort, shorten } from './redact.ts';

/** The text of a message's content: a string, or the text parts of a list of parts. */
export function textParts(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(x => x && ['text', 'input_text', 'output_text'].includes(x.type) && typeof x.text === 'string')
    .map(x => x.text)
    .join('\n');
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
