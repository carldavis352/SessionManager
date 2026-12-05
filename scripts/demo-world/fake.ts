// A pretend worker for the demo world: a computer that says hello with some sessions, shows each a
// made-up screen and conversation, and answers what the manager asks of it just enough for the
// dashboard to look lived in. No process runs anywhere; every name here is invented.
import { randomUUID } from 'node:crypto';
import type { ChatMessage, DeviceInfo, ManagerMessage, RepoInfo, SessionInfo, WorkerMessage, WorkerReply } from '../../src/shared/protocol/index.ts';
import type { Hub, WorkerLink } from '../../src/manager/hub/index.ts';

/** A session on a pretend computer: what it says about itself, its screen (ANSI text) and its conversation. */
export interface FakeSession {
  info: SessionInfo;
  screen: string;
  messages: ChatMessage[];
  /** Documents it wrote for the owner, by path. */
  docs?: Record<string, string>;
}

export interface FakeOptions {
  repos?: RepoInfo[];
  /** The screen a session started from the dashboard begins with. */
  freshScreen?: (s: SessionInfo) => string;
}

export interface FakeWorker {
  device: DeviceInfo;
  link: WorkerLink;
  sessions: Map<string, FakeSession>;
  /** Says hello (again), as a worker does when it connects. */
  connect(): void;
  /** Its link goes down: the computer is offline. */
  disconnect(): void;
}

export function fakeWorker(hub: Hub, device: DeviceInfo, initial: FakeSession[], options: FakeOptions = {}): FakeWorker {
  const sessions = new Map(initial.map(s => [s.info.id, s]));
  const send = (m: WorkerMessage) => hub.workerMessage(link, m);
  const show = (s: FakeSession) => {
    send({ type: 'snapshot', sessionId: s.info.id, data: s.screen });
    if (s.messages.length) send({ type: 'messages', sessionId: s.info.id, messages: s.messages, replace: true });
  };
  const reply = (m: ManagerMessage & { requestId: string }, over: Partial<WorkerReply> = {}) =>
    queueMicrotask(() => send({ type: 'reply', requestId: m.requestId, ok: true, ...over }));

  const link: WorkerLink = {
    send: m => {
      switch (m.type) {
        case 'resend': {
          const s = sessions.get(m.sessionId);
          if (s) show(s);
          return;
        }
        case 'start': {
          const info: SessionInfo = {
            id: randomUUID(), deviceId: device.id, provider: m.provider, providerSessionId: randomUUID(), cwd: m.cwd,
            status: 'running', createdAt: new Date().toISOString(), lastActivityAt: new Date().toISOString(), startedBy: m.startedBy,
            ...(m.model ? { model: m.model } : {}), ...(m.effort ? { effort: m.effort } : {}),
            ...(m.prompt ? { title: m.prompt.replace(/\s+/g, ' ').slice(0, 60) } : {}),
          };
          const fresh: FakeSession = { info, screen: options.freshScreen?.(info) ?? '', messages: [] };
          if (m.prompt) fresh.messages.push({ role: 'user', text: m.prompt, timestamp: info.createdAt });
          sessions.set(info.id, fresh);
          reply(m, { session: info });
          queueMicrotask(() => show(fresh));
          return;
        }
        case 'resume': case 'takeover': {
          const s = sessions.get(m.sessionId);
          if (s) {
            s.info = { ...s.info, status: 'running', lastActivityAt: new Date().toISOString() };
            reply(m, { session: s.info });
          } else reply(m);
          return;
        }
        case 'stop': {
          const s = sessions.get(m.sessionId);
          if (s) {
            s.info = { ...s.info, status: 'stopped' };
            send({ type: 'session', session: s.info });
          }
          return reply(m);
        }
        case 'doc': {
          const text = sessions.get(m.sessionId)?.docs?.[m.path];
          return reply(m, text === undefined ? { doc: { path: m.path, size: 0, missing: true } } : { doc: { path: m.path, size: text.length, text } });
        }
        case 'repos': return reply(m, { repos: options.repos ?? [] });
        case 'file': return reply(m, { file: `/home/alex/uploads/${m.name}` });
        case 'folders': return reply(m, { folders: { ...(m.path ? { path: m.path } : {}), folders: m.path ? [] : device.roots.map(r => ({ path: r, name: r })) } });
        default:
          if ('requestId' in m) reply(m as ManagerMessage & { requestId: string });
      }
    },
    close: () => {},
  };

  return {
    device, link, sessions,
    connect() {
      send({ type: 'hello', device, sessions: [...sessions.values()].map(s => s.info) });
      for (const s of sessions.values()) show(s);
    },
    disconnect() { hub.workerClosed(link); },
  };
}
