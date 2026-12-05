// A file open in a page that changes on its device: the worker says so, and the manager passes it on
// to every page, with the device it happened on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkerLink } from '../src/manager/hub/index.ts';
import { browser, device, makeHub, until } from './manager-helpers.ts';
import { signIn, socketPage, socketWorker, startServer } from './manager-server-helpers.ts';

test('the manager passes a change on to the pages, with the device it happened on', () => {
  const hub = makeHub();
  const w: WorkerLink = { send: () => {}, close: () => {} };
  const stranger: WorkerLink = { send: () => {}, close: () => {} };
  const page = browser();
  hub.addBrowser(page.link);
  // Nothing is taken from a worker that has not said who it is.
  hub.workerMessage(stranger, { type: 'fileChanged', path: '/home/alex/projects/api', file: 'src/main.ts' });
  assert.deepEqual(page.of('fileChanged'), []);
  hub.workerMessage(w, { type: 'hello', device: device(), sessions: [] });
  hub.workerMessage(w, { type: 'fileChanged', path: '/home/alex/projects/api', file: 'src/main.ts' });
  assert.deepEqual(page.of('fileChanged'), [{ type: 'fileChanged', deviceId: 'dev-1', path: '/home/alex/projects/api', file: 'src/main.ts' }]);
  // A page out of sight is not told.
  hub.browserMessage(page.link, { type: 'away', away: true });
  hub.workerMessage(w, { type: 'fileChanged', path: '/home/alex/projects/api', file: 'src/other.ts' });
  assert.equal(page.of('fileChanged').length, 1);
  hub.close();
});

test('a change that is not shaped as one is refused at the socket, and the next one still goes through', async () => {
  const s = await startServer();
  try {
    const w = await socketWorker(s.port);
    await until(() => s.hub.state().devices.some(d => d.connected));
    const page = await socketPage(s.port, { cookie: await signIn(s.base), origin: s.base });
    const changes = () => page.messages.filter(m => m.type === 'fileChanged');
    w.ws.send(JSON.stringify({ type: 'fileChanged', path: 7, file: 'src/main.ts' }));
    w.send({ type: 'fileChanged', path: '/home/alex/projects/api', file: 'src/main.ts' });
    await until(() => changes().length > 0);
    assert.deepEqual(changes(), [{ type: 'fileChanged', deviceId: 'dev-1', path: '/home/alex/projects/api', file: 'src/main.ts' }]);
    page.close();
    w.close();
  } finally {
    await s.close();
  }
});
