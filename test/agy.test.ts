import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgyTail, DEFAULT_AGY_MAP, MAX_AGY_STEP_BYTES, agyBusy, agyConversations, agyHome, agySaysSignedOut, asAgyMap, asAgySample, fieldAt, groupAgyModels, latestByFolder,
  mapProblem, parseAgyModelList, parseTypedPrompts, readAgySteps, readStep, readTypedPrompts, readableFields, sampleSteps, searchMap, textAt,
} from '../src/shared/transcripts/index.ts';
import type { AgyMap, AgySample } from '../src/shared/transcripts/index.ts';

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

test('fields are read by path from protobuf without a schema', () => {
  const step = promptStep('Fix the login page');
  assert.equal(textAt(step, [19, 2]), 'Fix the login page');
  assert.equal(textAt(step, [19, 3, 1]), 'Fix the login page');
  assert.equal(textAt(step, [19, 9]), undefined);
  assert.equal(fieldAt(meta(1_792_000_000), [1, 1]), 1_792_000_000n);
  // Not a message where one is expected: nothing, not an error.
  assert.equal(textAt(new TextEncoder().encode('just words'), [19, 2]), undefined);
  const listed = readableFields(step).map(([p]) => p);
  assert.ok(listed.includes('19.2') && listed.includes('19.3.1') && listed.includes('19.12.1.13.42.2.1'), listed.join(' '));
});

test('a step is a prompt, a reply or nothing, by the map', () => {
  const at = { idx: 0, status: 3, metadata: meta(1_792_000_000) };
  assert.deepEqual(readStep({ ...at, type: 14, payload: promptStep('Hello there') }, DEFAULT_AGY_MAP), { role: 'user', text: 'Hello there', at: 1_792_000_000_000 });
  assert.deepEqual(readStep({ ...at, type: 15, payload: replyStep('Hi!') }, DEFAULT_AGY_MAP), { role: 'assistant', text: 'Hi!', at: 1_792_000_000_000 });
  assert.equal(readStep({ ...at, type: 15, payload: toolStep() }, DEFAULT_AGY_MAP), undefined);
  assert.equal(readStep({ ...at, type: 132, payload: toolStep() }, DEFAULT_AGY_MAP), undefined);
});

test('maps from outside are checked for shape', () => {
  assert.deepEqual(asAgyMap(DEFAULT_AGY_MAP), DEFAULT_AGY_MAP);
  assert.equal(asAgyMap({ ...DEFAULT_AGY_MAP, prompt: { type: 14, text: [] } }), undefined);
  assert.equal(asAgyMap({ ...DEFAULT_AGY_MAP, working: 'eight' }), undefined);
  // Prompts and replies from the same field would show every prompt twice.
  assert.equal(asAgyMap({ ...DEFAULT_AGY_MAP, reply: DEFAULT_AGY_MAP.prompt }), undefined);
  assert.equal(asAgyMap({ ...DEFAULT_AGY_MAP, extra: 'ignored' })?.prompt.type, 14);
});

// ---- A home with agy's files in it -------------------------------------------------------

function agyHomeDir() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-agy-')));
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
  const typed = (rows: { display: string; workspace: string; conversationId: string; timestamp?: number }[]) =>
    writeFileSync(join(agyHome(home), 'history.jsonl'), rows.map(l => JSON.stringify({ timestamp: Date.now() - 60_000, ...l })).join('\n') + '\n');
  return { base, home, conversation, typed, cleanup: () => { for (const db of dbs) db.close(); rmSync(base, { recursive: true, force: true }); } };
}

const ID1 = '66fa2b69-1184-4eea-9c7b-25e218d46d9a';

