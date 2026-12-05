// Pairing codes for a new computer (Access → Computers → Add a computer, or `session-manager manager
// pair` on the manager's machine): the owner's alone. The code is in the answer that makes it and
// nowhere after; the list says only what each is for and when it runs out.
import { DEFAULT_PAIRING_MINUTES, MAX_PAIRING_MINUTES } from '../../../shared/pairing.ts';
import { HubError } from '../../hub/errors.ts';
import type { Router } from '../router.ts';

const SMALL = 4 * 1024;

export function pairingRoutes(router: Router): void {
  router.get('/api/access/pairing', r => ({ codes: r.hub.pairing.list() }), { scope: 'owner' });

  router.post('/api/access/pairing', async r => {
    const { name, minutes } = await r.body(SMALL);
    if (minutes !== undefined && (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_PAIRING_MINUTES)) {
      throw new HubError(`"minutes" must be a whole number from 1 to ${MAX_PAIRING_MINUTES}`);
    }
    try {
      return r.hub.pairing.create({ name, minutes: (minutes as number | undefined) ?? DEFAULT_PAIRING_MINUTES });
    } catch (e) {
      throw new HubError((e as Error).message);
    }
  }, { scope: 'owner', status: 201 });

  router.delete('/api/access/pairing/:id', r => {
    if (!r.hub.pairing.cancel(r.params[0]!)) throw new HubError('No such code', 404);
    return { ok: true };
  }, { scope: 'owner' });
}
