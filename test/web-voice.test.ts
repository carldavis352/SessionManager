// Voice's words: the send phrase, spoken commands, replies made fit to read aloud, and answers said
// to a question on a session's screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_VOICE, choiceSaid, commandIn, endsWithPhrase, questionText, speakable, voiceSettings, yesOrNo } from '../web/src/logic/voice.ts';

test('the send phrase ends a prompt: cut off with its punctuation, the rest kept as said', () => {
  assert.equal(endsWithPhrase('Fix the login bug, send it', 'send it'), 'Fix the login bug');
  assert.equal(endsWithPhrase('Fix the login bug. Send it.', 'send it'), 'Fix the login bug');
  assert.equal(endsWithPhrase('send it', 'send it'), '');
  assert.equal(endsWithPhrase('Can you send it to the server', 'send it'), undefined, 'only at the very end');
  assert.equal(endsWithPhrase('Check the submit button over', 'over'), 'Check the submit button');
  assert.equal(endsWithPhrase('it', 'send it'), undefined);
  assert.equal(endsWithPhrase('Explain overloading', 'over'), undefined, 'a whole word, not part of one');
});

test('spoken commands, at the end of what was said', () => {
  assert.equal(commandIn('no wait, scratch that'), 'clear');
  assert.equal(commandIn('Start over.'), 'clear');
  assert.equal(commandIn('stop listening'), 'stop');
  assert.equal(commandIn('read that again'), 'repeat');
  assert.equal(commandIn('scratch that idea and use a map'), undefined);
});

test('settings from storage are made whole and kept in range', () => {
  assert.deepEqual(voiceSettings(null), DEFAULT_VOICE);
  assert.deepEqual(voiceSettings('nonsense'), DEFAULT_VOICE);
  const s = voiceSettings({ sendOn: 'both', phrase: '  over ', pauseSeconds: 99, rate: 0.1, readReplies: false, voice: 'x' });
  assert.deepEqual(s, { sendOn: 'both', phrase: 'over', pauseSeconds: 10, rate: 0.5, readReplies: false, voice: 'x' });
  assert.equal(voiceSettings({ sendOn: 'shout', phrase: '!!!' }).sendOn, 'phrase');
  assert.equal(voiceSettings({ phrase: '!!!' }).phrase, 'send it', 'a phrase with no words cannot be said');
});

test('a reply read aloud: no code, tables, addresses or Markdown marks', () => {
  const reply = [
    '## Done',
    'I fixed **the bug** in `login.ts`. See [the docs](https://example.com/docs) or https://example.com.',
    '```ts',
    'const x = 1;',
    '```',
    '| a | b |',
    '|---|---|',
    '| 1 | 2 |',
    '- first point',
    '- second _point_',
  ].join('\n');
  const said = speakable(reply);
  assert.ok(!said.includes('const x'), said);
  assert.ok(!said.includes('**') && !said.includes('`') && !said.includes('##') && !said.includes('|'), said);
  assert.match(said, /I fixed the bug in login\.ts\. See the docs or a link\./);
  assert.match(said, /A code block\./);
  assert.match(said, /A table\./);
  assert.match(said, /first point\nsecond point/);
});

test('a long reply is cut at a sentence and points to Chat', () => {
  const said = speakable('This is a sentence. '.repeat(200), 300);
  assert.ok(said.length < 340);
  assert.match(said, /sentence\. The rest is in Chat\.$/);
});

test('a spoken answer picks a choice by its number or its words, and only when it is clear', () => {
  const options = [
    { n: 1, label: 'Yes', chosen: true },
    { n: 2, label: "Yes, and don't ask again for this command", chosen: false },
    { n: 3, label: 'No, and tell Claude what to do differently', chosen: false },
  ];
  assert.equal(choiceSaid('two', options)?.n, 2);
  assert.equal(choiceSaid('2', options)?.n, 2);
  assert.equal(choiceSaid('option three', options)?.n, 3);
  assert.equal(choiceSaid('the first', options)?.n, 1);
  assert.equal(choiceSaid("yes and don't ask again", options)?.n, 2);
  assert.equal(choiceSaid('tell claude what to do differently', options)?.n, 3);
  assert.equal(choiceSaid('option nine', options), undefined, 'no such choice');
  assert.equal(choiceSaid('hmm', options), undefined);
  assert.equal(yesOrNo('yeah go ahead'), true);
  assert.equal(yesOrNo('no thanks'), false);
  assert.equal(yesOrNo('maybe later'), undefined);
  assert.equal(questionText('an approval', options.slice(0, 1)), 'It needs an approval. 1: Yes. Say the number.');
  assert.equal(questionText('a yes or no', []), 'It needs a yes or no. Say yes or no.');
});
