// What the worker tells the manager about its computer: its name, CLIs, approved folders and what
// it can do. Tailscale's view of it is asked for at most every few minutes.
import { arch, hostname, platform } from 'node:os';
import type { CliInfo, DeviceInfo } from '../shared/protocol/index.ts';
import { tailscaleStatus } from '../shared/tailscale.ts';
import type { TailscaleStatus } from '../shared/tailscale.ts';
import { cliHealth } from './health.ts';

export interface DeviceSource {
  deviceId: string;
  deviceName?: string;
  roots: string[];
  uploadFolder: string;
  sessionTools: boolean;
  clis: () => CliInfo[];
  /** Tailscale's view of this device (tests pass their own). */
  tailscale?: () => Promise<TailscaleStatus | undefined>;
}

const TAILSCALE_MS = 5 * 60_000;

/** Builds DeviceInfo; Tailscale is asked again after TAILSCALE_MS, or sooner while it has not answered. */
export function deviceInfoBuilder(source: DeviceSource): () => Promise<DeviceInfo> {
  let self: TailscaleStatus['self'];
  let askedAt = 0;
  return async () => {
    if (!self || Date.now() - askedAt > TAILSCALE_MS) {
      askedAt = Date.now();
      self = (await (source.tailscale ?? tailscaleStatus)().catch(() => undefined))?.self ?? self;
    }
    return {
      id: source.deviceId,
      name: source.deviceName ?? self?.name ?? hostname().toLowerCase(),
      hostname: hostname(),
      platform: platform(),
      arch: arch(),
      ...(self?.ip ? { tailscaleIp: self.ip } : {}),
      // Each CLI with what it last said about itself (version, updates, sign-in).
      clis: source.clis().map(c => {
        const health = cliHealth(c.provider);
        return health ? { ...c, health } : c;
      }),
      roots: source.roots,
      browse: true,
      uploads: true,
      addDirs: true,
      chooseModel: true,
      attachFiles: true,
      uploadFolder: source.uploadFolder,
      uploadFolders: true,
      browseFiles: true,
      docs: true,
      toolSteps: true,
      forks: true,
      fullChat: true,
      subagents: true,
      cliHealth: true,
      // Repositories (repos, commits, sync, branches, GitHub health) come in a later version.
      ...(source.sessionTools ? { sessionTools: true } : {}),
    };
  };
}
