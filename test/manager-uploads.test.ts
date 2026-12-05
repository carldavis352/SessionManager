// Pictures and files for AI sessions, the manager's part: saved on the session's device (in the
// folder chosen for the session or its device, inside what that device reported), pasted into the
// CLI's input line only when its screen asks nothing and only for paths the worker returned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceInfo, ManagerMessage } from '../src/shared/protocol/index.ts';
import { Store } from '../src/manager/store/index.ts';
import { device as baseDevice, makeHub, session, sid, worker } from './manager-helpers.ts';

const device = (over: Partial<DeviceInfo> = {}): DeviceInfo => baseDevice({
  roots: ['/home/alex/projects'], uploads: true, attachFiles: true,
  clis: [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'tmux', path: '/usr/bin/tmux' }], ...over,
});
const AI = sid(1);
const OFF = sid(2);
const TERM = sid(3);
const FOUND = sid(4);
const OTHER = sid(5);

/** Answers as a worker does: a saved file's path, a tmux terminal's text, ok for the rest. */
const answer = (m: ManagerMessage) =>
  m.type === 'file' ? { file: `/home/alex/Downloads/${m.name}` } : m.type === 'capture' ? { text: 'line one\nline two' } : undefined;

const bare = (m: ManagerMessage) => {
  const { requestId: _r, ...rest } = m as ManagerMessage & { requestId?: string };
  return rest;
};

test('pictures and files just added go in the CLI\'s input line, unless its screen asks something', async () => {
  const hub = makeHub();
  const w = worker(hub, answer);
  w.hello(device(), [session(), session({ id: OFF, status: 'stopped' }), session({ id: TERM, provider: 'tmux', providerSessionId: 'work', cwd: '' })]);
  const paths = [await hub.uploads.add(AI, { name: '20261016-150504-red.png', data: 'AAAA' }), await hub.uploads.add(AI, { name: '20261016-150504-notes.txt', data: 'AAAA', kind: 'file' })];
  assert.deepEqual(paths, ['/home/alex/Downloads/20261016-150504-red.png', '/home/alex/Downloads/20261016-150504-notes.txt']);
  w.received.length = 0;
  // Pasted, not sent: the next Enter sends it with what is typed.
  assert.deepEqual(hub.uploads.placeInInput(AI, { paths }), { placed: true });
  assert.deepEqual(w.received, [{ type: 'input', sessionId: AI, data: `\x1b[200~${paths.join(' ')} \x1b[201~` }]);
  // A screen asking for a key would take the paste as its answer: it waits for the next prompt.
  hub.workerMessage(w.link, { type: 'output', sessionId: AI, data: 'Do you want to proceed?\r\n❯ 1. Yes\r\n  2. Yes, and don\'t ask again\r\n  3. No (esc)\r\n' });
  assert.deepEqual(hub.uploads.placeInInput(AI, { paths }), { placed: false, why: 'It is waiting for an approval' });
  const offPath = await hub.uploads.add(OFF, { name: 'off.png', data: 'AAAA' });
  w.received.length = 0;
  assert.deepEqual(hub.uploads.placeInInput(OFF, { paths: [offPath] }), { placed: false, why: 'It is not running here now' });
  assert.equal(w.received.length, 0);
  assert.throws(() => hub.uploads.placeInInput(TERM, { paths }), /Only an AI session/);
  // Only what the worker saved for this very session: never another's, never a typed path.
  assert.throws(() => hub.uploads.placeInInput(AI, { paths: [offPath] }), /just given to this session/);
  assert.throws(() => hub.uploads.placeInInput(AI, { paths: ['/home/alex/.ssh/id_ed25519'] }), /just given to this session/);
  assert.throws(() => hub.uploads.placeInInput(AI, { paths: ['/a\r\nrm -rf ~'] }), /just given to this session/);
  assert.throws(() => hub.uploads.placeInInput(AI, {}), /list of up to 20 paths/);
  assert.throws(() => hub.uploads.placeInInput(AI, { paths: [] }), /list of up to 20 paths/);
  assert.throws(() => hub.uploads.placeInInput(AI, { paths: [7] }), /list of up to 20 paths/);
  assert.throws(() => hub.uploads.placeInInput(AI, { paths: Array(21).fill(paths[0]) }), /list of up to 20 paths/);
  assert.equal(w.received.length, 0);
  hub.close();
});

