// Which workers may speak for which device. A device that has its own token (auth/devices.ts)
// connects with it, and that token speaks for that device only. A worker that connects with the
// shared enrollment token (a new computer, or one whose token was lost or taken back) waits for
// the owner: it is listed as pending (Access → Computers, and a notice on the page) and gets
// nothing to do (no session tools, prompts, keys, files, starts or resumes, and none of its
// sessions are taken in) until the owner approves it. Approving sends it its own token, again
// until it says it has saved it. A worker that claims a device which is online right now with its
// own token is refused outright. A worker that brought a pairing code the owner made is approved
// at once: it is sent its token the same way, once, and never listed as waiting. A code joins one
// computer only (the first the link names), and only one new to the manager unless the owner made
// it to re-pair that computer; a known computer that brings a plain code waits for approval.
import type { DeviceInfo, PendingDevice, SessionHead, SessionInfo } from '../../shared/protocol/index.ts';
import type { HubContext } from './context.ts';
import { HubError } from './errors.ts';
import type { WorkerLink } from './types.ts';

/** How often a token not yet acknowledged is sent again. */
const RESEND_MS = 5_000;
/** How long a rejected device is not listed again. */
const REJECTED_MS = 10 * 60_000;
const MAX_PENDING = 50;

interface Waiting {
  link: WorkerLink;
  info: PendingDevice;
  hello: { device: DeviceInfo; sessions: SessionInfo[]; heads?: Record<string, SessionHead> };
  /** Approved: the token sent, until the worker acknowledges it. */
  token?: string;
  /** Joined with a pairing code: approved already, so not listed for the owner. */
  paired?: boolean;
  timer?: ReturnType<typeof setInterval>;
}

export class Enrollment {
  private ctx: HubContext;
  private waiting = new Map<string, Waiting>();
  private rejected = new Map<string, number>();
  /** Takes in an approved worker's hello, as if it had just connected with its own token. */
  admitted: (link: WorkerLink, hello: Waiting['hello']) => void = () => {};
  log: (line: string) => void = line => console.log(line);

  constructor(ctx: HubContext) {
    this.ctx = ctx;
  }

  pending(): PendingDevice[] {
    return [...this.waiting.values()].filter(w => !w.paired).map(w => w.info);
  }

  /** What to do with a hello: take it in, keep it waiting for the owner, or refuse it. */
  check(link: WorkerLink, hello: Waiting['hello'], address?: string): 'admit' | 'pending' | 'refuse' {
    const c = link.credential;
    const id = hello.device.id;
    if (!c) return 'admit';
    if (c.deviceId) return c.deviceId === id ? 'admit' : 'refuse';
    if (!c.enrolling && !c.paired) return 'refuse';
    // A code is for one device: the first one a hello on its link names (or the one it was made for).
    if (c.paired) {
      if (c.paired.bound !== undefined && c.paired.bound !== id) return 'refuse';
      if (c.paired.deviceId !== undefined && c.paired.deviceId !== id) return 'refuse';
      c.paired.bound = id;
    }
    // A device online with its own token: whoever this is, it is not that device.
    const live = this.ctx.workers.get(id);
    if (live?.credential?.deviceId === id) return 'refuse';
    if (!c.paired && (this.rejected.get(id) ?? 0) > Date.now()) return 'refuse';
    const before = this.waiting.get(id);
    // The same link saying hello again while its token is on the way: nothing more is issued.
    if (before && before.link === link && before.token) return 'pending';
    if (!before && this.waiting.size >= MAX_PENDING) return 'refuse';
    // A plain code joins only a computer new here; one the manager knows waits for the owner, unless
    // the code was made to re-pair that very computer.
    const known = this.ctx.devices.has(id) || this.ctx.deviceTokens.enrolled(id);
    const approved = !!c.paired && (!known || c.paired.deviceId === id);
    if (c.paired && !approved && (this.rejected.get(id) ?? 0) > Date.now()) return 'refuse';
    if (before && before.link !== link) {
      clearInterval(before.timer);
      before.link.close();
    }
    const d = hello.device;
    this.waiting.set(id, {
      link, hello, ...(approved ? { paired: true } : {}),
      info: {
        id, name: String(d.name).slice(0, 80), hostname: String(d.hostname).slice(0, 80), platform: String(d.platform).slice(0, 40),
        since: before?.info.since ?? new Date().toISOString(), ...(address ? { address } : {}), ...(known ? { known: true } : {}),
      },
    });
    if (approved) {
      this.log(`A computer that says it is ${id.slice(0, 80)} joined with a pairing code${c.paired!.name ? ` (for ${c.paired!.name})` : ''}.`);
      this.rejected.delete(id);
      this.approve(id);
      return 'pending';
    }
    if (!before) this.log(`A computer that says it is ${id.slice(0, 80)} waits to be approved under Access${c.paired ? ' (it brought a pairing code, but the manager knows that computer already)' : ''}.`);
    this.ctx.changes.part('pendingDevices');
    return 'pending';
  }

  private get(id: string): Waiting {
    const w = this.waiting.get(id);
    if (!w) throw new HubError('No computer by that id is waiting', 404);
    return w;
  }

  /** The owner approves it: it is sent its own token (again, until it says it saved it). */
  approve(id: string): void {
    const w = this.get(id);
    if (w.token) return;
    w.token = this.ctx.deviceTokens.issue(id);
    const send = () => w.link.send({ type: 'enrolled', deviceId: id, token: w.token! });
    send();
    w.timer = setInterval(send, RESEND_MS);
    w.timer.unref?.();
  }

  reject(id: string): void {
    const w = this.get(id);
    this.drop(id, w);
    this.rejected.set(id, Date.now() + REJECTED_MS);
    w.link.close();
  }

  /** The worker saved its token: it is this device from now on, and its hello is taken in. */
  ack(link: WorkerLink, deviceId: string): void {
    const w = this.waiting.get(deviceId);
    if (!w || w.link !== link || !w.token) return;
    this.drop(deviceId, w);
    link.credential = { deviceId };
    this.log(`Approved ${deviceId}: it connects with its own token from now on.`);
    this.admitted(link, w.hello);
  }

  /** A waiting worker went away. */
  closed(link: WorkerLink): void {
    for (const [id, w] of this.waiting) if (w.link === link) this.drop(id, w);
  }

  private drop(id: string, w: Waiting): void {
    clearInterval(w.timer);
    this.waiting.delete(id);
    this.ctx.changes.part('pendingDevices');
  }

  close(): void {
    for (const w of this.waiting.values()) clearInterval(w.timer);
  }
}