test('a conversation is followed step by step, a reply shown once it is written', async () => {
  const h = agyHomeDir();
  try {
    const c = h.conversation(ID1);
    c.put(0, 14, 3, promptStep('Why is the sea salty?'));
    c.put(1, 15, 8, replyStep('Because rivers'));
    const tail = new AgyTail(c.path, ID1);
    assert.deepEqual((await tail.poll()).messages.map(m => [m.role, m.text]), [['user', 'Why is the sea salty?']]);
    assert.equal(agyBusy(c.path), true);
    // Still being written: not yet.
    assert.deepEqual((await tail.poll()).messages, []);
    c.put(1, 15, 3, replyStep('Because rivers carry salt from rocks into it.'));
    c.put(2, 15, 3, toolStep());
    c.put(3, 14, 3, promptStep('Thanks'));
    const next = await tail.poll();
    assert.deepEqual(next.messages.map(m => [m.role, m.text]), [['assistant', 'Because rivers carry salt from rocks into it.'], ['user', 'Thanks']]);
    assert.equal(next.messages[0]!.timestamp, new Date(1_792_000_001_000).toISOString());
    assert.equal(agyBusy(c.path), false);
    // A reply left unfinished (agy closed mid-reply) does not hold up what came after it.
    c.put(4, 15, 8, replyStep('Half a rep'));
    c.put(5, 14, 3, promptStep('Go on'));
    assert.deepEqual((await tail.poll()).messages.map(m => m.text), ['Half a rep', 'Go on']);
  } finally {
    h.cleanup();
  }
});

test('a long conversation is joined near its end and read a bounded number of steps per poll', async () => {
  const h = agyHomeDir();
  try {
    const c = h.conversation(ID1);
    for (let i = 0; i < 100; i++) c.put(i, 14, 3, promptStep(`prompt ${i}`));
    const tail = new AgyTail(c.path, ID1, { backlogSteps: 30, maxStepsPerPoll: 20 });
    const first = await tail.poll();
    assert.deepEqual([first.messages[0]!.text, first.messages.length, first.more], ['prompt 70', 20, true]);
    const second = await tail.poll();
    assert.deepEqual([second.messages[0]!.text, second.messages.at(-1)!.text, second.more], ['prompt 90', 'prompt 99', false]);
  } finally {
    h.cleanup();
  }
});

test('when the map misses prompts agy recorded, a sample is reported once; a new map reads it all again', async () => {
  const h = agyHomeDir();
  const reports: AgySample[] = [];
  let map: AgyMap = DEFAULT_AGY_MAP;
  try {
    // As if an update moved the prompt to 21.4.
    const moved = (text: string) => pb([[21, [[4, text]]]]);
    const c = h.conversation(ID1);
    c.put(0, 14, 3, moved('Rename the table'));
    c.put(1, 15, 3, replyStep('Done: it is called accounts now.'));
    c.put(2, 14, 3, moved('Now the column'));
    c.put(3, 15, 3, replyStep('Renamed it as well.'));
    h.typed([{ display: 'Rename the table', workspace: 'C:\\work\\example-project', conversationId: ID1 }, { display: 'Now the column', workspace: 'C:\\work\\example-project', conversationId: ID1 }]);
    const tail = new AgyTail(c.path, ID1, {
      map: () => map, onTrouble: s => reports.push(s), typedPrompts: () => readTypedPrompts(h.home), cliVersion: () => '1.5.0', checkEveryMs: 0,
    });
    assert.deepEqual((await tail.poll()).messages.map(m => m.role), ['assistant', 'assistant']);
    assert.equal(reports.length, 1);
    assert.match(reports[0]!.reason, /does not find 2 of the 2 prompts/);
    assert.equal(reports[0]!.cliVersion, '1.5.0');
    assert.deepEqual(reports[0]!.knownPrompts, ['Rename the table', 'Now the column']);
    assert.ok(reports[0]!.steps[0]!.fields.some(([p, t]) => p === '21.4' && t === 'Rename the table'));
    c.put(4, 15, 3, replyStep('Anything else?'));
    await tail.poll();
    assert.equal(reports.length, 1, 'once per map');

    // A sample survives the trip over the network, and a new map is found in it by search.
    const received = asAgySample(JSON.parse(JSON.stringify(reports[0])))!;
    const found = searchMap(received, DEFAULT_AGY_MAP)!;
    assert.deepEqual(found.prompt, { type: 14, text: [21, 4] });
    map = found;
    const again = await tail.poll();
    assert.equal(again.reset, true);
    assert.deepEqual(again.messages.map(m => m.text), ['Rename the table', 'Done: it is called accounts now.', 'Now the column', 'Renamed it as well.', 'Anything else?']);
  } finally {
    h.cleanup();
  }
});

