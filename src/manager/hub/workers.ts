// The workers: one per device. What each says (checked on arrival in ws/), its sessions, and what
// happens when one connects (resume what was cut off, ask for only what the manager lacks, deliver
// queued prompts) or goes. Output is handled without touching the disk.
import type { ChatMessage, DeviceInfo, SessionHead, SessionInfo, WorkerMessage } from '../../shared/protocol/index.ts';
import type { Asking } from './asking.ts';
import type { HubContext } from './context.ts';
import type { Dashboards } from './dashboards.ts';
import type { Prompts } from './prompts.ts';
import { resumable } from './prompts.ts';
import { DEFAULT_SIZE } from './terminal.ts';
import type { WorkerLink } from './types.ts';

type Messages = Extract<WorkerMessage, { type: 'messages' }>;

export class Workers {
  private ctx: HubContext;
  private dashboards: Dashboards;
  private asking: Asking;
  private prompts: Prompts;
  private offlineTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** After new messages were kept: (session, the seq before them). Tasks and artifacts read them. */
  readonly onMessages: ((sessionId: string, afterSeq: number) => void)[] = [];
  /** A device connected (after its sessions were taken in). */
  readonly onHello: ((deviceId: string, link: WorkerLink) => void)[] = [];
  /** A device stayed away for a while. */
  readonly onGone: ((deviceId: string) => void)[] = [];
  /** A worker could not read an agy conversation. */
  onReaderTrouble: (deviceId: string, sample: unknown) => void = () => {};

  constructor(ctx: HubContext, dashboards: Dashboards, asking: Asking, prompts: Prompts) {
    this.ctx = ctx;
    this.dashboards = dashboards;
    this.asking = asking;
    this.prompts = prompts;
  }

  message(link: WorkerLink, m: WorkerMessage): void {
    if (m.type === 'hello') return this.hello(link, m.device, m.sessions, m.heads);
    const deviceId = this.ctx.linkDevice.get(link);
    if (!deviceId) return; // nothing is accepted before hello
    switch (m.type) {
      case 'output': return this.output(deviceId, m.sessionId, m.data, m.end);
      case 'snapshot': {
        if (!this.ctx.ownedBy(m.sessionId, deviceId)) return;
        const t = this.ctx.terminal(m.sessionId);
        t.buffer.replace(m.data);
        t.outputAt = Date.now();
        t.known = true;
        if (m.end !== undefined) t.head.output = m.end;
        this.asking.drew(m.sessionId);
        return this.dashboards.toViewers(m.sessionId, { type: 'snapshot', sessionId: m.sessionId, data: m.data.slice(-64 * 1024), ...t.size });
      }
      case 'activity': {
        if (!this.ctx.ownedBy(m.sessionId, deviceId)) return;
        return this.ctx.noteActivity(m.sessionId, m.at);
      }
      case 'messages': return this.messages(deviceId, m);
      case 'session':
        if (m.session.deviceId === deviceId && this.ctx.ownedBy(m.session.id, deviceId, m.session)) this.ctx.upsertSession(m.session);
        return;
      case 'gone': {
        const s = this.ctx.sessions.get(m.sessionId);
        if (s?.deviceId === deviceId && s.external) this.ctx.dropSession(s.id);
        return;
      }
      case 'device': {
        // Details only: unlike hello, this does not resume anything or deliver prompts again.
        if (m.device.id !== deviceId) return;
        const lastSeen = new Date().toISOString();
        this.ctx.devices.set(deviceId, { info: m.device, lastSeen });
        this.ctx.store.sessions.saveDevice(m.device, lastSeen);
        return this.ctx.changes.part('devices');
      }
      case 'fileChanged':
        return this.dashboards.toAll({ type: 'fileChanged', deviceId, path: m.path, file: m.file });
      case 'readerTrouble':
        return this.onReaderTrouble(deviceId, m.sample);
      case 'reply':
        // The session it answers with is taken in at once, before anything else the worker says about it.
        if (m.ok && m.session && m.session.deviceId === deviceId && this.ctx.ownedBy(m.session.id, deviceId, m.session)) this.ctx.upsertSession(m.session);
        return this.ctx.requests.reply(link, m);
    }
  }

  /** The output path: memory only, then straight on to the pages showing the session. */
  private output(deviceId: string, sessionId: string, data: string, end?: number): void {
    const s = this.ctx.sessions.get(sessionId);
    if (!s || s.deviceId !== deviceId) return;
    const t = this.ctx.terminal(sessionId);
    t.buffer.append(data);
    t.outputAt = Date.now();
    t.known = true;
    if (end !== undefined) t.head.output = end;
    this.asking.drew(sessionId);
    this.dashboards.output(sessionId, data);
  }

