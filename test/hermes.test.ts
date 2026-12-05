import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HermesTail, MAX_MESSAGE_TEXT, bannerSession, hermesDb, hermesHome, hermesNoteFile, hermesNotesDir, parseHermesNote, readHermesNote } from '../src/shared/transcripts/index.ts';

/** A home folder with Hermes's database in it, shaped like the real one where this app reads it. */
function home() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-hermes-')));
  const dir = join(base, 'home');
  const notes = hermesNotesDir(dir);
  mkdirSync(notes, { recursive: true });
  const db = new DatabaseSync(hermesDb(dir));
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT, started_at REAL, ended_at REAL, end_reason TEXT, cwd TEXT);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, timestamp REAL,
      active INTEGER DEFAULT 1, display_kind TEXT, _compressed_summary INTEGER DEFAULT 0);
  `);
  const session = (id: string, at: number, extra: { source?: string; parent?: string } = {}) =>
    db.prepare('INSERT INTO sessions (id, source, parent_session_id, started_at) VALUES (?, ?, ?, ?)').run(id, extra.source ?? 'cli', extra.parent ?? null, at / 1000);
  const say = (sessionId: string, role: string, content: string | null, extra: { active?: number; kind?: string; summary?: number } = {}) =>
    db.prepare('INSERT INTO messages (session_id, role, content, timestamp, active, display_kind, _compressed_summary) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(sessionId, role, content, 1_791_000_000 + Number((db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n), extra.active ?? 1, extra.kind ?? null, extra.summary ?? 0);
  const note = (name: string, sessionId: string, cwd: string, at: number) =>
    writeFileSync(join(notes, name), JSON.stringify({ session_id: sessionId, cwd, ts: at / 1000 }));
  return { base, dir, notes, db, session, say, note, cleanup: () => { db.close(); rmSync(base, { recursive: true, force: true }); } };
}

test('Hermes\'s home, its note files and the banner it opens with', async () => {
  assert.equal(hermesHome('/home/alex', 'linux'), join('/home/alex', '.hermes'));
  assert.equal(hermesHome('C:\\Users\\alex', 'win32'), join('C:\\Users\\alex', 'AppData', 'Local', 'hermes'));
  assert.equal(hermesNoteFile('/home/alex', '/dev/pts/5'), join(hermesNotesDir('/home/alex'), 'tty-dev-pts-5'));
  assert.deepEqual(parseHermesNote('{"session_id":" 20261010_120000_abc123 ","cwd":"/work/app","ts":1791000000}'),
    { sessionId: '20261010_120000_abc123', cwd: '/work/app', at: 1_791_000_000_000 });
  assert.equal(parseHermesNote('{"session_id":""}'), undefined);
  assert.equal(parseHermesNote('not json'), undefined);
  assert.equal(await readHermesNote('/no/such/file'), undefined);

  const banner = (id: string) => `\x1b[2J\x1b[1;36m│\x1b[0m  C:\\work\\example-project        productivity\r\n\x1b[36m│\x1b[0m  Session: \x1b[1m${id}\x1b[0m  research\r\n`;
  assert.equal(bannerSession(banner('20261010_175829_e17220')), '20261010_175829_e17220');
  assert.equal(bannerSession('Session: expired. Sign in again.'), undefined);
  // Started again in the same terminal: the conversation it is on now.
  assert.equal(bannerSession(banner('20261010_175829_e17220') + 'bye\r\n' + banner('20261010_180501_0a1b2c')), '20261010_180501_0a1b2c');
});

test('the conversation is read from Hermes\'s database: what was said, not the tool calls around it', async () => {
  const h = home();
  try {
    h.session('s1', Date.now());
    h.session('other', Date.now());
    h.say('s1', 'session_meta', '{"x":1}');
    h.say('s1', 'user', 'undone before anyone looked', { active: 0 });
    h.say('s1', 'user', 'Fix the login bug. The key is sk-abcdef123456');
    h.say('s1', 'assistant', ''); // a turn that only called a tool
    h.say('s1', 'tool', '{"output":"lots of text"}');
    h.say('s1', 'assistant', null);
    h.say('s1', 'user', 'A background task finished.', { kind: 'internal_notification' });
    h.say('s1', 'assistant', 'Fixed: the form posted to the wrong address.');
    h.say('s1', 'user', JSON.stringify([{ type: 'text', text: 'What is in this picture?' }, { type: 'image_url', image_url: { url: 'data:…' } }]));
    h.say('s1', 'user', '[not json] just a bracket');
    h.say('other', 'user', 'another conversation');

    const tail = new HermesTail(hermesDb(h.dir), 's1');
    const first = await tail.poll();
    assert.deepEqual(first.messages.map(m => [m.role, m.text]), [
      ['user', 'Fix the login bug. The key is [REDACTED]'],
      ['assistant', 'Fixed: the form posted to the wrong address.'],
      ['user', 'What is in this picture?'],
      ['user', '[not json] just a bracket'],
    ]);
    assert.match(first.messages[0]!.timestamp!, /^2026-/);
    assert.equal(first.reset, false);
    assert.deepEqual((await tail.poll()).messages, [], 'nothing twice');
    h.say('s1', 'assistant', 'It is a diagram.');
    // Undone after it was shown: it stays in what the app has, like anything else that was said.
    h.say('s1', 'user', 'said, then undone', { active: 0 });
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['It is a diagram.', 'said, then undone']);
    // Coming to a long conversation: only its latest messages are taken.
    assert.deepEqual((await new HermesTail(hermesDb(h.dir), 's1').poll(2)).messages.map(m => m.text), ['[not json] just a bracket', 'It is a diagram.']);
  } finally { h.cleanup(); }
});

test('a long Hermes conversation is joined near its end and read in bounded pages', async () => {
  const h = home();
  try {
    h.session('s1', Date.now());
    for (let i = 0; i < 50; i++) h.say('s1', i % 2 ? 'assistant' : 'user', `turn ${i}`);
    const tail = new HermesTail(hermesDb(h.dir), 's1', undefined, { backlogRows: 20, maxRowsPerPoll: 15 });
    const first = await tail.poll();
    assert.deepEqual([first.messages[0]!.text, first.messages.length, first.more], ['turn 30', 15, true]);
    const second = await tail.poll();
    assert.deepEqual([second.messages[0]!.text, second.messages.at(-1)!.text, second.more], ['turn 45', 'turn 49', false]);
  } finally { h.cleanup(); }
});

test('a conversation Hermes compresses or branches carries on under a new ID, and is still followed', async () => {
  const h = home();
  try {
    const now = Date.now();
    h.session('s1', now);
    h.say('s1', 'user', 'first question');
    h.say('s1', 'assistant', 'first answer');
    const tail = new HermesTail(hermesDb(h.dir), 's1', join(h.notes, 'tty-dev-pts-5'));
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['first question', 'first answer']);
    assert.equal(tail.providerSessionId, 's1');

    // Compressed: the old one ends for that reason and a new one names it as its parent. A helper it started does not count.
    h.db.prepare("UPDATE sessions SET end_reason = 'compression' WHERE id = 's1'").run();
    h.session('helper', now + 1000, { parent: 's1', source: 'subagent' });
    h.session('s2', now + 2000, { parent: 's1' });
    h.say('s2', 'user', 'what the summary says', { summary: 1 });
    h.say('helper', 'assistant', 'a helper talking to itself');
    h.say('s2', 'user', 'second question');
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['second question']);
    assert.equal(tail.providerSessionId, 's2');
    // Opened afresh from the old ID: the whole line, oldest first.
    const again = new HermesTail(hermesDb(h.dir), 's1');
    assert.deepEqual((await again.poll()).messages.map(m => m.text), ['first question', 'first answer', 'second question']);
    assert.equal(again.providerSessionId, 's2');

    // Branched: nothing in the database says so, but the terminal's note names the new conversation.
    h.session('s3', now + 3000);
    h.say('s3', 'user', 'on the branch');
    h.note('tty-dev-pts-5', 's3', '/work/app', now + 3000);
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['on the branch']);
    assert.equal(tail.providerSessionId, 's3');
  } finally { h.cleanup(); }
});

test('a Hermes poll is bounded in characters as well as rows, and one huge message is cut', async () => {
  const h = home();
  try {
    h.session('s1', Date.now());
    for (let i = 0; i < 5; i++) h.say('s1', 'user', `turn ${i} ${'x'.repeat(1000)}`);
    h.say('s1', 'assistant', 'zzzzz '.repeat(MAX_MESSAGE_TEXT / 3));
    const tail = new HermesTail(hermesDb(h.dir), 's1', undefined, { maxCharsPerPoll: 2500 });
    const first = await tail.poll();
    assert.deepEqual([first.messages.map(m => m.text.slice(0, 6)), first.more], [['turn 0', 'turn 1', 'turn 2'], true]);
    const last = await tail.poll();
    assert.deepEqual(last.messages.map(m => m.text.slice(0, 6)), ['turn 3', 'turn 4', 'zzzzz ']);
    assert.ok(last.messages[2]!.text.length <= MAX_MESSAGE_TEXT + 100, `${last.messages[2]!.text.length}`);
    assert.equal(last.more, false);
  } finally { h.cleanup(); }
});

test('a Hermes message with a large picture is read whole and shown as its words', async () => {
  const h = home();
  try {
    h.session('s1', Date.now());
    const picture = 'data:image/png;base64,' + 'iVBORw0KGgo'.repeat(40_000);
    h.say('s1', 'user', JSON.stringify([{ type: 'text', text: 'What is in this picture?' }, { type: 'image_url', image_url: { url: picture } }]));
    h.say('s1', 'assistant', 'A cat.');
    const batch = await new HermesTail(hermesDb(h.dir), 's1').poll();
    assert.deepEqual(batch.messages.map(m => m.text), ['What is in this picture?', 'A cat.']);
  } finally { h.cleanup(); }
});
