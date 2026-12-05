// Copying the conversation out: the whole of it as Markdown, from the manager (read again on its
// device where the app there can, so a long one is all there, not only what Chat shows), to the
// clipboard or as a file. A sub-agent shown: what is here of it.
import { $, h } from '../lib/dom.ts';
import { copyText } from '../lib/copy.ts';
import { chatMarkdown } from '../logic/chatparts.ts';
import { current } from '../app/state.ts';
import { agents } from './agents.ts';

let noteTimer: ReturnType<typeof setTimeout> | undefined;

export function chatNote(text: string, error = false): void {
  clearTimeout(noteTimer);
  const note = $('chat-copy-note');
  note.textContent = text;
  note.classList.toggle('error', error);
  if (text) noteTimer = setTimeout(() => chatNote(''), error ? 12_000 : 6_000);
}

const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };
const chatUrl = (id: string, download: boolean) =>
  `/api/sessions/${encodeURIComponent(id)}/chat.md?tz=${encodeURIComponent(zone())}${download ? '&download=1' : ''}`;

/** What was copied: all of it, or what the manager keeps and why. */
function said(res: Response): string {
  const count = Number(res.headers.get('x-chat-count') || 0);
  const why = decodeURIComponent(res.headers.get('x-chat-why') || '');
  const messages = `${count} message${count === 1 ? '' : 's'}`;
  return res.headers.get('x-chat-whole') === '1' ? `All ${messages}.` : `Only the ${messages} kept here: ${why}`;
}

async function chatFile(id: string): Promise<{ text: string; said: string }> {
  const res = await fetch(chatUrl(id, false), { credentials: 'same-origin' });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error || `HTTP ${res.status}`);
  return { text: await res.text(), said: said(res) };
}

export async function copyChat(): Promise<void> {
  const s = current();
  if (!s) return;
  const shownAgent = agents.messages();
  if (shownAgent) {
    const ok = await copyText(chatMarkdown(agents.title(), shownAgent));
    return chatNote(ok ? `Copied its ${shownAgent.filter(m => m.text.trim()).length} messages.` : 'Could not copy it here.', !ok);
  }
  const button = $<HTMLButtonElement>('chat-copy');
  button.disabled = true;
  button.textContent = 'Copying…';
  chatNote('');
  const file = chatFile(s.id);
  file.catch(() => {});
  try {
    let copied = false;
    // Started at once with the text still to come: Safari lets a click copy only straight away.
    if (window.isSecureContext && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': file.then(f => new Blob([f.text], { type: 'text/plain' })) })]);
        copied = true;
      } catch { /* the older way, below */ }
    }
    if (!copied) copied = await copyText((await file).text);
    chatNote(copied ? `Copied. ${(await file).said}` : 'Could not copy it here: use Download.', !copied);
  } catch (e) {
    chatNote(`Could not copy it: ${(e as Error).message}`, true);
  } finally {
    button.disabled = false;
    button.textContent = 'Copy chat';
  }
}

export function downloadChat(): void {
  const s = current();
  if (!s) return;
  const link = h('a', { href: chatUrl(s.id, true), download: '' });
  document.body.append(link);
  link.click();
  link.remove();
  chatNote('Saving it… (reading all of it can take a moment)');
}

$('chat-copy').addEventListener('click', () => void copyChat());
$('chat-download').addEventListener('click', downloadChat);
