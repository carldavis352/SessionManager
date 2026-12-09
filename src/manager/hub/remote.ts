// Claude Code's Remote Control: a Claude session the owner can also follow and answer at
// claude.ai/code and in the Claude app, listed there under the name the owner gave it. The owner
// chooses for each device whether its Claude sessions start with it; whoever starts a session (the
// page, the session tools, the overseer) can say otherwise for that one. A session keeps it on every
// resume, each time under its name as it is then.
import type { ProviderName, RemoteControl, SessionInfo } from '../../shared/protocol/index.ts';
import { MAX_REMOTE_NAME, isRemoteName } from '../../shared/protocol/index.ts';
import type { HubContext } from './context.ts';
import { HubError } from './errors.ts';

const SETTING = 'remoteControlDevices';

/** A session's name as Remote Control is given it: one it can take, else none (Claude names it). */
export function remoteNamed(name: string | undefined): RemoteControl {
  const clean = name?.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^-+\s*/, '').slice(0, MAX_REMOTE_NAME).trim();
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
   * default (only for Claude, on a device whose app and Claude can). Asked for where it cannot be, it
   * is refused with why; by default there, the session starts without it.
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
    return provider !== 'claude' ? 'Only Claude sessions have Remote Control.'
      : !device?.remoteControl ? `The app on ${device?.name ?? 'that device'} needs an update before its sessions can start with Remote Control.`
        : device.clis.find(c => c.provider === 'claude')?.health?.remoteControl === false
          ? `Claude Code on ${device.name} is too old for Remote Control. Update it there, then try again.` : undefined;
  }

  /**
   * What a resume says about Remote Control: on under the session's name now (so a new name shows
   * there from its next start), or off when `wanted` turns it off; nothing for a worker that cannot.
   * One that had it where it no longer can be (its Claude went back to an older version) goes on
   * without it rather than not at all.
   */
  forResume(session: SessionInfo, wanted?: boolean): { remoteControl?: RemoteControl | null } {
    if (wanted !== undefined && session.provider !== 'claude') throw new HubError('Only Claude sessions have Remote Control.', 409);
    if (session.provider !== 'claude' || !this.ctx.device(session.deviceId)?.remoteControl) {
      if (wanted) throw new HubError(this.whyNot(session.deviceId, session.provider)!, 409);
      return {};
    }
    const why = this.whyNot(session.deviceId, session.provider);
    if (wanted && why) throw new HubError(why, 409);
    const on = (wanted ?? !!session.remoteControl) && !why;
    if (on) return { remoteControl: remoteNamed(this.ctx.names.get(session.id)) };
    return session.remoteControl || wanted === false ? { remoteControl: null } : {};
  }
}
