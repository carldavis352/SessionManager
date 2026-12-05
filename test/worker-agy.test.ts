import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkerMessage } from '../src/shared/protocol/index.ts';
import { ARGON, agyConversations, agyHome } from '../src/shared/transcripts/index.ts';
import { agy, findAgyConversation } from '../src/worker/cli/agy.ts';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import { fakeSpawner, until } from './helpers.ts';

// The worker's side of agy: finding the conversation a session it started is on, and its arguments.
// ---- A little protobuf writer, enough to make steps like agy's ---------------------------

type Value = string | number | Value[][] | Uint8Array;
function varint(n: number): number[] {
  const out: number[] = [];
  let v = BigInt(n);
  do { let byte = Number(v & 0x7fn); v >>= 7n; if (v) byte |= 0x80; out.push(byte); } while (v);
  return out;
}
/** A message from [field, value] pairs: a number is a varint, a string or nested pairs are length-delimited. */
function pb(fields: [number, Value][]): Uint8Array {
  const out: number[] = [];
  for (const [no, value] of fields) {
    if (typeof value === 'number') { out.push(...varint(no << 3), ...varint(value)); continue; }
    const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value instanceof Uint8Array ? value : pb(value as [number, Value][]);
    out.push(...varint((no << 3) | 2), ...varint(bytes.length), ...bytes);
  }
  return new Uint8Array(out);
}

// As agy 1.4.2 writes them: the prompt in 19.2 (and again in 19.3.1), the reply in 20.1, its time in the metadata's 1.1.
const promptStep = (text: string, cwd = 'C:/work/example-project') => pb([[5, [[12, '03d8e29a-38e5-429f-91cc-c1aa7758fdff']]], [19, [[2, text], [3, [[1, text]]], [12, [[1, [[13, [[42, [[2, [[1, `read_file(${cwd})`]]]]]]]]]]]]]]);
const replyStep = (text: string, thinking = 'Thinking it over') => pb([[5, [[9, [[7, 'bot-16f3efbc-35bd-4e63-a891-e5da1ba4f356']]]]], [20, [[1, text], [3, thinking], [6, 'bot-16f3efbc']]]]);
const toolStep = () => pb([[20, [[7, [[1, 'call_1'], [2, 'run_command'], [3, '{"CommandLine":"echo hi"}']]]]]]);
const meta = (seconds: number) => pb([[1, [[1, seconds]]]]);

function agyHomeDir() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-agy-w-')));
  const home = join(base, 'home');
  mkdirSync(agyConversations(home), { recursive: true });
  mkdirSync(join(agyHome(home), 'cache'), { recursive: true });
  const dbs: DatabaseSync[] = [];
  const conversation = (id: string) => {
    const db = new DatabaseSync(join(agyConversations(home), `${id}.db`));
    db.exec('CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, metadata blob, step_payload blob)');
    dbs.push(db);
    const put = (idx: number, type: number, status: number, payload: Uint8Array) =>
      db.prepare('INSERT OR REPLACE INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(idx, type, status, meta(1_792_000_000 + idx), payload);
    return { put, path: join(agyConversations(home), `${id}.db`) };
  };
  const noteLatest = (folders: Record<string, string>) => writeFileSync(join(agyHome(home), 'cache', 'last_conversations.json'), JSON.stringify(folders));
  return { base, home, conversation, noteLatest, cleanup: () => { for (const db of dbs) db.close(); rmSync(base, { recursive: true, force: true }); } };
}

const ID1 = '66fa2b69-1184-4eea-9c7b-25e218d46d9a';
const ID2 = '7221d767-bb64-49d3-866b-91319e1a331a';

