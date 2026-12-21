// Voice, the parts that are only words: the settings this browser keeps, what was said (the send
// phrase at the end, a spoken command), a reply made fit to be read aloud, and a spoken answer to a
// question on a session's screen. Pure: the page's voice (ui/voice.ts) does the listening and speaking.
import type { ScreenChoice } from '../../../src/shared/screen.ts';

/** When what was said is sent: on the send phrase, after a pause, or whichever comes first. */
export type SendOn = 'phrase' | 'pause' | 'both';

export interface VoiceSettings {
  sendOn: SendOn;
  /** Said at the end of a prompt, it sends it (and is not sent). */
  phrase: string;
  /** Seconds of quiet before what was said is sent, when sendOn is pause or both. */
  pauseSeconds: number;
  /** Talk mode: each reply is read aloud when the session's turn ends, and then it listens again. */
  readReplies: boolean;
  /** The browser voice to read with (its voiceURI); the browser's default when empty. */
  voice: string;
  /** How fast it reads: 0.5 to 2. */
  rate: number;
}

export const DEFAULT_VOICE: VoiceSettings = { sendOn: 'phrase', phrase: 'send it', pauseSeconds: 3, readReplies: true, voice: '', rate: 1 };

export const PAUSE_RANGE = { min: 1, max: 10 } as const;
export const RATE_RANGE = { min: 0.5, max: 2 } as const;

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** Settings as stored (anything, from an older page or by hand), made whole and in range. */
export function voiceSettings(stored: unknown): VoiceSettings {
  const o = stored && typeof stored === 'object' ? stored as Record<string, unknown> : {};
  const sendOn = o.sendOn === 'pause' || o.sendOn === 'both' || o.sendOn === 'phrase' ? o.sendOn : DEFAULT_VOICE.sendOn;
  const phrase = typeof o.phrase === 'string' && words(o.phrase).length ? o.phrase.trim().slice(0, 40) : DEFAULT_VOICE.phrase;
  const pause = typeof o.pauseSeconds === 'number' && Number.isFinite(o.pauseSeconds) ? clamp(o.pauseSeconds, PAUSE_RANGE.min, PAUSE_RANGE.max) : DEFAULT_VOICE.pauseSeconds;
  const rate = typeof o.rate === 'number' && Number.isFinite(o.rate) ? clamp(o.rate, RATE_RANGE.min, RATE_RANGE.max) : DEFAULT_VOICE.rate;
  return {
    sendOn, phrase, pauseSeconds: pause, rate,
    readReplies: typeof o.readReplies === 'boolean' ? o.readReplies : DEFAULT_VOICE.readReplies,
    voice: typeof o.voice === 'string' ? o.voice.slice(0, 200) : '',
  };
}

/** Words as compared: lower case, no punctuation ("Send it." is "send it"). */
export const words = (text: string): string[] => text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').split(/\s+/).filter(Boolean);

/** What was said ends with the send phrase: the text before it (as said), else undefined. */
export function endsWithPhrase(text: string, phrase: string): string | undefined {
  const said = words(text);
  const want = words(phrase);
  if (!want.length || said.length < want.length) return undefined;
  if (want.some((w, i) => said[said.length - want.length + i] !== w)) return undefined;
  // Cut the original text just before the phrase's first word, so its own punctuation and case stay.
  let cut = text.length;
  for (let i = 0; i < want.length; i++) {
    const at = text.toLowerCase().lastIndexOf(want[want.length - 1 - i]!, cut - 1);
    if (at < 0) return undefined;
    cut = at;
  }
  return text.slice(0, cut).replace(/[\s,;:.!?-]+$/u, '');
}

export type Command = 'clear' | 'stop' | 'repeat';

const COMMANDS: [string, Command][] = [
  ['scratch that', 'clear'], ['clear that', 'clear'], ['start over', 'clear'],
  ['stop listening', 'stop'], ['stop voice', 'stop'],
  ['read that again', 'repeat'], ['repeat that', 'repeat'],
];