  private messages(deviceId: string, m: Messages): void {
    if (!this.ctx.ownedBy(m.sessionId, deviceId)) return;
    const chat = this.ctx.store.chat;
    const before = chat.lastSeq(m.sessionId);
    const { added, steps } = chat.take(m.sessionId, m.messages, m.replace ? [] : m.steps);
    if (m.upTo !== undefined) this.ctx.terminal(m.sessionId).head.messages = m.upTo;
    if (added) {
      this.noteSaid(m.sessionId, m.messages);
      for (const hook of this.onMessages) hook(m.sessionId, before);
    }
    // Pages are sent what the manager keeps, numbered, so steps can say which message they came after.
    if (m.replace) {
      if (!this.dashboards.watched(m.sessionId)) return;
      const kept = chat.messagesAfter(m.sessionId, 0, 200);
      this.dashboards.messages(m.sessionId, { type: 'messages', sessionId: m.sessionId, messages: kept, replace: true }, chat.lastSeq(m.sessionId));
      this.dashboards.toViewers(m.sessionId, { type: 'steps', sessionId: m.sessionId, steps: chat.stepLines(m.sessionId, kept[0]?.seq ?? 0), replace: true });
      return;
    }
    if (added) this.dashboards.messages(m.sessionId, { type: 'messages', sessionId: m.sessionId, messages: chat.messagesAfter(m.sessionId, before) }, before + added);
    if (steps.length) this.dashboards.toViewers(m.sessionId, { type: 'steps', sessionId: m.sessionId, steps });
  }

  /** When a session's conversation last had a message: the newest message's own time, never later than now. */
  private noteSaid(sessionId: string, messages: ChatMessage[]): void {
    const s = this.ctx.sessions.get(sessionId);
    if (!s) return;
    let newest = 0;
    for (const m of messages) {
      const t = Date.parse(m.timestamp ?? '');
      if (t > newest) newest = t;
    }
    const at = new Date(Math.min(newest || Date.now(), Date.now())).toISOString();
    if (s.lastMessageAt && s.lastMessageAt >= at) return;
    s.lastMessageAt = at;
    this.ctx.markUnsaved(sessionId);
    this.ctx.changes.session(sessionId);
  }

  closed(link: WorkerLink): void {
    const deviceId = this.ctx.linkDevice.get(link);
    this.ctx.linkDevice.delete(link);
    this.ctx.requests.closed(link);
    if (!deviceId || this.ctx.workers.get(deviceId) !== link) return;
    this.ctx.workers.delete(deviceId);
    const device = this.ctx.devices.get(deviceId);
    if (device) {
      device.lastSeen = new Date().toISOString();
      this.ctx.store.sessions.touchDevice(deviceId, device.lastSeen);
    }
    this.asking.deviceGone(deviceId);
    for (const [id, t] of this.ctx.terminals) if (this.ctx.sessions.get(id)?.deviceId === deviceId) t.known = false;
    this.ctx.changes.part('devices');
    // A worker restart is back within seconds; a device that stays away has cut off what it ran.
    clearTimeout(this.offlineTimers.get(deviceId));
    const timer = setTimeout(() => {
      this.offlineTimers.delete(deviceId);
      if (!this.ctx.online(deviceId)) for (const hook of this.onGone) hook(deviceId);
    }, this.ctx.options.offlineNoticeMs ?? 120_000);
    timer.unref?.();
    this.offlineTimers.set(deviceId, timer);
  }

  /**
   * Whether this link may speak for this device: with the device's own token, that device only;
   * with the shared enrollment token, a device not enrolled yet, which is enrolled now (its worker
   * is sent its own token). An impostor with the shared token cannot take over an enrolled device.
   */
  private admit(link: WorkerLink, deviceId: string): boolean {
    const c = link.credential;
    if (!c) return true;
    if (c.deviceId) return c.deviceId === deviceId;
    if (!c.enrolling || this.ctx.deviceTokens.enrolled(deviceId)) return false;
    const token = this.ctx.deviceTokens.issue(deviceId);
    link.credential = { deviceId };
    link.send({ type: 'enrolled', deviceId, token });
    this.log(`Enrolled ${deviceId}: it connects with its own token from now on.`);
    return true;
  }

  /** Lines for the manager's log. */
  log: (line: string) => void = line => console.log(line);

