// A worker that says its device's details changed (a new address, a CLI installed): the pages see
// them, without anything being resumed or delivered again as on a reconnect.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { device, makeHub, session, sid, worker } from './manager-helpers.ts';

test('updated device details refresh the dashboard without re-running recovery', async () => {
  const hub = makeHub({ requestTimeoutMs: 50 });
  const w = worker(hub);
  const kitchen = device({ id: 'd1', name: 'pi-kitchen', hostname: 'pi-kitchen', arch: 'arm64', clis: [], roots: ['/home/alex/projects'] });
  w.hello({ ...kitchen, name: 'pi-kitchen-hostname' }, [session({ id: sid(1), deviceId: 'd1', status: 'interrupted' })]);
  const afterHello = w.received.length;
  assert.deepEqual(w.received.map(m => m.type), ['resume'], 'resumed once, on hello');
  hub.workerMessage(w.link, { type: 'device', device: { ...kitchen, tailscaleIp: '100.64.0.12' } });
  hub.workerMessage(w.link, { type: 'device', device: { ...kitchen, id: 'someone-else', name: 'spoof' } });
  assert.equal(w.received.length, afterHello, 'no second resume');
  assert.equal(hub.state().devices[0]!.name, 'pi-kitchen');
  assert.equal(hub.state().devices[0]!.tailscaleIp, '100.64.0.12');
  assert.equal(hub.state().devices.length, 1);
  hub.close();
});