const movedSample = (): AgySample => ({
  cliVersion: '1.5.0',
  reason: 'the map does not find 1 of the 1 prompts agy recorded',
  knownPrompts: ['Add a dark mode'],
  map: DEFAULT_AGY_MAP,
  steps: sampleSteps([
    { idx: 0, type: 30, status: 3, payload: pb([[19, [[2, 'Add a dark mode']]]]) },
    { idx: 1, type: 31, status: 3, payload: pb([[22, [[1, 'I added a dark mode toggle to the settings page.'], [3, 'Planning the change']]]]) },
  ]),
});

test('a map is used only when it reads the sample', () => {
  // The prompt and the reply both moved: search finds the prompt, not the reply.
  assert.equal(searchMap(movedSample(), DEFAULT_AGY_MAP), undefined);
  assert.equal(mapProblem(DEFAULT_AGY_MAP, movedSample()), 'it finds no prompts');
  const right = { prompt: { type: 30, text: [19, 2] }, reply: { type: 31, text: [22, 1] }, working: [8] };
  assert.equal(mapProblem(right, movedSample()), undefined);
  // Its thinking for the reply: it reads, but the prompt must be the one agy recorded.
  assert.match(mapProblem({ prompt: { type: 31, text: [22, 3] }, reply: { type: 31, text: [22, 1] }, working: [8] }, movedSample())!, /does not find a prompt/);
  assert.equal(mapProblem('not a map', movedSample()), 'it is not a map of the expected shape');
  assert.equal(asAgySample({ reason: 'x' }), undefined);
});

test('agy\'s own notes: latest conversation per folder and the prompts it recorded', async () => {
  const notes = latestByFolder({ 'C:\\work\\example-project': ID1, '/elsewhere': '../../secrets', 'x': 3 });
  assert.deepEqual([...notes], [['c:/work/example-project', ID1]]);
  const typed = parseTypedPrompts([
    JSON.stringify({ display: 'Fix it', workspace: '/work/app', conversationId: ID1, timestamp: 5 }),
    JSON.stringify({ display: '/model', type: 'slash_command', conversationId: ID1 }),
    JSON.stringify({ display: 'bad id', conversationId: 'nope' }),
    'not json',
  ].join('\n'));
  assert.deepEqual(typed, [{ text: 'Fix it', at: 5, folder: '/work/app', conversation: ID1 }]);
  // Only the end of a long history is read, and its cut first line is dropped.
  const h = agyHomeDir();
  try {
    h.typed(Array.from({ length: 5000 }, (_, i) => ({ display: `prompt ${i}`, workspace: '/w', conversationId: ID1 })));
    const latest = await readTypedPrompts(h.home, 10_000);
    assert.equal(latest.at(-1)!.text, 'prompt 4999');
    assert.ok(latest.length > 10 && latest.length < 200, `${latest.length}`);
    assert.deepEqual(await readTypedPrompts(join(h.base, 'nobody')), []);
  } finally {
    h.cleanup();
  }
});

