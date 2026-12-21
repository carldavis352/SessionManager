// Voice, for the session open: the mic button by the prompt box. What is said is typed into the box
// as it is heard, and sent on the send phrase, after a pause, or both (Voice options). With talk mode
// on, the reply is read aloud when the session's turn ends, and then it listens again. A question
// on the session's screen is read with its choices, and the one said is chosen.
//
// The browser does the hearing (SpeechRecognition) and the reading (speechSynthesis); the session
// only ever gets the typed prompt, as if it was typed. The microphone needs the page over HTTPS.
import type { ChatMessage } from '../../../src/shared/protocol/index.ts';
import { $, h, show } from '../lib/dom.ts';
import { isTerminal } from '../logic/sessions.ts';
import { chooseKeys, yesNoKeys } from '../logic/keys.ts';
import type { VoiceSettings } from '../logic/voice.ts';
import { choiceSaid, commandIn, endsWithPhrase, questionText, speakable, yesOrNo } from '../logic/voice.ts';
import { current, status } from '../app/state.ts';
import { openVoiceOptions, voiceOptions, voices } from '../dialogs/voice.ts';
import { chat } from './chat.ts';
import { growPrompt, showNotice } from './composer.ts';
import { pressKeys } from './live.ts';
import { applicationCursor, questionOnScreen } from './terminal.ts';

// The parts of the Web Speech API used here (not in TypeScript's DOM types).
interface Heard { isFinal: boolean; 0: { transcript: string } }
interface HeardEvent { resultIndex: number; results: { length: number; [i: number]: Heard } }
interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: HeardEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}
type RecognitionClass = new () => Recognition;
const Recognizer = (window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass }).SpeechRecognition
  ?? (window as unknown as { webkitSpeechRecognition?: RecognitionClass }).webkitSpeechRecognition;

/** Why voice cannot be used on this page, or '' when it can. */
function unavailable(): string {
  if (!window.isSecureContext) return 'Voice needs the dashboard opened over HTTPS (your Tailscale https:// address, say): browsers only give a microphone to secure pages.';
  if (!Recognizer) return 'This browser cannot turn speech into text. Use Chrome, Edge or Safari (Firefox cannot).';
  return '';
}

const box = $<HTMLTextAreaElement>('prompt');
const form = $<HTMLFormElement>('composer');
const mic = $<HTMLButtonElement>('mic');
const line = $('voice-line');

/** off: not on. listening: hearing a prompt (or an answer). waiting: for the session's reply. speaking: reading it. */
type Mode = 'off' | 'listening' | 'waiting' | 'speaking';
let mode: Mode = 'off';
let recognition: Recognition | undefined;
let sessionId = '';
/** In the box before this prompt was spoken; what was heard for sure; what is being heard now. */
let before = '';
let heard = '';
let hearing = '';
let pauseTimer: ReturnType<typeof setTimeout> | undefined;
let tickTimer: ReturnType<typeof setInterval> | undefined;
let sendingIn = 0;
/** The last reply when the prompt went, so the next one is known; the last one read (for "read that again"). */
let replyBefore = '';
let lastRead = '';
/** The question already read, so it is read once. */
let askedKey = '';
/** The session has been seen at work since the prompt went (before that, Stopped is only its old state). */
let sawWork = false;
/** Idle after working with no new reply: a moment for its messages to come, then it is said to be done. */
let quietTimer: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let wakeLock: { release(): Promise<void> } | undefined;

const opts = () => voiceOptions();
const talkMode = () => {
  const s = current();
  return opts().readReplies && !!s && !isTerminal(s.provider);
};

// ---- Reading aloud ----

/** Reads text aloud in sentences (some browsers stop a long one part way), then calls done. */
function say(text: string, s: VoiceSettings = opts(), done?: () => void): void {
  if (!('speechSynthesis' in window)) { done?.(); return; }
  speechSynthesis.cancel();
  const parts = text.match(/[^.!?\n]+[.!?]*\s*/g)?.map(p => p.trim()).filter(Boolean) ?? [];
  if (!parts.length) { done?.(); return; }
  const voice = voices().find(v => v.voiceURI === s.voice);
  parts.forEach((part, i) => {
    const u = new SpeechSynthesisUtterance(part);
    if (voice) u.voice = voice;
    u.rate = s.rate;
    if (i === parts.length - 1) {
      u.onend = () => done?.();
      u.onerror = () => done?.();
    }
    speechSynthesis.speak(u);
  });
}

function speak(text: string): void {
  stopHearing();
  mode = 'speaking';
  render();
  say(text, opts(), () => { if (mode === 'speaking') listen(); });
}

// ---- Hearing ----

function stopHearing(): void {
  clearPause();
  const r = recognition;
  recognition = undefined;
  if (r) { r.onend = null; r.onresult = null; r.onerror = null; try { r.abort(); } catch { /* ended already */ } }
}