test('the manager passes a picture or file to the session\'s device and returns where it was saved', async () => {
  const hub = makeHub();
  const w = worker(hub, answer);
  w.hello(device(), [session(), session({ id: TERM, provider: 'tmux', providerSessionId: 'work', cwd: '' }), session({ id: FOUND, external: { match: 'exact' } })]);
  w.received.length = 0;
  assert.equal(await hub.uploads.add(AI, { name: 'shot.png', data: 'AAAA' }), '/home/alex/Downloads/shot.png');
  // A picture is asked for as before files could be, so an older worker still takes it.
  assert.deepEqual(bare(w.received[0]!), { type: 'file', sessionId: AI, name: 'shot.png', data: 'AAAA' });
  assert.equal(await hub.uploads.add(AI, { name: 'report.pdf', data: 'AAAA', kind: 'file' }), '/home/alex/Downloads/report.pdf');
  assert.deepEqual(bare(w.received[1]!), { type: 'file', sessionId: AI, name: 'report.pdf', data: 'AAAA', kind: 'file' });

  await assert.rejects(hub.uploads.add(TERM, { name: 'shot.png', data: 'AAAA' }), /only be given to an AI session/);
  await assert.rejects(hub.uploads.add(FOUND, { name: 'shot.png', data: 'AAAA' }), /started outside the app/);
  await assert.rejects(hub.uploads.add(AI, { name: 'shot.png', data: '' }), /needs a name and its data/);
  await assert.rejects(hub.uploads.add(AI, { name: 'shot.png', data: 'A'.repeat(20_500_001) }), /larger than 15 MB/);
  await assert.rejects(hub.uploads.add(AI, { name: 'big.bin', data: 'A'.repeat(28_000_000), kind: 'file' }), /larger than 20 MB/);
  await assert.rejects(hub.uploads.add(AI, { name: 'x', data: 'AAAA', kind: 'folder' }), /picture or file/);
  await assert.rejects(hub.uploads.add(sid(99), { name: 'x', data: 'AAAA' }), /Unknown session/);
  assert.equal(w.received.length, 2, 'refusals never reach the device');

  // Copying: a tmux terminal's text comes from the device; other sessions have none kept there.
  assert.equal(await hub.chat.terminalText(TERM, 500), 'line one\nline two');
  assert.deepEqual(bare(w.received[2]!), { type: 'capture', sessionId: TERM, lines: 500 });
  await assert.rejects(hub.chat.terminalText(AI), /Only a tmux terminal/);

  // A worker from before files takes pictures only; one from before pictures is not asked at all.
  hub.workerMessage(w.link, { type: 'device', device: device({ attachFiles: undefined }) });
  await assert.rejects(hub.uploads.add(AI, { name: 'report.pdf', data: 'AAAA', kind: 'file' }), /takes pictures only/);
  assert.equal(await hub.uploads.add(AI, { name: 'shot.png', data: 'AAAA' }), '/home/alex/Downloads/shot.png');
  hub.workerMessage(w.link, { type: 'device', device: device({ uploads: undefined }) });
  await assert.rejects(hub.uploads.add(AI, { name: 'shot.png', data: 'AAAA' }), /too old to take pictures/);
  // Offline: nothing to save it.
  hub.workerMessage(w.link, { type: 'device', device: device() });
  hub.workerClosed(w.link);
  await assert.rejects(hub.uploads.add(AI, { name: 'shot.png', data: 'AAAA' }), /offline/);
  hub.close();
});

