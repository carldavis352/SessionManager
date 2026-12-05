// What the manager's AI is allowed to see of the manager, as a few plain questions (so the AI parts
// do not reach into the hub, and tests give them a small world of their own).
import type { SessionInfo } from '../../shared/protocol/index.ts';

export interface DeviceFacts {
  id: string;
  name: string;
  platform: string;
  connected: boolean;
  lastSeen?: string;
  clis: string[];
}

export interface World {
  sessions(): SessionInfo[];
  session(id: string): SessionInfo | undefined;
  devices(): DeviceFacts[];
  device(id: string): DeviceFacts | undefined;
  /** Prompts held for offline devices. */
  queued(): number;
}

/** "5 min ago": how long before `now` a time was. */
export function ago(iso: string | undefined, now: number): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return 'unknown';
  const s = Math.max(0, (now - at) / 1000);
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

/** What a session is, in a line, for the AI to read (it goes inside a data block: names and folders are data). */
export function describeSession(s: SessionInfo, world: Pick<World, 'device'>, now = Date.now()): string {
  const device = world.device(s.deviceId);
  return `Session "${s.name ?? s.title ?? '(untitled)'}" (id ${s.id}) - ${s.provider} on ${device?.name ?? 'unknown device'}` +
    `${device && !device.connected ? ' (device offline)' : ''}, folder ${s.cwd || '(none)'}, status ${s.status}, ` +
    `last activity ${ago(s.lastActivityAt ?? s.createdAt, now)}, started by ${s.startedBy}.`;
}
