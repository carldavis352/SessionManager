// The tmux sessions on each device that offers them, listed under the device (those not open in the
// app yet): a click opens one here, End closes it on the device for good (asked first). Asked for
// every 15 seconds while the page is in sight, and at once when a device offering tmux connects or a
// terminal in the app opens, closes, ends or goes.
import type { DeviceView, SessionInfo, TmuxSession } from '../../../src/shared/protocol/index.ts';
import { api, path } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { adoptSession, app } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { openEndTmux } from '../dialogs/session.ts';
import { proposedSize } from './terminal.ts';
import { tmuxNotOpen } from '../logic/sessions.ts';

const EVERY_MS = 15_000;

let lists = new Map<string, TmuxSession[]>();
let watched = '';
let changed: () => void = () => {};

const tmuxDevices = (): DeviceView[] => app.state.devices.filter(d => d.connected && d.clis.some(c => c.provider === 'tmux'));

/** Asks each device that offers tmux for its sessions (only while the page is in sight). */
export async function refreshTmux(): Promise<void> {
  if (document.visibilityState !== 'visible') return;
  const next = new Map<string, TmuxSession[]>();
  await Promise.all(tmuxDevices().map(async d => {
    try { next.set(d.id, await api<TmuxSession[]>('GET', path`/api/devices/${d.id}/terminals`)); } catch { next.set(d.id, lists.get(d.id) ?? []); }
  }));
  const before = JSON.stringify([...lists]);
  lists = next;
  if (JSON.stringify([...lists]) !== before) changed();
}

/** The state changed: asked again at once when what the lists depend on did. */
export function watchTmux(): void {
  const now = JSON.stringify([
    tmuxDevices().map(d => d.id),
    app.state.sessions.filter(s => s.provider === 'tmux').map(s => [s.id, s.status, s.providerSessionId]),
  ]);
  if (now === watched) return;
  watched = now;
  void refreshTmux();
}

export function initTmuxList(onChange: () => void): void {
  changed = onChange;
  setInterval(() => void refreshTmux(), EVERY_MS);
  document.addEventListener('visibilitychange', () => void refreshTmux());
}

/** The tmux sessions on a device that are not open in the app. */
export function waitingTmux(device: DeviceView, sessions: readonly SessionInfo[]): TmuxSession[] {
  return device.connected ? tmuxNotOpen(lists.get(device.id) ?? [], sessions, device.id) : [];
}

/** Opens a tmux session that is on the device as a terminal in the app. */
async function openTmux(deviceId: string, name: string): Promise<void> {
  try {
    const session = await api<SessionInfo>('POST', '/api/sessions', { deviceId, provider: 'tmux', terminal: name, ...proposedSize() });
    adoptSession(session);
    nav.openSession(session.id);
  } catch (e) {
    nav.notice((e as Error).message);
  }
}

/** The rows for a device's tmux sessions not open in the app. */
export function tmuxRows(device: DeviceView, list: readonly TmuxSession[]): HTMLLIElement[] {
  return list.map(t => {
    const open = () => void openTmux(device.id, t.name);
    const end = h('button', {
      type: 'button', className: 'end-terminal subtle', textContent: 'End', title: `End the tmux session "${t.name}" on ${device.name}`,
      on: {
        click: event => { event.stopPropagation(); openEndTmux(device, t, () => void refreshTmux()); },
        keydown: event => event.stopPropagation(),
      },
    });
    const item = h('div', {
      className: 'session-item tmux-item', tabIndex: 0, title: `Open the tmux session "${t.name}" here`, attrs: { role: 'button' },
      on: {
        click: open,
        keydown: event => { const k = (event as KeyboardEvent).key; if (k === 'Enter' || k === ' ') { event.preventDefault(); open(); } },
      },
    },
    h('span', { className: 'badge tmux', textContent: 'tmux' }),
    h('span', { className: 'title', textContent: t.name }),
    h('span', { className: 'pill exited', textContent: 'Open' }),
    h('span', { className: 'where', textContent: `on the device · ${t.windows} window${t.windows === 1 ? '' : 's'}${t.attached ? ' · in use there' : ''}` }));
    return h('li', { className: 'session-row tmux-row' }, item, h('span', { className: 'row-tools tmux-tools' }, end));
  });
}
