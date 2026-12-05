// This device's own token for the manager, given when it first connected with the shared
// enrollment token (`enrolled`). Kept in a folder of the data folder that only this account can
// read (0600 / 0700, and on Windows an ACL for this account alone), and used for every connect
// after. Pairing codes will replace the shared enrollment token in a later version.
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ensurePrivateDir, writeFileAtomic } from '../shared/files.ts';
import { restrictToUser } from './sessiontools.ts';

export class DeviceToken {
  private dir: string;
  private file: string;
  private token?: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'device');
    this.file = join(this.dir, 'token');
  }

  async load(): Promise<string | undefined> {
    this.token = (await readFile(this.file, 'utf8').catch(() => '')).trim() || undefined;
    return this.token;
  }

  get current(): string | undefined {
    return this.token;
  }

  async clear(): Promise<void> {
    this.token = undefined;
    await rm(this.file, { force: true });
  }

  async save(token: string, platform = process.platform): Promise<void> {
    await ensurePrivateDir(this.dir, platform);
    if (platform === 'win32') await restrictToUser(this.dir);
    await writeFileAtomic(this.file, `${token}\n`, 0o600);
    this.token = token;
  }
}
