// Voice options: when what is said is sent (the send phrase, a pause, or either), whether replies are
// read aloud (talk mode), and the voice they are read with. Kept by this browser only.
import { h } from '../lib/dom.ts';
import { loadJson, saveJson } from '../lib/storage.ts';
import type { SendOn, VoiceSettings } from '../logic/voice.ts';
import { PAUSE_RANGE, RATE_RANGE, speakable, voiceSettings } from '../logic/voice.ts';
import { check, field, hint, lazy, makeDialog } from '../ui/dialog.ts';

let settings = voiceSettings(loadJson<unknown>('voice', null));

export const voiceOptions = (): VoiceSettings => settings;

/** The browser's voices, for the page language's first; the default first of all. */
export function voices(): SpeechSynthesisVoice[] {
  if (!('speechSynthesis' in window)) return [];
  const lang = (navigator.language || 'en').slice(0, 2).toLowerCase();
  return speechSynthesis.getVoices().slice().sort((a, b) =>
    Number(b.lang.toLowerCase().startsWith(lang)) - Number(a.lang.toLowerCase().startsWith(lang)) || Number(b.default) - Number(a.default) || a.name.localeCompare(b.name));
}

/** Reads a short sample, with these settings, so a voice can be tried before it is kept. */
export function sample(with_: VoiceSettings, say: (text: string, s: VoiceSettings) => void): void {
  say(speakable('This is how replies will sound. Say **send it** to send a prompt.'), with_);
}

const parts = lazy(() => {
  const radio = (value: SendOn, text: string) => {
    const box = h('input', { type: 'radio', name: 'voice-send', value });
    return { box, label: h('label', { className: 'check' }, box, ` ${text}`) };
  };
  const sendOn = [
    radio('phrase', 'When I say the send phrase (pauses never send, so you can stop to think)'),
    radio('pause', 'When I stop talking for a while'),
    radio('both', 'Whichever comes first'),
  ];
  const phrase = h('input', { maxLength: 40, autocomplete: 'off', spellcheck: false, placeholder: 'send it' });
  const pause = h('input', { type: 'number', min: String(PAUSE_RANGE.min), max: String(PAUSE_RANGE.max), step: '0.5' });
  const read = check('Read each reply aloud when the session finishes, then listen again (talk mode)');
  const voice = h('select', {});
  const rate = h('input', { type: 'range', min: String(RATE_RANGE.min), max: String(RATE_RANGE.max), step: '0.1' });
  const fillVoices = () => {
    const chosen = voice.value || settings.voice;
    voice.replaceChildren(h('option', { value: '', textContent: "The browser's default" }),
      ...voices().map(v => h('option', { value: v.voiceURI, textContent: `${v.name} (${v.lang})` })));
    voice.value = chosen;
  };
  if ('speechSynthesis' in window) speechSynthesis.addEventListener('voiceschanged', fillVoices);
  const read_ = (): VoiceSettings => voiceSettings({
    sendOn: sendOn.find(r => r.box.checked)?.box.value, phrase: phrase.value, pauseSeconds: Number(pause.value),
    readReplies: read.box.checked, voice: voice.value, rate: Number(rate.value),
  });
  const pauseRow = field('Seconds of quiet before it sends', pause);
  const phraseRow = field('Send phrase', phrase);
  const showRows = () => {
    const on = sendOn.find(r => r.box.checked)?.box.value;
    pauseRow.hidden = on === 'phrase';
    phraseRow.hidden = on === 'pause';
  };
  for (const r of sendOn) r.box.addEventListener('change', showRows);
  const tryIt = h('button', { type: 'button', textContent: 'Try the voice', on: { click: () => sample(read_(), say) } });
  const dialog = makeDialog({
    id: 'voice-dialog', title: 'Voice', submit: 'Save',
    onSubmit: () => {
      settings = read_();
      saveJson('voice', settings);
      changed?.();
    },
  },
  hint('Speak a prompt and it is typed into the box as you go. Kept by this browser only.'),
  h('fieldset', { className: 'voice-send' }, h('legend', { textContent: 'Send what I said' }), ...sendOn.map(r => r.label)),
  phraseRow, pauseRow,
  hint('Say "scratch that" to clear what you said, "stop listening" to stop, and "read that again" to hear the last reply again.'),
  read.label,
  field('Voice', voice), field('Speed', rate));
  dialog.extra.append(tryIt);
  return {
    dialog,
    fill() {
      for (const r of sendOn) r.box.checked = r.box.value === settings.sendOn;
      phrase.value = settings.phrase;
      pause.value = String(settings.pauseSeconds);
      read.box.checked = settings.readReplies;
      rate.value = String(settings.rate);
      voice.value = settings.voice;
      fillVoices();
      showRows();
    },
  };
});

let say: (text: string, s: VoiceSettings) => void = () => {};
let changed: (() => void) | undefined;

/** Opens the options; `speak` reads the sample, `onSaved` is told when they change. */
export function openVoiceOptions(speak: (text: string, s: VoiceSettings) => void, onSaved: () => void): void {
  say = speak;
  changed = onSaved;
  const p = parts();
  p.fill();
  p.dialog.open();
}