function listen(): void {
  if (!Recognizer) return;
  stopHearing();
  mode = 'listening';
  before = box.value.trimEnd();
  heard = '';
  hearing = '';
  const r = new Recognizer();
  r.continuous = true;
  r.interimResults = true;
  r.lang = navigator.language || 'en-US';
  r.onresult = e => onHeard(e);
  r.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      stopVoice();
      showNotice('The microphone is blocked for this page. Allow it in the browser\'s site settings (the icon by the address), then press the mic again.');
    } else if (e.error === 'audio-capture') {
      stopVoice();
      showNotice('No microphone was found.');
    } else if (e.error !== 'no-speech' && e.error !== 'aborted') failures++;
  };
  // The browser ends hearing now and then (a long quiet, a network hiccup): it starts again while wanted.
  r.onend = () => {
    if (recognition !== r || mode !== 'listening') return;
    if (failures > 5) { stopVoice(); showNotice('Speech recognition keeps failing (is the network down?). Press the mic to try again.'); return; }
    recognition = undefined;
    setTimeout(() => { if (mode === 'listening' && !recognition) restart(); }, failures ? 1_000 : 100);
  };
  recognition = r;
  try { r.start(); } catch { /* starting twice: already hearing */ }
  render();
}

/** Starts hearing again without losing what was said so far. */
function restart(): void {
  const keep = { before, heard };
  listen();
  ({ before, heard } = keep);
}

function onHeard(e: HeardEvent): void {
  failures = 0;
  hearing = '';
  let finished = '';
  for (let i = e.resultIndex; i < e.results.length; i++) {
    const r = e.results[i]!;
    if (r.isFinal) finished += ` ${r[0].transcript}`;
    else hearing += ` ${r[0].transcript}`;
  }
  if (finished.trim()) {
    const before_ = heard;
    heard = `${heard} ${finished}`.replace(/\s+/g, ' ').trim();
    if (answer(finished)) return;
    const command = commandIn(heard);
    if (command === 'stop') { heard = before_; showBox(); stopVoice(); return; }
    if (command === 'clear') { heard = ''; hearing = ''; showBox(); return; }
    if (command === 'repeat') { heard = before_; showBox(); if (lastRead) speak(lastRead); return; }
    const { sendOn, phrase } = opts();
    const cut = sendOn !== 'pause' ? endsWithPhrase(heard, phrase) : undefined;
    if (cut !== undefined) {
      heard = cut;
      showBox();
      sendNow();
      return;
    }
  }
  showBox();
  if (opts().sendOn !== 'phrase') pauseAgain();
}

/** The box: what was there before, then what was said, then what is being said. */
function showBox(): void {
  box.value = [before, heard, hearing.trim()].filter(Boolean).join(before && !heard && !hearing.trim() ? '' : ' ');
  growPrompt();
  box.scrollTop = box.scrollHeight;
}

// ---- Sending after a pause ----

function clearPause(): void {
  clearTimeout(quietTimer);
  quietTimer = undefined;
  clearTimeout(pauseTimer);
  clearInterval(tickTimer);
  pauseTimer = undefined;
  tickTimer = undefined;
  sendingIn = 0;
}

function pauseAgain(): void {
  clearPause();
  if (!box.value.trim()) return render();
  const seconds = opts().pauseSeconds;
  sendingIn = Math.ceil(seconds);
  tickTimer = setInterval(() => { sendingIn = Math.max(0, sendingIn - 1); render(); }, 1_000);
  pauseTimer = setTimeout(() => { clearPause(); sendNow(); }, seconds * 1_000);
  render();
}

/** Holds what was said until the send phrase or Send, this once. */
function hold(): void {
  clearPause();
  render();
}

// ---- Sending, and the reply ----

const keyOf = (m: ChatMessage | undefined) => (m ? `${m.seq ?? ''}:${m.id ?? ''}:${m.timestamp ?? ''}:${m.text.length}` : '');
const lastReply = () => [...chat.messages()].reverse().find(m => m.role === 'assistant');

function sendNow(): void {
  clearPause();
  if (!box.value.trim()) return render();
  form.requestSubmit();
}

// Sent by voice or by Send: what was said is done with; in talk mode, the reply is waited for.
form.addEventListener('submit', () => {
  if (mode === 'off') return;
  clearPause();
  before = '';
  heard = '';
  hearing = '';
  replyBefore = keyOf(lastReply());
  askedKey = '';
  sawWork = false;
  if (talkMode()) {
    stopHearing();
    mode = 'waiting';
  }
  render();
});
// Typed into while hearing: the typing stays, and what is said goes after it.
box.addEventListener('input', event => {
  if (mode !== 'listening' || !(event as InputEvent).inputType) return;
  before = box.value.trimEnd();
  heard = '';
  hearing = '';
}, true);

/** A spoken answer to the question on the session's screen; true when it was one. */
function answer(said: string): boolean {
  const s = current();
  if (!s || status(s)[0] !== 'asking') return false;
  const question = questionOnScreen();
  const options = question?.options ?? [];
  let keys: string[] = [];
  if (options.length) {
    const choice = choiceSaid(said, options);
    if (choice) keys = chooseKeys(choice, options, applicationCursor());
  } else {
    const yes = yesOrNo(said);
    if (yes !== undefined) keys = yesNoKeys(yes);
  }
  heard = '';
  hearing = '';
  showBox();
  if (!keys.length) {
    speak(options.length ? 'Which one? Say the number.' : 'Say yes or no.');
    return true;
  }
  pressKeys(keys);
  askedKey = '';
  if (talkMode()) { stopHearing(); mode = 'waiting'; render(); }
  return true;
}

