// Each device's own worker token. A worker first connects with the shared enrollment token from
// manager.json; on its first hello the manager gives its device a token of its own (`enrolled`)
// and from then on only that token connects as that device: the shared token cannot take over an
// enrolled device. Only a hash of each token is kept. The owner sees them under Access
// ("Computers") and can take one back, after which that device enrolls again with the shared
// token. Pairing codes (a later version) will replace the shared enrollment token.
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../store/db.ts';

/** How often a token's last use is written down at most. */
const NOTE_USE_MS = 5 * 60_000;

const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

export interface DeviceCredential {
  deviceId: string;
  createdAt: string;
  lastUsedAt?: string;
}

export class DeviceTokens {
  private db: Db;
  private noted = new Map<string, number>();

  constructor(db: Db) {
    this.db = db;
  }

  enrolled(deviceId: string): boolean {
    return !!this.db.get('SELECT 1 FROM device_tokens WHERE device_id = ?', deviceId);
  }

  /** A new token for a device (in place of any it had). Shown to its worker once; only its hash is kept. */
  issue(deviceId: string): string {
    const token = `smd_${randomBytes(32).toString('base64url')}`;
    this.db.run(`INSERT INTO device_tokens (device_id, hash, created_at) VALUES (?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET hash = excluded.hash, created_at = excluded.created_at, last_used_at = NULL`,
    deviceId, hashOf(token), new Date().toISOString());
    return token;
  }

  /** The device a token is for, if it is one of these. */
  verify(token: string): string | undefined {
    if (!token.startsWith('smd_') || token.length > 200) return undefined;
    const row = this.db.get('SELECT device_id FROM device_tokens WHERE hash = ?', hashOf(token));
    if (!row) return undefined;
    const deviceId = String(row.device_id);
    const now = Date.now();
    if (now - (this.noted.get(deviceId) ?? 0) >= NOTE_USE_MS) {
      this.noted.set(deviceId, now);
      this.db.run('UPDATE device_tokens SET last_used_at = ? WHERE device_id = ?', new Date(now).toISOString(), deviceId);
    }
    return deviceId;
  }

  list(): DeviceCredential[] {
    return this.db.all('SELECT device_id, created_at, last_used_at FROM device_tokens ORDER BY created_at').map(r => ({
      deviceId: String(r.device_id), createdAt: String(r.created_at), ...(r.last_used_at ? { lastUsedAt: String(r.last_used_at) } : {}),
    }));
  }

  revoke(deviceId: string): boolean {
    this.noted.delete(deviceId);
    return this.db.run('DELETE FROM device_tokens WHERE device_id = ?', deviceId).changes > 0;
  }
}