  private hello(link: WorkerLink, device: DeviceInfo, reported: SessionInfo[], heads?: Record<string, SessionHead>): void {
    if (this.ctx.linkDevice.has(link) && this.ctx.linkDevice.get(link) !== device.id) return; // one link, one device
    if (!this.admit(link, device.id)) {
      this.log(`Refused a worker that said it was ${device.id.slice(0, 80)}: ${this.ctx.deviceTokens.enrolled(device.id) ? 'that device is enrolled, and connects with its own token' : 'its token is for another device'}.`);
      link.close();
      return;
    }
    const previous = this.ctx.workers.get(device.id);
    if (previous && previous !== link) {
      this.ctx.linkDevice.delete(previous);
      this.ctx.requests.closed(previous);
      previous.close();
    }
    this.ctx.workers.set(device.id, link);
    this.ctx.linkDevice.set(link, device.id);
    clearTimeout(this.offlineTimers.get(device.id));
    this.offlineTimers.delete(device.id);
    const lastSeen = new Date().toISOString();
    this.ctx.devices.set(device.id, { info: device, lastSeen });
    this.ctx.store.sessions.saveDevice(device, lastSeen);
    this.ctx.changes.part('devices');

    // Sessions removed while the device was away: it is told now.
    const forgotten = new Set(this.ctx.store.sessions.forgotten(device.id));
    for (const id of forgotten) {
      this.ctx.ask(device.id, { type: 'forget', sessionId: id }).then(() => this.ctx.store.sessions.removeForgotten(id), () => {});
    }
    // The worker is authoritative for what exists on its device.
    const reportedIds = new Set<string>();
    for (const s of reported) {
      if (s.deviceId !== device.id || forgotten.has(s.id) || !this.ctx.ownedBy(s.id, device.id, s)) continue;
      reportedIds.add(s.id);
      // Not running after a worker restart: reopened, it is at the worker's default size again.
      if (s.status !== 'running') this.ctx.terminal(s.id).size = DEFAULT_SIZE;
      this.ctx.upsertSession(s);
    }
    for (const s of [...this.ctx.sessions.values()]) {
      if (s.deviceId !== device.id || reportedIds.has(s.id)) continue;
      // A found session the worker no longer reports has ended and aged out.
      if (s.external) this.ctx.dropSession(s.id);
      else if (s.status === 'running') this.ctx.upsertSession({ ...s, status: 'interrupted', pid: undefined });
    }
    this.askForWhatIsMissing(device.id, heads, reportedIds);
    for (const hook of this.onHello) hook(device.id, link);
    this.recover(device.id);
  }

  /**
   * After a reconnect: only the messages and screen the manager does not have yet. A running
   * session whose screen it has not seen since its link went is shown afresh too (until then a
   * tool's prompt for it is held: the screen may ask something).
   */
  private askForWhatIsMissing(deviceId: string, heads: Record<string, SessionHead> | undefined, reported: Set<string>): void {
    for (const sessionId of reported) {
      const theirs = heads?.[sessionId];
      const t = this.ctx.terminal(sessionId);
      const ours = t.head;
      // Behind: what came since. Ahead of the worker (it restarted and counts afresh): all of it again.
      const messagesAfter = !theirs || theirs.messages === ours.messages ? undefined : theirs.messages > ours.messages ? ours.messages : 0;
      const snapshot = (!!theirs && theirs.output !== ours.output) || (this.ctx.sessions.get(sessionId)?.status === 'running' && !t.known);
      if (messagesAfter === undefined && !snapshot) continue;
      this.ctx.send(deviceId, { type: 'resend', sessionId, ...(messagesAfter !== undefined ? { messagesAfter } : {}), ...(snapshot ? { snapshot: true } : {}) });
    }
  }

  /** Resume what was cut off, stop what was moved meanwhile, and deliver prompts queued while it was away. */
  private recover(deviceId: string): void {
    const waiting = this.prompts.waitingFor(deviceId);
    for (const s of [...this.ctx.sessions.values()]) {
      if (s.deviceId !== deviceId || s.status === 'running' || s.external || !resumable(s.id)) continue;
      // Work moved elsewhere stays down here unless a prompt is waiting for it.
      const cutOff = this.ctx.options.autoResume !== false && s.status === 'interrupted' && !s.movedTo;
      if (cutOff || waiting.has(s.id)) this.ctx.ask(deviceId, { type: 'resume', sessionId: s.id, session: s }).catch(() => {});
    }
    for (const s of [...this.ctx.sessions.values()]) {
      const moved = s.movedTo;
      if (s.deviceId !== deviceId || !moved?.stopPending) continue;
      const done = () => {
        this.ctx.moved.set(s.id, { deviceId: moved.deviceId, sessionId: moved.sessionId, at: moved.at });
        this.ctx.refresh(s.id);
      };
      if (s.status === 'running') {
        this.ctx.stoppedOnPurpose.add(s.id);
        this.ctx.ask(deviceId, { type: 'stop', sessionId: s.id }).then(done, () => {});
      } else done();
    }
    // Same socket, so the worker handles these after the resumes above.
    this.prompts.deliverQueued(deviceId);
  }

  close(): void {
    for (const t of this.offlineTimers.values()) clearTimeout(t);
  }
}