/** The session open changed (its status, its question) or its messages came: read what is new. */
export function voiceChanged(): void {
  const s = current();
  if (mode === 'off' || !s) return;
  if (s.id !== sessionId) { stopVoice(); return; }
  const [cls] = status(s);
  if (cls === 'asking' && (mode === 'waiting' || mode === 'listening')) {
    const question = questionOnScreen();
    const key = JSON.stringify([s.asking, question?.options]);
    if (key === askedKey) return;
    askedKey = key;
    speak(questionText(s.asking ?? 'an answer', question?.options ?? []));
    return;
  }
  if (cls === 'working' || cls === 'asking') sawWork = true;
  if (mode !== 'waiting') return;
  if (cls === 'working') return render();
  const reply = lastReply();
  if (reply && keyOf(reply) !== replyBefore) {
    clearTimeout(quietTimer);
    quietTimer = undefined;
    replyBefore = keyOf(reply);
    lastRead = speakable(reply.text);
    speak(lastRead || 'It replied with nothing to read.');
  } else if (cls === 'idle' && sawWork) {
    quietTimer ??= setTimeout(() => {
      quietTimer = undefined;
      const now = current();
      if (mode !== 'waiting' || !now || now.id !== sessionId || status(now)[0] !== 'idle' || keyOf(lastReply()) !== replyBefore) return;
      sawWork = false;
      speak('It finished, with no new reply to read.');
    }, 4_000);
  } else if (cls !== 'idle' && sawWork) {
    sawWork = false;
    speak(cls === 'offline' ? 'Its computer went offline.' : 'The session stopped.');
  }
}

// ---- On and off ----

async function keepAwake(): Promise<void> {
  try {
    wakeLock = await (navigator as unknown as { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen');
  } catch { /* not allowed now: the screen may sleep */ }
}

function startVoice(): void {
  const why = unavailable();
  if (why) { showNotice(why); return; }
  const s = current();
  if (!s) return;
  sessionId = s.id;
  failures = 0;
  replyBefore = keyOf(lastReply());
  askedKey = '';
  // Some browsers read aloud only after a tap has asked them to once.
  if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(''));
  void keepAwake();
  listen();
}

export function stopVoice(): void {
  stopHearing();
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  void wakeLock?.release().catch(() => {});
  wakeLock = undefined;
  mode = 'off';
  hearing = '';
  if (box.value.trim() !== [before, heard].filter(Boolean).join(' ').trim()) showBox();
  render();
}

mic.addEventListener('click', () => {
  if (mode === 'off') startVoice();
  else if (mode === 'speaking' || mode === 'waiting') listen();
  else stopVoice();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || mode === 'off') return;
  void keepAwake();
  if (mode === 'listening' && !recognition) restart();
});

// ---- What it shows ----

function render(): void {
  mic.classList.toggle('on', mode !== 'off');
  mic.classList.toggle('listening', mode === 'listening');
  mic.setAttribute('aria-pressed', String(mode !== 'off'));
  mic.title = mode === 'off' ? 'Speak a prompt' : mode === 'listening' ? 'Stop listening' : 'Listen now';
  show(line, mode !== 'off');
  if (mode === 'off') return line.replaceChildren();
  const { sendOn, phrase } = opts();
  const button = (text: string, act: () => void) => h('button', { type: 'button', className: 'subtle inline-button', textContent: text, on: { click: act } });
  const says = mode === 'speaking' ? 'Reading the reply. Press the mic to talk now.'
    : mode === 'waiting' ? 'Waiting for the reply; it is read aloud when the session finishes.'
    : sendingIn ? `Sending in ${sendingIn}…`
    : sendOn === 'pause' ? 'Listening. It sends when you stop talking.'
    : `Listening. Say "${phrase}" to send.`;
  const parts: HTMLElement[] = [h('span', { className: mode === 'listening' ? 'voice-dot' : '' }), h('span', { textContent: says })];
  if (sendingIn) parts.push(button('Wait', hold));
  if (mode === 'speaking') parts.push(button('Skip', () => { speechSynthesis.cancel(); listen(); }));
  parts.push(button('Options', () => openVoiceOptions((text, s) => say(text, s), render)), button('Stop', stopVoice));
  line.replaceChildren(...parts);
}

/** Another session opened: voice is for one session at a time. */
export function resetVoice(): void {
  if (mode !== 'off') stopVoice();
}

/** The mic shows where a prompt can be typed (not for a session that is only read). */
export function renderMic(): void {
  if (!unavailable()) return;
  mic.classList.add('unavailable');
  mic.title = unavailable();
}

export const voiceOn = (): boolean => mode !== 'off';
