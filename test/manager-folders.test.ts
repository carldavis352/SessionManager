// Folders and files on a device, the manager's part: it asks the device's worker (which keeps to its
// approved folders), and says so when the device's app is too old to answer, before asking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ManagerMessage } from '../src/shared/protocol/index.ts';
import { device, makeHub, worker } from './manager-helpers.ts';
import { startServer, socketWorker } from './manager-server-helpers.ts';

const plain = device({ clis: [{ provider: 'claude', path: '/usr/bin/claude' }] });
const bare = (m: ManagerMessage | undefined) => {
  const { requestId: _r, ...rest } = m as ManagerMessage & { requestId?: string };
  return JSON.parse(JSON.stringify(rest)) as object; // as it goes over the socket
};

test('the manager asks the device for its files, and says so when its app is too old', async () => {
  const listing = { path: '/home/alex/projects', entries: [{ path: '/home/alex/projects/a.txt', name: 'a.txt', size: 3 }] };
  const hub = makeHub();
  const w = worker(hub, m => (m.type === 'browse' ? { browse: listing } : undefined));
  w.hello({ ...plain, browseFiles: true });
  assert.deepEqual(await hub.devices.files('dev-1', '/home/alex/projects', ' a ', true), listing);
  assert.deepEqual(bare(w.received.at(-1)), { type: 'browse', path: '/home/alex/projects', query: 'a', hidden: true });
  // No path and no search: the places to look, as the worker has them.
  await hub.devices.files('dev-1');
  assert.deepEqual(bare(w.received.at(-1)), { type: 'browse' });
  await assert.rejects(hub.devices.files('dev-1', 'x'.repeat(4097)), /path is too long/);
  await assert.rejects(hub.devices.files('dev-1', '/home/alex/projects', 'q'.repeat(201)), /Search is too long/);
  await assert.rejects(hub.devices.files('dev-1', '/home/alex/\0projects'), /path is too long/);
  const asked = w.received.length;
  hub.workerMessage(w.link, { type: 'device', device: plain });
  await assert.rejects(hub.devices.files('dev-1'), /too old to list its files/);
  assert.equal(w.received.length, asked);
  hub.close();
});

test('the manager asks the device for its folders, and says so when its app is too old', async () => {
  const listing = { path: '/home/alex/projects', folders: [{ path: '/home/alex/projects/app', name: 'app' }] };
  const hub = makeHub();
  const w = worker(hub, m => (m.type === 'folders' ? { folders: listing } : undefined));
  w.hello({ ...plain, browse: true });
  assert.deepEqual(await hub.devices.folders('dev-1', '/home/alex/projects', ' app '), listing);
  assert.deepEqual(bare(w.received.at(-1)), { type: 'folders', path: '/home/alex/projects', query: 'app' });
  await assert.rejects(hub.devices.folders('nope'), /Unknown device/);

  // A worker from before the picker never answers this request, so it is not sent.
  const asked = w.received.length;
  hub.workerMessage(w.link, { type: 'device', device: plain });
  await assert.rejects(hub.devices.folders('dev-1'), /too old to list its folders/);
  assert.equal(w.received.length, asked);
  hub.workerClosed(w.link);
  await assert.rejects(hub.devices.folders('dev-1'), /workstation is offline/);
  hub.close();
});

test('folders and files are asked for over the API by any signed-in caller, with the device\'s answer', async () => {
  const s = await startServer();
  const listing = { path: '/home/alex/projects', folders: [{ path: '/home/alex/projects/app', name: 'app' }] };
  const w = await socketWorker(s.port, { ...plain, browse: true, browseFiles: true }, [], m =>
    m.type === 'folders' ? { folders: listing } : m.type === 'browse' ? { browse: { entries: [] } } : undefined);
  try {
    const app = (await s.api('POST', '/api/access/tokens', { name: 'Helper app' })).json.token;
    const folders = await s.api('GET', '/api/devices/dev-1/folders?path=%2Fhome%2Falex%2Fprojects&q=app', undefined, app);
    assert.equal(folders.status, 200);
    assert.deepEqual(folders.json, listing);
    assert.deepEqual(bare(w.received.find(m => m.type === 'folders')), { type: 'folders', path: '/home/alex/projects', query: 'app' });
    const files = await s.api('GET', '/api/devices/dev-1/files?hidden=1');
    assert.deepEqual(files.json, { entries: [] });
    assert.deepEqual(bare(w.received.find(m => m.type === 'browse')), { type: 'browse', hidden: true });
    assert.equal((await s.api('GET', '/api/devices/dev-9/folders')).status, 404);
  } finally { w.close(); await s.close(); }
});
