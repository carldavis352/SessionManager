// The page's socket to the manager: the state and its patches, and for the session open its
// terminal output (binary frames), screen snapshots, messages and steps. Out of sight, the page
// tells the manager so and is sent nothing until it is back. A dropped socket is opened again,
// unless the sign-in ran out (then the page reloads to the sign-in form).
import type { BrowserMessage, DashboardMessage } from '../../../src/shared/protocol/index.ts';
import { decodeFrame } from '../../../src/shared/protocol/frames.ts';
import { app, patchState, pageChanged, setState } from './state.ts';
import { reposChanged, setWork } from './work.ts';

export interface SessionStream {
  output(sessionId: string, data: string): void;
  snapshot(message: Extract<DashboardMessage, { type: 'snapshot' }>): void;
  messages(message: Extract<DashboardMessage, { type: 'messages' }>): void;
  steps(message: Extract<DashboardMessage, { type: 'steps' }>): void;
  summary(message: Extract<DashboardMessage, { type: 'summary' }>): void;
  /** Repos: a file changed on a device, its repositories changed, or the companies did. */
  repos?(message: Extract<DashboardMessage, { type: 'fileChanged' | 'reposChanged' | 'work' }>): void;
}

/** The close code the manager uses when the page's sign-in is taken back. */
const SIGNED_OUT = 4001;

let ws: WebSocket | undefined;
let stream: SessionStream | undefined;
let retry = 1_000;

export function send(message: BrowserMessage): void {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

const away = () => document.visibilityState === 'hidden';

function handle(message: DashboardMessage): void {
  switch (message.type) {
    case 'state': return setState(message.state);
    case 'patch': return patchState(message);
    case 'output': if (message.sessionId === app.selected) stream?.output(message.sessionId, message.data); return;
    case 'snapshot': if (message.sessionId === app.selected) stream?.snapshot(message); return;
    case 'messages': if (message.sessionId === app.selected) stream?.messages(message); return;
    case 'steps': if (message.sessionId === app.selected) stream?.steps(message); return;
    case 'summary': if (message.sessionId === app.selected) stream?.summary(message); return;
    case 'fileChanged': return stream?.repos?.(message);
    case 'reposChanged':
      reposChanged();
      return stream?.repos?.(message);
    case 'work':
      setWork(message.work);
      return stream?.repos?.(message);
    default: return;
  }
}

function signedOut(): void {
  document.body.classList.add('signed-out');
  const summary = document.getElementById('summary');
  if (summary) summary.textContent = 'Signed out: the sign-in of this browser was taken back.';
  // Any page of the app shows the sign-in form to a browser that is not signed in.
  location.assign('/sessions');
}

function connect(): void {
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ui`);
  socket.binaryType = 'arraybuffer';
  ws = socket;
  socket.onopen = () => {
    retry = 1_000;
    app.connected = true;
    pageChanged('connection');
    if (away()) send({ type: 'away', away: true });
    if (app.selected) send({ type: 'subscribe', sessionId: app.selected });
  };
  socket.onmessage = event => {
    if (event.data instanceof ArrayBuffer) {
      const frame = decodeFrame(new Uint8Array(event.data));
      if (frame && frame.sessionId === app.selected) stream?.output(frame.sessionId, frame.data);
      return;
    }
    let message: DashboardMessage;
    try { message = JSON.parse(String(event.data)) as DashboardMessage; } catch { return; }
    if (message && typeof message === 'object' && typeof message.type === 'string') handle(message);
  };
  socket.onclose = async event => {
    if (ws !== socket) return;
    app.connected = false;
    pageChanged('connection');
    // This browser's sign-in was taken back (Access, or a new password): the sign-in form, at once.
    if (event.code === SIGNED_OUT) return signedOut();
    // Signed out (the sign-in ran out or was taken back): the reload shows the sign-in form.
    const res = await fetch('/api/state', { method: 'HEAD', credentials: 'same-origin' }).catch(() => undefined);
    if (res?.status === 401) return location.reload();
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 15_000);
  };
}

export function startSocket(sessionStream: SessionStream): void {
  stream = sessionStream;
  document.addEventListener('visibilitychange', () => send({ type: 'away', away: away() }));
  connect();
}

/** Shows a session (or none): its screen and conversation come once the manager has it. */
export const subscribe = (sessionId: string | null): void => send({ type: 'subscribe', sessionId });
