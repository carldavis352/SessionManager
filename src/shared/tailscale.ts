// The tailnet as the local tailscaled sees it (`tailscale status --json`).
import { execFile } from 'node:child_process';
import type { TailnetDevice } from './protocol/index.ts';

export interface TailscaleStatus {
  self?: TailnetDevice;
  devices: TailnetDevice[];
}

function toDevice(node: any, users: Record<string, any>, self: boolean): TailnetDevice {
  const lastSeen = typeof node?.LastSeen === 'string' && !node.LastSeen.startsWith('0001') ? node.LastSeen : undefined;
  const dnsName = typeof node?.DNSName === 'string' && node.DNSName ? node.DNSName.replace(/\.$/, '') : undefined;
  const hostName = typeof node?.HostName === 'string' && node.HostName ? node.HostName : undefined;
  const owner = users[String(node?.UserID)]?.LoginName;
  return {
    // The MagicDNS label is what `tailscale status` and the admin console show.
    name: dnsName?.split('.')[0] ?? hostName ?? 'unknown',
    dnsName,
    ip: Array.isArray(node?.TailscaleIPs) ? node.TailscaleIPs.find((ip: unknown) => typeof ip === 'string' && ip.includes('.')) : undefined,
    os: typeof node?.OS === 'string' ? node.OS : '',
    online: self || !!node?.Online,
    lastSeen,
    owner: typeof owner === 'string' ? owner : undefined,
    self,
  };
}

export function parseTailscaleStatus(json: any): TailscaleStatus {
  const users = json?.User && typeof json.User === 'object' ? json.User : {};
  const self = json?.Self ? toDevice(json.Self, users, true) : undefined;
  const peers = Object.values(json?.Peer ?? {}).map(p => toDevice(p, users, false));
  // DNS names are unique in the tailnet; HostName is only a hint.
  const devices = [...(self ? [self] : []), ...peers].sort((a, b) => a.name.localeCompare(b.name));
  return { self, devices };
}

/** Matches a MagicDNS name ("host.tailnet.ts.net") or short name ("host") to a tailnet IPv4 address. */
export function findTailnetIp(status: TailscaleStatus, hostname: string): string | undefined {
  const wanted = hostname.toLowerCase().replace(/\.$/, '');
  return status.devices.find(d => d.ip && (d.dnsName?.toLowerCase() === wanted || d.name.toLowerCase() === wanted))?.ip;
}

/** Reads the local tailscaled state. Resolves undefined when Tailscale is absent or down. */
export function tailscaleStatus(command = 'tailscale'): Promise<TailscaleStatus | undefined> {
  return new Promise(resolve => {
    execFile(command, ['status', '--json'], { timeout: 10_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(undefined);
      try { resolve(parseTailscaleStatus(JSON.parse(stdout))); } catch { resolve(undefined); }
    });
  });
}
