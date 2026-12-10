// Skills that bring files (a skill folder imported as a zip): the zip read safely, the paths
// checked, the files kept with the skill (only the owner adds them), put in a session's own folder
// by its worker, and the session told where.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import type { DeviceInfo, ManagerMessage, SessionInfo, Skill } from '../src/shared/protocol/index.ts';
import { skillFileProblem } from '../src/shared/protocol/index.ts';
import { readZip } from '../src/manager/text/zip.ts';
import { filesHash, skillFromZip } from '../src/manager/hub/skillfiles.ts';
import { filesNote } from '../src/manager/text/skilltext.ts';
import { MARKER, dropSkillFiles, placeSkillFiles } from '../src/worker/files/skillfiles.ts';
import { device as baseDevice, sid, until, worker as fakeWorker } from './manager-helpers.ts';
import { startServer } from './manager-server-helpers.ts';

interface Entry {
  name: string;
  data?: string | Buffer;
  /** Stored rather than deflated. */
  store?: boolean;
  /** A Unix mode kept in the zip (a link: 0o120777). */
  mode?: number;
  flags?: number;
  /** Lie about the unpacked size. */
  claim?: number;
  crc?: number;
}

/** A zip as common tools write one, with what a test needs to get wrong on purpose. */
function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8');
    const packed = e.store || e.name.endsWith('/') ? data : deflateRawSync(data);
    const method = e.store || e.name.endsWith('/') ? 0 : 8;
    const crc = e.crc ?? crc32(data);
    const flags = (e.flags ?? 0) | 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(e.claim ?? data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(e.mode ? (3 << 8) | 20 : 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(e.claim ?? data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(e.mode ? (e.mode << 16) >>> 0 : 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const LIMITS = { files: 200, bytes: 8 * 1024 * 1024 };
const SKILL_MD = '---\nname: pdf-tools\ndescription: Fill and read PDF forms\n---\n\n# PDF forms\nRun scripts/fill.py with the form.';

test('a zip is read: files stored or deflated, folders left out', async () => {
  const files = await readZip(zip([{ name: 'a/' }, { name: 'a/b.txt', data: 'hello' }, { name: 'c.md', data: 'x'.repeat(5000), store: true }]), LIMITS);
  assert.deepEqual(files.map(f => [f.name, f.data.length]), [['a/b.txt', 5], ['c.md', 5000]]);
  assert.equal(files[0]!.data.toString(), 'hello');
  // As Windows PowerShell's Compress-Archive writes them: \ between folders.
  assert.deepEqual((await readZip(zip([{ name: 'tool\\scripts\\run.py', data: 'x' }]), LIMITS)).map(f => f.name), ['tool/scripts/run.py']);
});

test('a zip that lies, is damaged, encrypted, too big or holds a link is refused', async () => {
  const refused = (entries: Entry[], pattern: RegExp, limits = LIMITS) => assert.rejects(readZip(zip(entries), limits), pattern);
  await refused([{ name: 'link', data: '/etc/passwd', store: true, mode: 0o120777 }], /link or another special file/);
  await refused([{ name: 'secret.txt', data: 'x', flags: 1 }], /encrypted/);
  // Says it unpacks to little, but inflates to more: stopped while inflating.
  await refused([{ name: 'bomb.txt', data: 'a'.repeat(1_000_000), claim: 100 }], /damaged/);
  await refused([{ name: 'big.txt', data: 'a'.repeat(5000) }], /unpacks to more than/, { files: 10, bytes: 1000 });
  await refused([{ name: 'a.txt', data: 'x' }, { name: 'b.txt', data: 'y' }], /too many files/, { files: 1, bytes: 1000 });
  await refused([{ name: 'a.txt', data: 'abc', crc: 1 }], /damaged/);
  await refused([{ name: 'a.txt', data: 'x' }, { name: 'a.txt', data: 'y' }], /twice/);
  await assert.rejects(readZip(Buffer.from('not a zip at all, not even close to one'), LIMITS), /not a zip/);
  await assert.rejects(readZip(zip([{ name: 'a.txt', data: 'abc' }]).subarray(0, 40), LIMITS), /not a zip|damaged/);
});

test('a skill file path is relative, inside, and usable on every system', () => {
  for (const ok of ['SKILL.md', 'scripts/fill.py', 'refs/a b/c.md', '.hidden/x', 'é/ü.txt']) assert.equal(skillFileProblem(ok), undefined, ok);
  for (const bad of ['com¹.txt', 'a/LPT³', 'e\u0301.txt', '', '/etc/passwd', '../x', 'a/../b', 'a//b', './a', 'a\\b', 'C:/x', 'c:x', 'con.txt', 'a/aux', 'a/b.', 'a/b ', '-rf', 'a/\u202ex', 'a/\nb', 'a'.repeat(300), 'a/'.repeat(10) + 'b']) {
    assert.ok(skillFileProblem(bad), JSON.stringify(bad));
  }
});

test('a skill folder in a zip: its one top folder taken off, junk left out, SKILL.md required', async () => {
  const { files, skillMd } = await skillFromZip(zip([
    { name: 'pdf-tools/SKILL.md', data: SKILL_MD }, { name: 'pdf-tools/scripts/fill.py', data: 'print(1)' },
    { name: '__MACOSX/pdf-tools/._SKILL.md', data: 'junk' }, { name: 'pdf-tools/.DS_Store', data: 'junk' },
  ]));
  assert.deepEqual([...files.keys()].sort(), ['SKILL.md', 'scripts/fill.py']);
  assert.match(skillMd, /PDF forms/);
  await assert.rejects(skillFromZip(zip([{ name: 'readme.md', data: 'x' }])), /no SKILL\.md/);
  await assert.rejects(skillFromZip(zip([{ name: 'SKILL.md', data: 'x' }, { name: '../evil.sh', data: 'x' }])), /not a path inside/);
  await assert.rejects(skillFromZip(zip([{ name: 'SKILL.md', data: 'x' }, { name: 'a\\..\\..\\evil.sh', data: 'x' }])), /not a path inside/);
  await assert.rejects(skillFromZip(zip([{ name: 'SKILL.md', data: 'x' }, { name: 'A.txt', data: 'x' }, { name: 'a.txt', data: 'y' }])), /differing only in case/);
  await assert.rejects(skillFromZip(zip([{ name: 'SKILL.md', data: 'x' }, { name: 'a', data: 'x' }, { name: 'a/b', data: 'y' }])), /both a file and a folder/);
  await assert.rejects(skillFromZip(zip([{ name: 'SKILL.md', data: Buffer.from([0xff, 0xfe, 0x00]) }])), /not text/);
  await assert.rejects(skillFromZip(zip([{ name: 'SKILL.md', data: 'x' }, { name: '.skill-files', data: 'x' }])), /keeps for itself/);
  // The same files have the same hash, whatever order they were zipped in.
  const one = new Map([['a', Buffer.from('1')], ['b', Buffer.from('2')]]);
  const two = new Map([['b', Buffer.from('2')], ['a', Buffer.from('1')]]);
  assert.equal(filesHash(one), filesHash(two));
  assert.notEqual(filesHash(one), filesHash(new Map([['a', Buffer.from('1')], ['b', Buffer.from('3')]])));
});

const SESSION = '11111111-2222-4333-8444-555555555555';
const SKILL = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const HASH = 'a'.repeat(64);
const b64 = (text: string) => Buffer.from(text).toString('base64');
/** Files as the manager sends them, with their hash. */
const send = (files: Record<string, string>) => ({
  hash: filesHash(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)])),
  files: Object.entries(files).map(([path, text]) => ({ path, data: b64(text) })),
});

test('the worker puts a skill\'s files in the session\'s own hidden folder, once per version', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sm-skillfiles-'));
  try {
    const first = send({ 'SKILL.md': '# x', 'scripts/fill.py': 'print(1)' });
    const HASH = first.hash;
    assert.deepEqual(await placeSkillFiles(root, SESSION, SKILL, HASH), { missing: true });
    // Not what the hash says: nothing written.
    await assert.rejects(placeSkillFiles(root, SESSION, SKILL, HASH, send({ 'SKILL.md': '# changed' }).files), /did not arrive whole/);
    const placed = await placeSkillFiles(root, SESSION, SKILL, HASH, first.files);
    const folder = join(root, SESSION, '.skills', SKILL);
    assert.equal(placed.folder, folder);
    assert.equal(await readFile(join(folder, 'scripts', 'fill.py'), 'utf8'), 'print(1)');
    assert.equal(await readFile(join(folder, MARKER), 'utf8'), HASH);
    // There already: not asked for again.
    assert.deepEqual(await placeSkillFiles(root, SESSION, SKILL, HASH), { folder });
    // Another version replaces the old one whole.
    const next = send({ 'SKILL.md': '# y' });
    assert.deepEqual(await placeSkillFiles(root, SESSION, SKILL, next.hash), { missing: true });
    await placeSkillFiles(root, SESSION, SKILL, next.hash, next.files);
    await assert.rejects(stat(join(folder, 'scripts')));
    assert.deepEqual((await readdir(join(root, SESSION, '.skills'))).sort(), [SKILL]);

    // Checked again on the worker: nothing outside its folder, no odd ids.
    await assert.rejects(placeSkillFiles(root, SESSION, SKILL, 'c'.repeat(64), [{ path: '../../escape.txt', data: b64('x') }]), /not a path inside/);
    await assert.rejects(placeSkillFiles(root, SESSION, SKILL, 'c'.repeat(64), [{ path: MARKER, data: b64('x') }]), /cannot be one of/);
    await assert.rejects(placeSkillFiles(root, SESSION, SKILL, 'c'.repeat(64), [{ path: 'a', data: b64('x') }, { path: 'A/b', data: b64('y') }]), /both a file and a folder/);
    await assert.rejects(placeSkillFiles(root, '../evil', SKILL, HASH, []), /not a skill/);
    await assert.rejects(placeSkillFiles(root, SESSION, '../x', HASH, []), /not a skill/);
    await assert.rejects(placeSkillFiles(root, SESSION, SKILL, 'nothex', []), /not a skill/);
    assert.equal(await readFile(join(folder, 'SKILL.md'), 'utf8'), '# y');
    assert.deepEqual((await readdir(root)).sort(), [SESSION]);

    // A session that did not start: only its skills' files go, and its folder if nothing else is in it.
    const OTHER = '22222222-2222-4333-8444-555555555555';
    await placeSkillFiles(root, OTHER, SKILL, next.hash, next.files);
    await dropSkillFiles(root, OTHER);
    await assert.rejects(stat(join(root, OTHER)));
    const docs = join(root, SESSION);
    await (await import('node:fs/promises')).writeFile(join(docs, 'report.md'), 'kept');
    await dropSkillFiles(root, SESSION);
    assert.deepEqual(await readdir(docs), ['report.md']);
    await assert.rejects(dropSkillFiles(root, '../evil'), /not a session/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a session is told where a skill\'s files are, or that they could not be put there', () => {
  const skill = { id: SKILL, name: 'pdf', description: '', body: 'x', createdAt: '', updatedAt: '', files: { hash: HASH, paths: ['SKILL.md', 'scripts/fill.py'], bytes: 10 } } as Skill;
  assert.match(filesNote(skill, new Map([[SKILL, { folder: '/data/docs/s/.skills/k' }]])), /in this folder on this computer: \/data\/docs\/s\/\.skills\/k\n[\s\S]*- scripts\/fill\.py/);
  assert.match(filesNote(skill, new Map([[SKILL, { problem: 'the app on laptop needs an update' }]])), /could not be put on this computer: the app on laptop needs an update/);
  assert.equal(filesNote({ ...skill, files: undefined }, undefined), '');
});

const APP = '/home/alex/projects/app';

test('over the API: the owner imports a skill folder; sessions given it get its files first', async () => {
  const s = await startServer();
  let next = 0;
  const stored = new Map<string, string>();
  const info: DeviceInfo = { ...baseDevice({ id: 'host', name: 'workstation', hostname: 'workstation', platform: 'linux', clis: [{ provider: 'claude', path: '/usr/bin/claude' }] }), skillFiles: true };
  const w = fakeWorker(s.hub, (m: ManagerMessage) => {
    if (m.type === 'start') return { id: m.id ?? sid(++next), deviceId: 'host', provider: m.provider, cwd: m.cwd, status: 'running', createdAt: new Date().toISOString(), startedBy: m.startedBy } as SessionInfo;
    if (m.type === 'skillFiles') {
      const key = `${m.sessionId}/${m.skillId}`;
      if (m.files) stored.set(key, m.hash);
      return stored.get(key) === m.hash ? { skillFolder: `/data/docs/${m.sessionId}/.skills/${m.skillId}` } : { missing: true };
    }
    return undefined;
  });
  w.hello(info, []);
  try {
    const data = zip([{ name: 'pdf-tools/SKILL.md', data: SKILL_MD }, { name: 'pdf-tools/scripts/fill.py', data: 'print(1)' }]).toString('base64');
    const app = (await s.api('POST', '/api/access/tokens', { name: 'Helper app' })).json.token;
    assert.equal((await s.api('POST', '/api/skills/unpack', { data }, app)).status, 403);
    const unpacked = (await s.api('POST', '/api/skills/unpack', { data })).json;
    assert.equal(unpacked.name, 'pdf-tools');
    assert.equal(unpacked.description, 'Fill and read PDF forms');
    assert.deepEqual(unpacked.paths, ['SKILL.md', 'scripts/fill.py']);
    assert.match(unpacked.body, /^# PDF forms/);
    assert.equal((await s.api('POST', '/api/skills/unpack', { data: Buffer.from('nope').toString('base64') })).status, 400);

    // An app's token may write a skill, but not one with files.
    assert.equal((await s.api('POST', '/api/skills', { name: 'theirs', body: 'x', files: unpacked.files }, app)).status, 403);
    const made = (await s.api('POST', '/api/skills', { name: unpacked.name, description: unpacked.description, body: unpacked.body, files: unpacked.files })).json;
    assert.deepEqual(made.files.paths, ['SKILL.md', 'scripts/fill.py']);
    // An import is saved once.
    assert.equal((await s.api('POST', '/api/skills', { name: 'again', body: 'x', files: unpacked.files })).status, 409);
    assert.equal((await s.api('GET', '/api/work')).json.skills[0].files, 2);

    const started = (await s.api('POST', '/api/sessions', { deviceId: 'host', provider: 'claude', cwd: APP, prompt: 'Fill the form', skills: [made.id] })).json;
    const sent = w.of('skillFiles');
    assert.equal(sent.length, 2, 'asked, then sent');
    assert.equal(sent[0]!.files, undefined);
    assert.deepEqual(sent[1]!.files!.map(f => [f.path, Buffer.from(f.data, 'base64').toString()]), [['SKILL.md', SKILL_MD], ['scripts/fill.py', 'print(1)']]);
    const start = w.of('start').at(-1)!;
    assert.equal(start.id, sent[0]!.sessionId, 'started with the id its files were put under');
    assert.equal(started.id, start.id);
    assert.match(start.prompt!, new RegExp(`in this folder on this computer: /data/docs/${start.id}/\\.skills/${made.id}`));

    // Refused before anything is put on the device; refused after (too long a prompt): taken away again.
    const before = w.of('skillFiles').length;
    assert.equal((await s.api('POST', '/api/sessions', { deviceId: 'host', provider: 'claude', prompt: 'No folder', skills: [made.id] })).status, 400);
    assert.equal(w.of('skillFiles').length, before);
    assert.equal((await s.api('POST', '/api/sessions', { deviceId: 'host', provider: 'claude', cwd: APP, prompt: 'x'.repeat(100_000), skills: [made.id] })).status, 400);
    await until(() => w.of('skillFiles').at(-1)?.drop === true);
    const dropped = w.of('skillFiles').at(-1)!;
    assert.equal(dropped.sessionId, w.of('skillFiles').at(-2)!.sessionId);
    assert.ok(!w.of('start').some(m => m.id === dropped.sessionId));

    // A running session given it later: told in a prompt of its own, after its files are put.
    const plain = (await s.api('POST', '/api/sessions', { deviceId: 'host', provider: 'claude', cwd: APP, prompt: 'Hi' })).json;
    assert.equal(w.of('start').at(-1)!.id, undefined, 'no id is chosen for a session without files');
    assert.equal((await s.api('POST', `/api/sessions/${plain.id}/skills`, { add: [made.id] })).status, 200);
    assert.equal(w.of('skillFiles').at(-1)!.sessionId, plain.id);
    assert.match(w.of('prompt').at(-1)!.text, /\.skills\//);

    // The owner removes the files; sessions given it from then on are told nothing about any.
    const bare = (await s.api('PATCH', `/api/skills/${made.id}`, { files: null })).json;
    assert.equal(bare.files, undefined);
    const count = w.of('skillFiles').length;
    await s.api('POST', '/api/sessions', { deviceId: 'host', provider: 'claude', cwd: APP, prompt: 'Again', skills: [made.id] });
    assert.equal(w.of('skillFiles').length, count);
    assert.doesNotMatch(w.of('start').at(-1)!.prompt!, /comes with files/);
  } finally { await s.close(); }
});

test('a device whose app is too old for skill files: the session starts, and is told the files are missing', async () => {
  const s = await startServer();
  const w = fakeWorker(s.hub, (m: ManagerMessage) => m.type === 'start'
    ? { id: m.id ?? sid(1), deviceId: 'old', provider: m.provider, cwd: m.cwd, status: 'running', createdAt: new Date().toISOString(), startedBy: m.startedBy } as SessionInfo : undefined);
  w.hello(baseDevice({ id: 'old', name: 'laptop', hostname: 'laptop', platform: 'linux', clis: [{ provider: 'claude', path: '/usr/bin/claude' }] }), []);
  try {
    const data = zip([{ name: 'SKILL.md', data: SKILL_MD }, { name: 'x.txt', data: 'x' }]).toString('base64');
    const unpacked = (await s.api('POST', '/api/skills/unpack', { data })).json;
    const made = (await s.api('POST', '/api/skills', { name: 'pdf', body: unpacked.body, files: unpacked.files })).json;
    const started = await s.api('POST', '/api/sessions', { deviceId: 'old', provider: 'claude', cwd: APP, prompt: 'Go', skills: [made.id] });
    assert.equal(started.status, 201, started.text);
    assert.equal(w.of('skillFiles').length, 0);
    assert.match(w.of('start').at(-1)!.prompt!, /could not be put on this computer: the app on laptop needs an update/);
  } finally { await s.close(); }
});
