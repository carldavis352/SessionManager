// A session's conversation as one Markdown file, for the owner to copy out or keep: each prompt
// and reply with its time, and under a reply the steps its CLI took (as Chat lists them, one line
// each, without what they were given or what came back).
import type { ChatMessage, ToolStep } from '../../shared/protocol/index.ts';

export interface ChatExport {
  title: string;
  /** The CLI's name as the page shows it (Claude, Codex…). */
  cli: string;
  device: string;
  cwd: string;
  sessionId: string;
  providerSessionId?: string;
  messages: ChatMessage[];
  /** All of it, read again on its device; otherwise what the manager keeps, for the reason in `why`. */
  whole: boolean;
  why?: string;
  /** The summary of what came before the kept messages, where the manager let those go. */
  earlier?: string;
  at: Date;
  /** The reader's time zone (IANA), for the times; UTC when it is not one. */
  timeZone?: string;
}

/** A time zone that can be used, or UTC. */
export function zoneOf(timeZone: string | undefined): string {
  if (!timeZone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

/** "2026-11-12 14:03" in that zone ('' for no time). */
function stamp(iso: string | Date | undefined, timeZone: string): string {
  const date = iso instanceof Date ? iso : iso ? new Date(iso) : undefined;
  if (!date || Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}

/** Text as inline code, whatever backticks it holds. */
function code(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length));
  const fence = '`'.repeat(longest + 1);
  return longest ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

const oneLine = (text: string, max = 300) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

/** A step's line, as Chat words it. */
function stepText(s: ToolStep): string {
  const title = oneLine(s.title || s.tool || 'a tool');
  const counts = [s.added ? `+${s.added}` : '', s.removed ? `−${s.removed}` : ''].filter(Boolean).join(' ');
  const said = s.kind === 'command' ? `Ran ${code(title)}`
    : s.kind === 'read' ? `Read ${title}`
    : s.kind === 'edit' ? `Edited ${title}${counts ? ` (${counts})` : ''}`
    : s.kind === 'search' ? `Searched for ${title}`
    : s.kind === 'web' ? `Looked up ${title}`
    : s.kind === 'agent' ? `Ran an agent: ${title}`
    : `Used ${title}`;
  return s.failed ? `${said} (failed)` : said;
}

/** A call and its result come as two steps with the same ID: one line for both, in the order the calls came. */
function merged(steps: ToolStep[]): ToolStep[] {
  const byId = new Map<string, ToolStep>();
  for (const s of steps) byId.set(s.id, { ...byId.get(s.id), ...s });
  return [...byId.values()];
}

/** What comes before the messages: whose conversation it is, whether it is all of it, and the summary of any left out. */
function chatHead(x: ChatExport, zone: string): string {
  const out: string[] = [`# ${oneLine(x.title, 200)}`, ''];
  out.push(`${x.cli} on ${x.device}, in ${code(x.cwd)}  `);
  out.push(`Session ${x.sessionId}${x.providerSessionId ? ` · ${x.cli}'s own ID ${x.providerSessionId}` : ''}  `);
  const count = `${x.messages.length} message${x.messages.length === 1 ? '' : 's'}`;
  out.push(x.whole
    ? `The whole conversation (${count}), as ${x.cli} keeps it on ${x.device}. Copied ${stamp(x.at, zone)} (${zone}).`
    : `Not the whole conversation: the ${count} the manager keeps${x.why ? `, as ${x.why}` : ''}. Copied ${stamp(x.at, zone)} (${zone}).`);
  if (x.earlier?.trim()) out.push('', '## Earlier, in short', '', 'The manager kept a summary of what came before these messages instead of the messages themselves.', '', x.earlier.trim());
  out.push('', '---');
  return out.join('\n');
}

/** One message: who and when, what was said, and under it the steps taken. */
function messageText(m: ChatMessage, cli: string, zone: string): string {
  const when = stamp(m.timestamp, zone);
  const out = [`## ${m.role === 'user' ? 'User' : cli}${when ? ` · ${when}` : ''}`, '', m.text.trim() || '(nothing)'];
  const steps = merged(m.steps ?? []);
  if (steps.length) out.push('', ...steps.map(s => `> - ${stepText(s)}`));
  return out.join('\n');
}

const NOTHING_YET = 'No conversation yet.';

export function chatMarkdown(x: ChatExport): string {
  const zone = zoneOf(x.timeZone);
  const body = x.messages.length ? x.messages.map(m => messageText(m, x.cli, zone)) : [NOTHING_YET];
  return `${[chatHead(x, zone), ...body].join('\n\n')}\n`;
}

/** A part of a conversation too long to read in one go. */
export interface ChatPart {
  text: string;
  /** The first and last message in it, counted from 1 (the same one when it is a piece of one long message). */
  from: number;
  to: number;
}

/** About 10,000 tokens: what an AI CLI takes from a tool in one answer with room to spare. */
export const CHAT_PART_CHARS = 40_000;

/** Text cut at line ends into pieces of at most `size` characters (a longer line is cut where it must be). */
function pieces(text: string, size: number): string[] {
  const out: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    for (let rest = line; ;) {
      const room = size - (current ? current.length + 1 : 0);
      if (rest.length <= room) { current = current ? `${current}\n${rest}` : rest; break; }
      if (current) { out.push(current); current = ''; continue; }
      out.push(rest.slice(0, size));
      rest = rest.slice(size);
    }
  }
  if (current || !out.length) out.push(current);
  return out;
}

/**
 * The same conversation in parts of the messages, at most about `size` characters each, oldest
 * first, each ending between messages unless one message alone is longer (then it is cut at line
 * ends). The head comes before the first part's messages, on top of them. Which messages a part
 * holds depends on them alone, so as the conversation grows only its last part changes.
 */
export function chatParts(x: ChatExport, size = CHAT_PART_CHARS): ChatPart[] {
  const zone = zoneOf(x.timeZone);
  const head = chatHead(x, zone);
  if (!x.messages.length) return [{ text: `${head}\n\n${NOTHING_YET}`, from: 0, to: 0 }];
  const parts: ChatPart[] = [];
  let current: ChatPart = { text: '', from: 0, to: 0 };
  x.messages.forEach((m, i) => {
    for (const piece of pieces(messageText(m, x.cli, zone), size)) {
      if (current.text && current.text.length + 2 + piece.length > size) {
        parts.push(current);
        current = { text: '', from: 0, to: 0 };
      }
      current.text = current.text ? `${current.text}\n\n${piece}` : piece;
      current.from ||= i + 1;
      current.to = i + 1;
    }
  });
  parts.push(current);
  parts[0]!.text = `${head}\n\n${parts[0]!.text}`;
  return parts;
}

/** A file name for it: its title in plain letters, and the day. */
export function chatFileName(title: string, at: Date, timeZone?: string): string {
  const slug = title.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/[\s_-]+/g, '-').slice(0, 60).replace(/-+$/, '');
  return `${slug || 'chat'}-${stamp(at, zoneOf(timeZone)).slice(0, 10)}.md`;
}
