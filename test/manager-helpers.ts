// Fakes for the manager's tests: a worker link that answers requests as told, a page that records
// what it is sent, and a hub over an in-memory database with no timers of its own.
import type { DashboardMessage, DeviceInfo, ManagerMessage, SessionInfo, WorkerReply } from '../src/shared/protocol/index.ts';
import { Hub } from '../src/manager/hub/index.ts';
import type { BrowserLink, HubOptions, WorkerLink } from '../src/manager/hub/index.ts';
import { Store } from '../src/manager/store/index.ts';

export const device = (over: Partial<DeviceInfo> = {}): DeviceInfo => ({
  id: 'dev-1', name: 'workstation', hostname: 'workstation', platform: 'linux', arch: 'x64',
  clis: [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'codex', path: '/usr/bin/codex' }], roots: ['/home/alex/projects'], ...over,
});

let n = 0;
/** A session id as workers make them (a UUID). */
export const sid = (i = ++n): string => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

export const session = (over: Partial<SessionInfo> = {}): SessionInfo => ({
  id: sid(1), deviceId: 'dev-1', provider: 'claude', providerSessionId: 'p-1', cwd: '/home/alex/projects/app',
  status: 'running', createdAt: '2026-09-29T10:00:00Z', startedBy: 'dashboard', ...over,
});

export function makeHub(options: HubOptions = {}, store = new Store(':memory:')): Hub {
  return new Hub(store, { checkEveryMs: 0, askEveryMs: 0, broadcastMs: 5, passwordDelayMs: 0, ...options });
}

type Answer = Partial<Omit<WorkerReply, 'type' | 'requestId'>> | undefined;

/** A fake worker that answers every request (ok, with what `answer` gives). */
export function worker(hub: Hub, answer: (m: ManagerMessage) => Answer | SessionInfo = () => undefined) {
  const received: ManagerMessage[] = [];
  /** Everything, with the resends a hello brings (left out of `received`). */
  const all: ManagerMessage[] = [];
  const link: WorkerLink = {
    send: m => {
      all.push(m);
      if (m.type !== 'resend') received.push(m);
      // Asked for a fresh screen (after hello, or for a new page): a quiet prompt, as a worker would send.
      if (m.type === 'resend' && m.snapshot) {
        queueMicrotask(() => hub.workerMessage(link, { type: 'snapshot', sessionId: m.sessionId, data: '' }));
      }
      if (!('requestId' in m)) return;
      queueMicrotask(() => {
        const a = answer(m);
        const reply = a && 'deviceId' in a && 'provider' in a ? { session: a as SessionInfo } : (a as Answer) ?? {};
        hub.workerMessage(link, { type: 'reply', requestId: m.requestId, ok: true, ...reply } as WorkerReply);
        // A CLI started or resumed draws its screen at once.
        const started = (reply as { session?: SessionInfo }).session;
        if (started && ['start', 'resume', 'takeover'].includes(m.type)) hub.workerMessage(link, { type: 'snapshot', sessionId: started.id, data: '' });
      });
    },
    close: () => {},
  };
  const hello = (d: DeviceInfo = device(), sessions: SessionInfo[] = [], heads?: Record<string, { messages: number; output: number }>) =>
    hub.workerMessage(link, { type: 'hello', device: d, sessions, ...(heads ? { heads } : {}) });
  return { link, received, hello, of: <T extends ManagerMessage['type']>(type: T) => all.filter(m => m.type === type) as Extract<ManagerMessage, { type: T }>[] };
}

/** A page that records what it is sent; `buffered` stands in for its socket's backlog. */
export function browser() {
  const got: DashboardMessage[] = [];
  const output: { sessionId: string; data: string }[] = [];
  const page = { buffered: 0 };
  const link: BrowserLink = {
    send: m => got.push(m),
    output: (sessionId, data) => output.push({ sessionId, data }),
    buffered: () => page.buffered,
  };
  return { link, got, output, page, of: <T extends DashboardMessage['type']>(type: T) => got.filter(m => m.type === type) as Extract<DashboardMessage, { type: T }>[] };
}

export const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export async function until(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await wait(5);
  }
}
