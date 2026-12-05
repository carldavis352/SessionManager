// What a manager message can make the worker write, list or read: only inside the approved folders,
// the device's own uploads folder, and conversations this worker reported. Network and device paths
// are refused as text, before any file call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkerMessage } from '../src/shared/protocol/index.ts';
import { listFolders } from '../src/worker/files/folders.ts';
import { approvedFolder, isLocalPath } from '../src/worker/files/roots.ts';
import { chosenFolder, confinedUploads, saveUpload } from '../src/worker/files/uploads.ts';
import { createHandler } from '../src/worker/handlers.ts';
import { ReportedTranscripts } from '../src/worker/reported.ts';

const REMOTE = ['\\\\server\\share\\x', '//server/share/x', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', '\\??\\C:\\x', 'a\0b'];

function places() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-confine-')));
  const home = join(base, 'home');
  const root = join(base, 'projects');
  const uploads = join(home, 'Downloads');
  for (const dir of [join(root, 'app', '.git'), join(home, 'Startup'), uploads]) mkdirSync(dir, { recursive: true });
  return { base, home, root, uploads, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test('network and device paths are refused as text, before any file call', async () => {
  for (const p of REMOTE) {
    assert.equal(isLocalPath(p), false, p);
    await assert.rejects(approvedFolder(['/'], p), /on this device/, p);
    await assert.rejects(listFolders(['/'], p), /on this device/, p);
  }
  assert.throws(() => chosenFolder('\\\\server\\share\\inbox', '/home/alex'), /on this device|Not a whole path/);
  assert.equal(isLocalPath(join(tmpdir(), 'x')), true);
});

test('uploads go only to the device\'s uploads folder or an approved folder, never .git or elsewhere', async () => {
  const f = places();
  const where = { home: f.home, uploads: f.uploads, roots: [f.root] };
  try {
    assert.equal(await confinedUploads(join(f.uploads, 'new', 'deeper'), where), join(f.uploads, 'new', 'deeper'));
    assert.equal(await confinedUploads('~/Downloads/shots', where), join(f.uploads, 'shots'));
    assert.equal(await confinedUploads(join(f.root, 'app', 'inbox'), where), join(f.root, 'app', 'inbox'));
    const refused = [
      join(f.home, 'Startup'), f.home, '~', join(f.root, 'app', '.git', 'hooks'), join(f.root, '..', 'home', 'Startup'),
      join(f.base, 'not-yet', 'made'), ...REMOTE,
    ];
    for (const folder of refused) await assert.rejects(confinedUploads(folder, where), /uploads folder or in an approved folder|on this device|Not a whole path/, folder);
    // A link inside an approved folder that leads out of it is not a way out.
    symlinkSync(join(f.home, 'Startup'), join(f.root, 'app', 'out'), 'junction');
    await assert.rejects(confinedUploads(join(f.root, 'app', 'out'), where), /approved folder/);
    await assert.rejects(confinedUploads(join(f.root, 'app', 'out', 'more'), where), /approved folder/);
    assert.equal(existsSync(join(f.base, 'not-yet')), false, 'nothing is made for a refused folder');
  } finally { f.cleanup(); }
});

test('shortcuts and links are never saved as files', async () => {
  const f = places();
  try {
    for (const name of ['run.lnk', 'site.URL', 'app.desktop', 'x.scf', 'x.lnk.', 'x.library-ms']) {
      await assert.rejects(saveUpload(f.uploads, name, Buffer.from('[InternetShortcut]'), 'file'), /Shortcuts and links/, name);
    }
    assert.deepEqual(readdirSync(f.uploads), []);
  } finally { f.cleanup(); }
});

/** Waits (a few seconds at most, however busy the machine is) until each of these requests has its reply. */
async function repliedTo(sent: WorkerMessage[], ids: string[]): Promise<void> {
  const done = () => ids.every(id => sent.some(m => m.type === 'reply' && m.requestId === id));
  for (let i = 0; i < 250 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 20));
}

test('a file request names a folder the worker may write in, or nothing is saved', async () => {
  const f = places();
  const sent: WorkerMessage[] = [];
  const saved: unknown[] = [];
  const sessions: any = { addUpload: async (...args: unknown[]) => { saved.push(args); return 'x'; } };
  const handle = createHandler({
    home: f.home, roots: [f.root], uploadFolder: f.uploads, sessionTools: false, sessions, tools: {} as any,
    clis: () => [], send: m => sent.push(m), checkNow: async () => {}, log: () => {},
  });
  try {
    handle({ type: 'file', requestId: 'r1', sessionId: 's-1', name: 'run.cmd', data: 'QQ==', kind: 'file', folder: join(f.home, 'Startup') });
    handle({ type: 'file', requestId: 'r2', sessionId: 's-1', name: 'a.png', data: 'QQ==', folder: join(f.root, 'app') });
    await repliedTo(sent, ['r1', 'r2']);
    const replies = sent.filter(m => m.type === 'reply') as any[];
    assert.match(replies.find(r => r.requestId === 'r1').error, /approved folder/);
    assert.equal(replies.find(r => r.requestId === 'r2').ok, true);
    assert.deepEqual(saved.map(a => (a as unknown[])[4]), [join(f.root, 'app')]);

    // The Explorer lists only the approved folders and the uploads folder, whatever folder is named.
    for (const uploads of ['/', 'C:\\', f.home, join(f.home, 'Startup')]) {
      handle({ type: 'browse', requestId: `b-${uploads}`, uploads, hidden: true });
    }
    await repliedTo(sent, ['/', 'C:\\', f.home, join(f.home, 'Startup')].map(u => `b-${u}`));
    for (const r of sent.filter(m => m.type === 'reply' && m.requestId.startsWith('b-')) as any[]) {
      assert.deepEqual(r.browse.entries.map((e: { path: string }) => e.path), [f.root, f.uploads], r.requestId);
    }
  } finally { f.cleanup(); }
});

test('a conversation named by path is read only when this worker reported it', async () => {
  const f = places();
  const sent: WorkerMessage[] = [];
  const reported = new ReportedTranscripts();
  const sessions: any = { wholeChat: async () => undefined };
  const handle = createHandler({
    home: f.home, roots: [f.root], uploadFolder: f.uploads, sessionTools: false, sessions, tools: {} as any, reported,
    clis: () => [], send: m => sent.push(m), checkNow: async () => {}, log: () => {},
  });
  const dir = join(f.home, '.claude', 'projects', 'app');
  mkdirSync(dir, { recursive: true });
  const mine = join(dir, '11111111-1111-4111-8111-111111111111.jsonl');
  const other = join(dir, '22222222-2222-4222-8222-222222222222.jsonl');
  const line = JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hello' }, timestamp: '2026-12-04T09:00:00Z' });
  writeFileSync(mine, `${line}\n`);
  writeFileSync(other, `${line}\n`);
  reported.note({ type: 'session', session: { id: 's-1', deviceId: 'd', provider: 'claude', cwd: f.root, status: 'exited', createdAt: 'x', startedBy: 't', transcriptPath: mine } });
  try {
    handle({ type: 'chat', requestId: 'c1', sessionId: 's-1', provider: 'claude', transcriptPath: mine });
    handle({ type: 'chat', requestId: 'c2', sessionId: 's-2', provider: 'claude', transcriptPath: other });
    handle({ type: 'subagents', requestId: 'c3', provider: 'claude', transcriptPath: other });
    handle({ type: 'subagents', requestId: 'c4', provider: 'claude', transcriptPath: mine });
    await repliedTo(sent, ['c1', 'c2', 'c3', 'c4']);
    const replies = Object.fromEntries((sent.filter(m => m.type === 'reply') as any[]).map(r => [r.requestId, r]));
    assert.equal(replies.c1.chat[0].text, 'hello');
    assert.match(replies.c2.error, /not one this device has reported/);
    assert.match(replies.c3.error, /not one this device has reported/);
    assert.deepEqual(replies.c4.subagents, []);
  } finally { f.cleanup(); }
});

test('the reported conversations are bounded, the oldest let go first', () => {
  const reported = new ReportedTranscripts(2);
  for (const p of ['/a.jsonl', '/b.jsonl', '/c.jsonl']) reported.add(p);
  assert.deepEqual(['/a.jsonl', '/b.jsonl', '/c.jsonl'].map(p => reported.has(p)), [false, true, true]);
});
