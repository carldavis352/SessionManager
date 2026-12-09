// Claude Code's Remote Control: a Claude session the owner can also follow and answer at
// claude.ai/code and in the Claude app, listed there under the name the owner gave it. The owner
// chooses for each device whether its Claude sessions start with it; whoever starts a session (the
// page, the session tools, the overseer) can say otherwise for that one. A session keeps it on every
// resume, each time under its name as it is then. Turning it on or off for a session that runs is the
// owner's (routes/sessions.ts).
import type { ProviderName, RemoteControl, SessionInfo } from '../../shared/protocol/index.ts';
import { MAX_REMOTE_NAME, isRemoteName } from '../../shared/protocol/index.ts';
import type { HubContext } from './context.ts';
import { HubError } from './errors.ts';

const SETTING = 'remoteControlDevices';

/** A session's name as Remote Control is given it: one it can take, else none (Claude names it). */
export function remoteNamed(name: string | undefined): RemoteControl {
  const clean = name?.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^-+\s*/, '').slice(0, MAX_REMOTE_NAME).trim();
  return clean && isRemoteName(clean) ? { name: clean } : {};
}

/** Remote Control asked for: true, false, or absent for the device's own choice. */
export function remoteAsked(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw new HubError('remoteControl is true or false');
  return value;
}

export class RemoteControls {
  private ctx: HubContext;

  constructor(ctx: HubContext) {
    this.ctx = ctx;
  }

  /** The devices whose Claude sessions start with Remote Control unless asked otherwise. */
  devices(): Set<string> {
    const saved = this.ctx.store.settings.json<unknown>(SETTING, []);
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []);
  }

  /** The owner's choice for a device. */
  setDevice(deviceId: string, on: unknown): boolean {
    if (typeof on !== 'boolean') throw new HubError('on is true or false');
    const device = this.ctx.device(deviceId);
    if (!device) throw new HubError('Unknown device', 404);
    if (on && !device.remoteControl) throw new HubError(`The app on ${device.name} needs an update before its sessions can start with Remote Control.`, 409);
    const next = this.devices();
    if (on) next.add(deviceId); else next.delete(deviceId);
    this.ctx.store.settings.set(SETTING, next.size ? JSON.stringify([...next]) : undefined);
    this.ctx.changes.part('devices');
    return on;
  }

  /**
   * What a new session starts with: Remote Control under its name when asked for, or by its device's
   * default (only for Claude, on a device whose app can). Asked for where it cannot be, it is refused
   * with why; by default there, the session starts without it. A Claude Code too old for it is started
   * again without it by its worker, which says so in its terminal.
   */
  forStart(deviceId: string, provider: ProviderName, asked: boolean | undefined, name: string | undefined): RemoteControl | undefined {
    const on = asked ?? this.devices().has(deviceId);
    if (!on) return undefined;
    const why = this.whyNot(deviceId, provider);
    if (why && asked) throw new HubError(why, 409);
    return why ? undefined : remoteNamed(name);
  }

  /** Why a session of this CLI on this device cannot have Remote Control; undefined when it can. */
  whyNot(deviceId: string, provider: ProviderName): string | undefined {
    const device = this.ctx.device(deviceId);
    if (provider !== 'claude') return 'Only Claude sessions have Remote Control.';
    if (!device?.remoteControl) return `The app on ${device?.name ?? 'that device'} needs an update before its sessions can have Remote Control.`;
    return undefined;
  }

  /**
   * What a resume says about Remote Control: on under the session's name now (so a new name shows
   * there from its next start), or off when `wanted` turns it off. Nothing for a worker that cannot,
   * so whatever the session had is kept for when it can.
   */
  forResume(session: SessionInfo, wanted?: boolean): { remoteControl?: RemoteControl | null } {
    const why = this.whyNot(session.deviceId, session.provider);
    if (why) {
      if (wanted !== undefined) throw new HubError(why, 409);
      return {};
    }
    const on = wanted ?? !!session.remoteControl;
    if (on) return { remoteControl: remoteNamed(this.ctx.names.get(session.id)) };
    return session.remoteControl || wanted === false ? { remoteControl: null } : {};
  }
}
