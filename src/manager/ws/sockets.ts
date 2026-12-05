// The two WebSockets: /worker for workers (the worker token) and /ui for dashboard pages (a
// browser's sign-in or the dashboard token, from this site only). Every frame is checked before
// the hub sees it. No permessage-deflate on terminal traffic: compressing each small frame costs
// more than it saves; a page's large state messages are compressed from 16 KB up.
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { BrowserMessage, WorkerMessage } from '../../shared/protocol/index.ts';
import { checkBrowserMessage, checkWorkerMessage, parseMessage } from '../../shared/protocol/index.ts';
import { encodeOutputFrame } from '../../shared/protocol/frames.ts';
import { safeEqual } from '../auth/compare.ts';
import { bearer, grantOf, sameOrigin } from '../auth/grant.ts';
import type { Hub } from '../hub/index.ts';
import type { BrowserLink, WorkerLink } from '../hub/types.ts';

/** A worker's frames carry a file or a whole conversation at most. */
const WORKER_PAYLOAD = 64 * 1024 * 1024;
/** A page sends keys and small requests. */
const PAGE_PAYLOAD = 256 * 1024;
const HEARTBEAT_MS = 30_000;

export interface Sockets {
  close(): void;
  readonly workers: WebSocketServer;
  readonly pages: WebSocketServer;
}

export function attachSockets(server: Server, hub: Hub, tokens: { workerToken: string; dashboardToken: string }, log: (line: string) => void = console.log): Sockets {
  const workers = new WebSocketServer({ noServer: true, maxPayload: WORKER_PAYLOAD, perMessageDeflate: false });
  const pages = new WebSocketServer({ noServer: true, maxPayload: PAGE_PAYLOAD, perMessageDeflate: { threshold: 16 * 1024 } });
  const alive = new WeakMap<WebSocket, boolean>();
  const track = (ws: WebSocket) => {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    ws.on('error', () => {});
  };

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const refuse = (code: number) => {
      socket.write(`HTTP/1.1 ${code} ${code === 401 ? 'Unauthorized' : code === 403 ? 'Forbidden' : 'Not Found'}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    if (path === '/worker') {
      if (!safeEqual(bearer(req) ?? '', tokens.workerToken)) return refuse(401);
      return workers.handleUpgrade(req, socket, head, ws => workers.emit('connection', ws, req));
    }
    if (path === '/ui') {
      // Cookies ride along on cross-site handshakes: the page must be this site's. Keys are typed
      // through this socket, so no AI app's or session's token opens it.
      const grant = grantOf(req, tokens.dashboardToken, hub.tokens);
      if (!grant) return refuse(401);
      if ((grant.kind !== 'master' && grant.kind !== 'browser') || !sameOrigin(req)) return refuse(403);
      return pages.handleUpgrade(req, socket, head, ws => pages.emit('connection', ws, req));
    }
    refuse(404);
  });

  let lastRefused = '';
  workers.on('connection', (ws: WebSocket) => {
    track(ws);
    const link: WorkerLink = {
      send: m => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); },
      close: () => ws.close(),
    };
    ws.on('message', raw => {
      const parsed = parseMessage<WorkerMessage>(String(raw), checkWorkerMessage);
      if ('problem' in parsed) {
        // The reason only, never the frame; once per reason.
        if (parsed.problem !== lastRefused) log(`Refused a message from a worker: ${(lastRefused = parsed.problem)}`);
        return;
      }
      try { hub.workerMessage(link, parsed.message); } catch (e) { console.error('A worker message failed', e); }
    });
    ws.on('close', () => hub.workerClosed(link));
  });

  pages.on('connection', (ws: WebSocket) => {
    track(ws);
    const link: BrowserLink = {
      send: m => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); },
      output: (sessionId, data) => { if (ws.readyState === WebSocket.OPEN) ws.send(encodeOutputFrame(sessionId, data), { binary: true, compress: false }); },
      buffered: () => ws.bufferedAmount,
    };
    hub.addBrowser(link);
    ws.on('message', (raw, binary) => {
      if (binary) return;
      const parsed = parseMessage<BrowserMessage>(String(raw), checkBrowserMessage);
      if ('message' in parsed) hub.browserMessage(link, parsed.message);
    });
    ws.on('close', () => hub.removeBrowser(link));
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
