// A manager with a page signed in and fake workers whose sessions can be given the session tools:
// for the tests of what a session's tools reach, and of roles.
import type { DeviceInfo, ManagerMessage, SessionInfo } from '../src/shared/protocol/index.ts';
import type { Hub } from '../src/manager/hub/index.ts';
import { device as baseDevice, session as baseSession, sid, worker as fakeWorker } from './manager-helpers.ts';
import { DASHBOARD_TOKEN, signIn, startServer } from './manager-server-helpers.ts';

export const device = (over: Partial<DeviceInfo> = {}): DeviceInfo => baseDevice({
  clis: [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'grok', path: '/usr/bin/grok' }, { provider: 'tmux', path: '/usr/bin/tmux' }],
  sessionTools: true, repos: true, ...over,
});
export const session = (over: Partial<SessionInfo> = {}) => baseSession({ createdAt: '2026-12-04T10:00:00Z', ...over });

/**
 * A fake worker that starts sessions (with the id the manager chose, when `takesIds`); `tokens()`
 * is what it was last told; `answer` answers anything else.
 */
export function worker(hub: Hub, deviceId = 'dev-1', options: { takesIds?: boolean; answer?: (m: ManagerMessage) => unknown } = {}) {
  let next = 100;
  const w = fakeWorker(hub, (m: ManagerMessage) => {
    if (m.type === 'start') {
      const id = options.takesIds !== false && m.id ? m.id : sid(next++);
      return session({ id, deviceId, startedBy: m.startedBy, cwd: m.cwd, providerSessionId: undefined, provider: m.provider });
    }
    // Stopped and resumed as a worker would: said so, and resumed it draws its screen.
    if (m.type === 'stop' || m.type === 'resume') {
      const known = hub.ctx.sessions.get(m.sessionId);
      if (known) return { ...known, status: m.type === 'stop' ? 'stopped' : 'running' };
    }
    return options.answer?.(m) as undefined;
  });
  return { ...w, tokens: () => w.of('sessionTools').map(m => m.tokens).at(-1) };
}

export async function start() {
  const s = await startServer({ restartPauseMs: 0 });
  const cookie = await signIn(s.base);
  const page = { cookie, origin: s.base };
  const as = (token: string) => ({ token });
  const send = (method: string, path: string, who: { token: string } | 'page' | 'master', body?: unknown, headers: Record<string, string> = {}) =>
    who === 'page' ? s.api(method, path, body, false, { ...page, ...headers })
      : s.api(method, path, body, who === 'master' ? DASHBOARD_TOKEN : who.token, headers);
  const give = (id: string, access?: unknown, restart = false) => send('PUT', `/api/sessions/${id}/tools`, 'page', { on: true, restart, ...(access === undefined ? {} : { access }) });
  return { ...s, page, as, send, give };
}