/** A spoken command, when what was said ends with one ("…no wait, scratch that"). */
export function commandIn(text: string): Command | undefined {
  const said = words(text).join(' ');
  return COMMANDS.find(([c]) => said === c || said.endsWith(` ${c}`))?.[1];
}

/** The most of a reply read aloud; the rest is said to be in Chat. */
export const SPOKEN_MAX = 1_500;

/**
 * A reply (Markdown, as the AI wrote it) as it should sound: code blocks, tables and addresses
 * named rather than read out, Markdown's marks gone, and a long one cut at a sentence.
 */
export function speakable(markdown: string, max = SPOKEN_MAX): string {
  const text = markdown
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, '\nA code block.\n')
    .replace(/^\s*\|.*\|\s*$/gm, line => (/^\s*\|[\s:|-]+\|\s*$/.test(line) ? '' : '\u0000'))
    .replace(/(\u0000\s*)+/g, 'A table.\n')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt: string) => (alt ? `picture: ${alt}` : 'a picture'))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, address => `a link${/[.,;:!?)]+$/.exec(address)?.[0] ?? ''}`)
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*([-*_])(\s*\1){2,}\s*$/gm, '')
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('.\n'), head.lastIndexOf('? '), head.lastIndexOf('! '));
  return `${end > max / 2 ? head.slice(0, end + 1) : head.trimEnd()} The rest is in Chat.`;
}

const NUMBERS: Record<string, number> = {
  one: 1, first: 1, two: 2, to: 2, too: 2, second: 2, three: 3, third: 3, four: 4, for: 4, fourth: 4,
  five: 5, fifth: 5, six: 6, sixth: 6, seven: 7, seventh: 7, eight: 8, eighth: 8, nine: 9, ninth: 9,
};

/** A spoken answer to a yes or no question: true, false, or undefined when it is neither. */
export function yesOrNo(text: string): boolean | undefined {
  const said = words(text);
  if (said.some(w => ['yes', 'yeah', 'yep', 'sure', 'okay', 'ok', 'approve', 'allow'].includes(w))) return true;
  if (said.some(w => ['no', 'nope', 'deny', "don't", 'cancel'].includes(w))) return false;
  return undefined;
}

/**
 * Which of a question's choices was said: by its number ("two", "option 2", "the second"), or by
 * its words ("yes, and don't ask again"). Undefined when it is not clear which.
 */
export function choiceSaid(text: string, options: readonly ScreenChoice[]): ScreenChoice | undefined {
  const said = words(text);
  if (!said.length) return undefined;
  const numbers = said.map(w => (/^\d+$/.test(w) ? Number(w) : NUMBERS[w])).filter((n): n is number => n !== undefined);
  // A number counts when it is all that was said, or follows "option"/"number"/"choice"/"the".
  const named = said.length === 1 ? numbers[0]
    : said.findIndex((w, i) => i > 0 && ['option', 'number', 'choice', 'the', 'pick', 'choose'].includes(said[i - 1]!) && (NUMBERS[w] !== undefined || /^\d+$/.test(w))) >= 0
      ? numbers[0] : undefined;
  if (named !== undefined) return options.find(o => o.n === named);
  // Its words: the option whose label and what was said share the most, against the longer of the
  // two (so "yes" alone is not the best match for "yes, and don't ask again"), if one clearly does.
  const scored = options.map(o => {
    const label = new Set(words(o.label));
    return { o, score: said.filter(w => label.has(w)).length / Math.max(label.size, said.length, 1) };
  }).sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  if (!best || best.score < 0.4 || (next && next.score === best.score)) return undefined;
  return best.o;
}

/** A question read aloud: what it waits for, and its choices by number. */
export function questionText(asking: string, options: readonly ScreenChoice[]): string {
  if (!options.length) return `It needs ${asking}. Say yes or no.`;
  return `It needs ${asking}. ${options.map(o => `${o.n}: ${o.label}.`).join(' ')} Say the number.`;
}