test('a new agy session finds its conversation by agy\'s note of the latest one in its folder', async () => {
  const h = agyHomeDir();
  try {
    const since = Date.now() - 1000;
    const cwd = 'C:\\work\\example-project';
    assert.equal(await findAgyConversation({ home: h.home, cwd, since, claimedIds: new Set() }), undefined, 'none until its first prompt');
    h.conversation(ID1).put(0, 14, 3, promptStep('Fix the login page'));
    h.noteLatest({ [cwd]: ID1 });
    assert.equal(await findAgyConversation({ home: h.home, cwd: 'c:/work/example-project/', since, claimedIds: new Set() }), ID1);
    // Another session has it: a second one made since, in the same folder, is this one's.
    h.conversation(ID2).put(0, 14, 3, promptStep('Write the tests'));
    assert.equal(await findAgyConversation({ home: h.home, cwd, since, claimedIds: new Set([ID1]) }), ID2);
    // One made since in another folder is not.
    assert.equal(await findAgyConversation({ home: h.home, cwd: 'C:\\work\\other', since, claimedIds: new Set() }), undefined);
    // Made before this session started: someone else's.
    assert.equal(await findAgyConversation({ home: h.home, cwd, since: Date.now() + 60_000, claimedIds: new Set() }), undefined);
    const found = await agy.findTranscript({ home: h.home, cwd, since, claimed: new Set(), claimedIds: new Set() });
    assert.equal(found?.providerSessionId, ID1);
    assert.equal(await agy.findTranscript({ home: h.home, cwd, providerSessionId: '../../secrets', since, claimed: new Set(), claimedIds: new Set() }), undefined);
  } finally { h.cleanup(); }
});

test('agy is given the model and effort apart, and Gemini 4 Argon where its device offers it', () => {
  assert.deepEqual(agy.launch('go', ['/work/api'], { model: 'gemini-x', effort: 'high' }).args,
    ['--model', 'gemini-x', '--effort', 'high', '--add-dir', '/work/api', '--prompt-interactive=go']);
  assert.deepEqual(agy.launch('-v please', [], {}, { defaultModel: ARGON }).args, ['--model', ARGON, '--prompt-interactive=-v please']);
  assert.deepEqual(agy.launch(undefined, [], {}, { defaultModel: 'other' }).args, []);
  assert.deepEqual(agy.resume(ID1, undefined, [], { effort: 'low' }, { defaultModel: ARGON }), ['--conversation', ID1, '--model', ARGON, '--effort', 'low']);
});

test('the app starts agy, follows its conversation by agy\'s own note, and resumes it by that ID', async () => {
  const h = agyHomeDir();
  const root = join(h.base, 'projects');
  const project = join(root, 'example-project');
  mkdirSync(project, { recursive: true });
  const { spawn, ptys } = fakeSpawner();
  const sent: WorkerMessage[] = [];
  const manager = new SessionManager({
    deviceId: 'dev-1', roots: [root], home: h.home, spawn, clis: [{ provider: 'agy', path: join(h.base, 'bin', 'agy'), defaultModel: ARGON }],
    store: { load: async () => [], save: () => {} }, emit: m => sent.push(m),
    transcriptPollMs: 20, transcriptFindMs: 20, transcriptFindMaxMs: 40, outputFlushMs: 5, readyQuietMs: 30, readyMaxMs: 500,
  });
  try {
    const s = await manager.start({ provider: 'agy', cwd: project, prompt: 'Why is the sea salty?', startedBy: 'dashboard' });
    assert.deepEqual(ptys[0]!.args, ['--model', ARGON, '--prompt-interactive=Why is the sea salty?']);
    assert.equal(s.model, undefined, 'the app default is not the session\'s own choice');
    const c = h.conversation(ID1);
    c.put(0, 14, 3, promptStep('Why is the sea salty?', project.replaceAll('\\', '/')));
    c.put(1, 15, 3, replyStep('Because rivers carry salt into it.'));
    h.noteLatest({ [project]: ID1 });
    await until(() => sent.some(m => m.type === 'messages' && m.messages.some(x => x.text === 'Because rivers carry salt into it.')));
    assert.equal(manager.list()[0]!.providerSessionId, ID1);
    manager.stop(s.id);
    await manager.resume(s.id);
    assert.deepEqual(ptys[1]!.args, ['--conversation', ID1, '--model', ARGON]);
  } finally {
    manager.shutdown();
    h.cleanup();
  }
});
