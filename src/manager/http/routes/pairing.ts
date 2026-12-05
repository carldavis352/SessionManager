// Pairing codes for a new computer (Access → Computers → Add a computer, or `session-manager manager
// pair` on the manager's machine): the owner's alone. The code is in the answer that makes it and
// nowhere after; the list says only what each is for and when it runs out. A code with a deviceId
// re-pairs that one known computer; any other code joins only a computer new to the manager.
import { DEFAULT_PAIRING_MINUTES, MAX_PAIRING_MINUTES } from '../../../shared/pairing.ts';
import { readAppVersion } from '../../../shared/version.ts';
import { HubError } from '../../hub/errors.ts';
import type { Router } from '../router.ts';

const SMALL = 4 * 1024;

export function pairingRoutes(router: Router): void {
  router.get('/api/access/pairing', r => ({ codes: r.hub.pairing.list() }), { scope: 'owner' });

  router.post('/api/access/pairing', async r => {
    const { name, minutes, deviceId } = await r.body(SMALL);
    if (minutes !== undefined && (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_PAIRING_MINUTES)) {
      throw new HubError(`"minutes" must be a whole number from 1 to ${MAX_PAIRING_MINUTES}`);
    }
    // Re-pairing: a code for one computer the manager knows (its token lost or taken back), and no other.
    if (deviceId !== undefined && (typeof deviceId !== 'string' || !(r.hub.ctx.devices.has(deviceId) || r.hub.ctx.deviceTokens.enrolled(deviceId)))) {
      throw new HubError('No computer by that id is known here', 404);
    }
    try {
      const made = r.hub.pairing.create({ name, minutes: (minutes as number | undefined) ?? DEFAULT_PAIRING_MINUTES, ...(deviceId !== undefined ? { deviceId } : {}) });
      // This manager's release version, so the commands the dashboard shows install that same version.
      return { ...made, version: readAppVersion() };
    } catch (e) {
      throw new HubError((e as Error).message);
    }
  }, { scope: 'owner', status: 201 });

  router.delete('/api/access/pairing/:id', r => {
    if (!r.hub.pairing.cancel(r.params[0]!)) throw new HubError('No such code', 404);
    return { ok: true };
  }, { scope: 'owner' });
}