test('agy\'s models are grouped by model with their efforts, and Gemini 4 Argon is the app\'s default', () => {
  const listed = parseAgyModelList('Fetching available models...\ngemini-4-argon-medium\tGemini 4 Argon (Medium)\ngemini-4-argon-high\tGemini 4 Argon (High)\ngemini-4-argon-low\tGemini 4 Argon (Low)\n' +
    'gemini-3.8-flash-high\tGemini 3.8 Flash (High)\ngpt-oss-120b-medium\tGPT-OSS 120B (Medium)\n' +
    // A model of its own, whose "(Argon)" is no effort.
    'gemini-pro-orchestrator-g1-pro\tOrchestrator (Argon)\n');
  assert.deepEqual(groupAgyModels(listed), {
    models: [
      { id: 'gemini-4-argon', name: 'Gemini 4 Argon', efforts: ['low', 'medium', 'high'] },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', efforts: ['high'] },
      { id: 'gpt-oss-120b', name: 'GPT-OSS 120B', efforts: ['medium'] },
      { id: 'gemini-pro-orchestrator-g1-pro', name: 'Orchestrator (Argon)', efforts: [] },
    ],
    efforts: ['low', 'medium', 'high'],
    defaultModel: 'gemini-4-argon',
  });
  // Without Argon: agy's own default, named in its settings with or without an effort.
  const noArgon = listed.filter(m => !m.id.startsWith('gemini-4-argon'));
  assert.equal(groupAgyModels(noArgon, 'Gemini 3.8 Flash (High)').defaultModel, 'gemini-3.8-flash');
  assert.deepEqual(groupAgyModels([]), {});
});

test('agy saying it is signed out is known in the words of each version', () => {
  assert.equal(agySaysSignedOut('Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/…'), true);
  assert.equal(agySaysSignedOut('Fetching available models...\nError: Please sign in to view available models.'), true);
  assert.equal(agySaysSignedOut('Fetching available models...\ngemini-4-argon-medium\tGemini 4 Argon (Medium)'), false);
});

test('steps are read bounded in bytes too; a step too large to read is read empty', async () => {
  const h = agyHomeDir();
  try {
    const c = h.conversation(ID1);
    for (let i = 0; i < 5; i++) c.put(i, 14, 3, promptStep(`prompt ${i} ${'x'.repeat(20_000)}`));
    c.put(5, 15, 3, new Uint8Array(MAX_AGY_STEP_BYTES + 10).fill(7));
    const some = readAgySteps(c.path, 0, { maxBytes: 100_000 });
    assert.deepEqual([some.steps.map(s => s.idx), some.more], [[0, 1, 2], true]);
    const newest = readAgySteps(c.path, 0, { max: 2, newest: true });
    assert.deepEqual([newest.steps.map(s => s.idx), newest.more], [[4, 5], true]);
    assert.equal(newest.steps[1]!.payload.length, 0, 'the huge step is not read');
  } finally {
    h.cleanup();
  }
});

test('checking the map reads only the newest steps, and only prompts typed since then are expected', async () => {
  const h = agyHomeDir();
  const reports: AgySample[] = [];
  try {
    const c = h.conversation(ID1);
    for (let i = 0; i < 60; i += 2) {
      c.put(i, 14, 3, promptStep(`prompt ${i}`));
      c.put(i + 1, 15, 3, replyStep(`reply ${i}`));
    }
    const at = (idx: number) => (1_792_000_000 + idx) * 1000;
    // Typed long ago, in a step the check no longer reads: not expected to be found.
    h.typed([{ display: 'prompt 0', workspace: '/w', conversationId: ID1, timestamp: at(0) }]);
    const options = { onTrouble: (s: AgySample) => reports.push(s), typedPrompts: () => readTypedPrompts(h.home), checkEveryMs: 0, checkSteps: 10 };
    await new AgyTail(c.path, ID1, options).poll();
    assert.equal(reports.length, 0);
    // Typed within the steps it reads, and missing from them: reported.
    h.typed([{ display: 'prompt 0', workspace: '/w', conversationId: ID1, timestamp: at(0) }, { display: 'a prompt the map misses', workspace: '/w', conversationId: ID1, timestamp: at(55) }]);
    await new AgyTail(c.path, ID1, options).poll();
    assert.equal(reports.length, 1);
    assert.match(reports[0]!.reason, /does not find 1 of the 1 prompts/);
    assert.ok(reports[0]!.steps.length <= 10);
  } finally {
    h.cleanup();
  }
});