test('the owner chooses the folder for a device and overrides it for a session; the manager sends it with each file', async () => {
  const store = new Store(':memory:');
  const hub = makeHub({}, store);
  const w = worker(hub, m => (m.type === 'file' ? { file: 'saved' } : undefined));
  const files = () => w.of('file').map(m => m.folder);
  // A worker from before cannot be told where.
  w.hello(device(), [session(), session({ id: OTHER }), session({ id: TERM, provider: 'tmux', providerSessionId: 'work', cwd: '' })]);
  assert.throws(() => hub.uploads.setDeviceFolder('dev-1', '/home/alex/Downloads/inbox'), /needs an update/);
  assert.throws(() => hub.uploads.setDeviceFolder('dev-9', '/home/alex/Downloads/inbox'), /Unknown device/);

  hub.workerMessage(w.link, { type: 'device', device: device({ uploadFolders: true, uploadFolder: '/home/alex/Downloads', browseFiles: true }) });
  await hub.uploads.add(AI, { name: 'a.png', data: 'AAAA' });
  assert.deepEqual(files(), [undefined], 'none chosen: the worker\'s own');

  // Only inside the folders the device reported: its approved folders or its uploads folder.
  for (const bad of ['inbox', '~/inbox', '/etc', '/home/alex', '/home/alex/.ssh', '/home/alex/projects/../.ssh', 'C:\\Users\\alex']) {
    assert.throws(() => hub.uploads.setDeviceFolder('dev-1', bad), /Choose a folder inside workstation's approved folders or its uploads folder/, bad);
  }
  assert.throws(() => hub.uploads.setDeviceFolder('dev-1', '/home/alex/projects/x\ny'), /not a folder/);
  assert.throws(() => hub.uploads.setDeviceFolder('dev-1', 42), /given as its path/);
  assert.equal(hub.uploads.setDeviceFolder('dev-1', ' /home/alex/Downloads/inbox '), '/home/alex/Downloads/inbox');
  assert.equal(hub.state().devices[0]!.uploadsTo, '/home/alex/Downloads/inbox');
  hub.uploads.setSessionFolder(OTHER, '/home/alex/projects/app/shots');
  assert.equal(hub.state().sessions.find(s => s.id === OTHER)!.uploadsTo, '/home/alex/projects/app/shots');
  assert.throws(() => hub.uploads.setSessionFolder(TERM, '/home/alex/projects'), /AI session/);
  assert.throws(() => hub.uploads.setSessionFolder(OTHER, '/tmp'), /Choose a folder inside/);
  await hub.uploads.add(AI, { name: 'b.png', data: 'AAAA' });
  await hub.uploads.add(OTHER, { name: 'c.png', data: 'AAAA' });
  assert.deepEqual(files(), [undefined, '/home/alex/Downloads/inbox', '/home/alex/projects/app/shots']);
  // The Explorer shows the device's chosen folder.
  await hub.devices.files('dev-1');
  assert.equal(w.of('browse')[0]!.uploads, '/home/alex/Downloads/inbox');

  // Both outlast a restart of the manager; emptied, each goes back to the one before it.
  hub.ctx.save();
  const again = makeHub({}, store);
  assert.equal(again.state().sessions.find(s => s.id === OTHER)!.uploadsTo, '/home/alex/projects/app/shots');
  assert.equal(again.state().devices[0]!.uploadsTo, '/home/alex/Downloads/inbox');
  again.close();
  hub.uploads.setSessionFolder(OTHER, '');
  hub.uploads.setDeviceFolder('dev-1', null);
  await hub.uploads.add(OTHER, { name: 'd.png', data: 'AAAA' });
  assert.equal(files().at(-1), undefined);
  assert.equal(hub.state().sessions.find(s => s.id === OTHER)!.uploadsTo, undefined);
  assert.equal(hub.state().devices[0]!.uploadsTo, undefined);

  // A Windows device takes its own paths, in any case, inside its own folders.
  hub.workerMessage(w.link, { type: 'device', device: device({ platform: 'win32', roots: ['C:\\Users\\alex\\projects'], uploadFolders: true }) });
  assert.equal(hub.uploads.setDeviceFolder('dev-1', 'c:\\users\\alex\\projects\\Shots'), 'c:\\users\\alex\\projects\\Shots');
  assert.throws(() => hub.uploads.setDeviceFolder('dev-1', 'D:\\Shots'), /Choose a folder inside/);
  assert.throws(() => hub.uploads.setDeviceFolder('dev-1', '/home/alex/projects'), /Choose a folder inside/);
  hub.close();
});
