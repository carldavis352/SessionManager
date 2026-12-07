// The two WebSockets: /worker for workers (a device's own token, a pairing code the owner made, or
// the shared enrollment token for a device not enrolled yet) and /ui for dashboard pages (a browser's sign-in or the dashboard
// token, from this site only). Every frame is checked before the hub sees it, and nothing a peer
// sends can stop the manager. No permessage-deflate on terminal traffic: compressing each small
// frame costs more than it saves; a page's large state messages are compressed from 16 KB up.
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { BrowserMessage, WorkerMessage } from '../../shared/protocol/index.ts';
import { checkBrowserMessage, checkWorkerMessage, parseMessage } from '../../shared/protocol/index.ts';
import { encodeOutputFrame } from '../../shared/protocol/frames.ts';
import { safeEqual } from '../auth/compare.ts';
import { PairingCodes } from '../auth/pairing.ts';
import { bearer, grantOf, sameOrigin } from '../auth/grant.ts';
import { clientAddress, forwardedHostAllowed } from '../auth/hosts.ts';
import type { Hosts } from '../auth/hosts.ts';
import type { Hub } from '../hub/index.ts';
import type { BrowserLink, WorkerLink } from '../hub/types.ts';

/** A worker's frames carry a file or a whole conversation at most. */
const WORKER_PAYLOAD = 64 * 1024 * 1024;
/** A page sends keys and small requests. */
const PAGE_PAYLOAD = 256 * 1024;
const HEARTBEAT_MS = 30_000;
const STATUS: Record<number, string> = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 421: 'Misdirected Request', 429: 'Too Many Requests' };

export interface Sockets {
  close(): void;
  readonly workers: WebSocketServer;
  readonly pages: WebSocketServer;
}

/** Runs a handler so that nothing a peer sends can stop the manager. */
export function guarded(what: string, work: () => void): void {
  try { work(); } catch (e) { console.error(`${what} failed`, e); }
}

export function attachSockets(server: Server, hub: Hub, tokens: { workerToken: string; dashboardToken: string }, hosts: Hosts,
  log: (line: string) => void = console.log): Sockets {
  const workers = new WebSocketServer({ noServer: true, maxPayload: WORKER_PAYLOAD, perMessageDeflate: false });
  const pages = new WebSocketServer({ noServer: true, maxPayload: PAGE_PAYLOAD, perMessageDeflate: { threshold: 16 * 1024 } });
  const alive = new WeakMap<WebSocket, boolean>();
  const track = (ws: WebSocket) => {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    ws.on('error', () => {});
  };

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => guarded('A socket upgrade', () => {
    socket.on('error', () => {});
    const refuse = (code: number) => {
      socket.write(`HTTP/1.1 ${code} ${STATUS[code] ?? 'Refused'}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    let path: string;
    try { path = new URL(req.url ?? '/', 'http://x').pathname; } catch { return refuse(400); }
    if (!hosts.allows(req.headers.host) || !forwardedHostAllowed(req, hosts)) return refuse(421);
    if (path === '/worker') {
      const token = bearer(req) ?? '';
      let credential: WorkerLink['credential'];
      if (safeEqual(token, tokens.workerToken)) credential = { enrolling: true };
      else if (PairingCodes.isPairing(token)) {
        // Taken here, once. A wrong, used or run-out code is refused; past the limits each try waits its turn.
        void hub.pairing.redeem(token, clientAddress(req)).then(redeemed => guarded('A pairing code', () => {
          if (socket.destroyed) return;
          if ('refused' in redeemed) {
            log('Refused a pairing code that is wrong, used or run out');
            return refuse(401);
          }
          const { id, name, deviceId } = redeemed.ok;
          const paired = { codeId: id, ...(name ? { name } : {}), ...(deviceId ? { deviceId } : {}) };
          workers.handleUpgrade(req, socket, head, ws => workers.emit('connection', ws, req, { paired }));
        }));
        return;
      } else {
        const deviceId = hub.ctx.deviceTokens.verify(token);
        if (deviceId) credential = { deviceId };
      }
      if (!credential) return refuse(401);
      return workers.handleUpgrade(req, socket, head, ws => workers.emit('connection', ws, req, credential));
    }
    if (path === '/ui') {
      // Cookies ride along on cross-site handshakes: the page must be this site's. Keys are typed
      // through this socket, so no AI app's or session's token opens it.
      const grant = grantOf(req, tokens.dashboardToken, hub.tokens);
      if (!grant) return refuse(401);
      if ((grant.kind !== 'master' && grant.kind !== 'browser') || !sameOrigin(req)) return refuse(403);
      return pages.handleUpgrade(req, socket, head, ws => pages.emit('connection', ws, req, grant.kind === 'browser' ? grant.id : undefined));
    }
    refuse(404);
  }));

  let lastRefused = '';
  workers.on('connection', (ws: WebSocket, req: IncomingMessage, credential: WorkerLink['credential']) => {
    track(ws);
    const link: WorkerLink = {
      send: m => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); },
      close: () => ws.close(),
      credential,
      address: clientAddress(req),
    };
    ws.on('message', raw => {
      const parsed = parseMessage<WorkerMessage>(String(raw), checkWorkerMessage);
      if ('problem' in parsed) {
        // The reason only, never the frame; once per reason.
        if (parsed.problem !== lastRefused) log(`Refused a message from a worker: ${(lastRefused = parsed.problem)}`);
        return;
      }
      guarded('A worker message', () => hub.workerMessage(link, parsed.message));
    });
    ws.on('close', () => guarded('A worker leaving', () => hub.workerClosed(link)));
  });

  pages.on('connection', (ws: WebSocket, _req: IncomingMessage, grantId: string | undefined) => {
    track(ws);
    const link: BrowserLink = {
      send: m => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); },
      output: (sessionId, data) => { if (ws.readyState === WebSocket.OPEN) ws.send(encodeOutputFrame(sessionId, data), { binary: true, compress: false }); },
      buffered: () => ws.bufferedAmount,
      grantId,
      close: () => ws.close(4001, 'Signed out'),
    };
    guarded('A page joining', () => hub.addBrowser(link));
    ws.on('message', (raw, binary) => {
      if (binary) return;
      const parsed = parseMessage<BrowserMessage>(String(raw), checkBrowserMessage);
      if ('message' in parsed) guarded('A page message', () => hub.browserMessage(link, parsed.message));
    });
    ws.on('close', () => guarded('A page leaving', () => hub.removeBrowser(link)));
  });

  const heartbeat = setInterval(() => {
    for (const ws of [...workers.clients, ...pages.clients]) {
      if (!alive.get(ws)) { ws.terminate(); continue; }
      alive.set(ws, false);
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return {
    workers, pages,
    close: () => {
      clearInterval(heartbeat);
      for (const ws of [...workers.clients, ...pages.clients]) ws.terminate();
      workers.close();
      pages.close();
    },
  };
}
