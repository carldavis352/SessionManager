// The worker's link to the manager. It never gives up: the worker may start before Tailscale (or the
// network, or the manager) is up, and must connect on its own once they are. Every message from the
// manager is checked before it is acted on; what is sent minds the socket's backlog (outbox.ts).
import { randomBytes } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import type { LookupFunction } from 'node:net';
import WebSocket from 'ws';
import type { ManagerMessage, WorkerMessage } from '../shared/protocol/index.ts';
import { checkManagerMessage, parseMessage } from '../shared/protocol/index.ts';
import { findTailnetIp, tailscaleStatus } from '../shared/tailscale.ts';
import type { TailscaleStatus } from '../shared/tailscale.ts';
import { Outbox } from './outbox.ts';
import type { OutboxOptions } from './outbox.ts';

interface LookupDeps {
  dns: typeof dnsLookup;
  status: () => Promise<TailscaleStatus | undefined>;
}

/**
 * DNS first, then Tailscale's own device list. A worker that starts before Tailscale can be left
 * with a cached "no such host" for the *.ts.net name for minutes after Tailscale connects; asking
 * tailscaled directly avoids waiting that out.
 */
export function createTailnetLookup(deps: LookupDeps = { dns: dnsLookup, status: tailscaleStatus }): LookupFunction {
  return (hostname, options, callback) => {
    const done = callback as (err: NodeJS.ErrnoException | null, address?: unknown, family?: number) => void;
    deps.dns(hostname, options, (err, address, family) => {
      if (!err) return done(null, address, family);
      deps.status().then(status => {
        const ip = status && findTailnetIp(status, hostname);
        if (!ip) return done(err);
        if (options.all) done(null, [{ address: ip, family: 4 }]);
        else done(null, ip, 4);
      }, () => done(err));
    });
  };
}

export interface ConnectionOptions {
  url: string;
  /** The device's own token once it has one, else the shared enrollment token (read on each connect). */
  token: string | (() => string);
  /** Builds the hello message; called on every (re)connect. */
  hello: () => Promise<WorkerMessage>;
  onConnected?: () => void;
  onMessage: (message: ManagerMessage) => void;
  /** A session's fresh snapshot, sent in place of output dropped while the link was backed up. */
  snapshot?: (sessionId: string) => { data: string; end: number } | undefined;
  log?: (line: string) => void;
  lookup?: LookupFunction;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  /** Used after the manager rejects the token, so a fixed config is picked up without hammering it. */
  rejectedBackoffMs?: number;
  /**
   * The manager refused the token: returns true when that was the device's own token and it was
   * dropped, so the next connect (at once) uses the shared token and waits for the owner's approval.
   */
  onRejected?: () => boolean;
  heartbeatMs?: number;
  outbox?: OutboxOptions;
}

/** Manager messages can carry a file (base64): room for the largest upload, and no more. */
const MAX_PAYLOAD = 64 * 1024 * 1024;

export class ManagerConnection {
  private options: ConnectionOptions;
  private socket?: WebSocket;
  private outbox?: Outbox;
  private backoff: number;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private lastProblem = '';
  private lastRefused = '';
  private failures = 0;

  constructor(options: ConnectionOptions) {
    this.options = options;
    this.backoff = options.minBackoffMs ?? 1_000;
  }

  get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  send(message: WorkerMessage): boolean {
    if (!this.connected || !this.outbox) return false;
    this.outbox.send(message);
    return true;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.outbox?.close();
    this.socket?.close();
  }

  private log(line: string): void {
    (this.options.log ?? console.log)(line);
  }

  /** Checks a frame from the manager; one that does not pass is refused (and answered when it asks for an answer). */
  private receive(ws: WebSocket, raw: WebSocket.RawData): void {
    const parsed = parseMessage<ManagerMessage>(String(raw), checkManagerMessage);
    if ('message' in parsed) return this.options.onMessage(parsed.message);
    // The reason only, never the frame (it may hold a file or a token); once per reason.
    if (parsed.problem !== this.lastRefused) {
      this.lastRefused = parsed.problem;
      this.log(`Refused a message from the manager: ${parsed.problem}`);
    }
    let requestId: unknown;
    try { requestId = JSON.parse(String(raw))?.requestId; } catch { /* not JSON */ }
    if (typeof requestId === 'string' && requestId.length <= 512 && ws === this.socket) {
      this.outbox?.send({ type: 'reply', requestId, ok: false, error: `Refused: ${parsed.problem}` });
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const ws = new WebSocket(this.options.url, {
      headers: { authorization: `Bearer ${typeof this.options.token === 'function' ? this.options.token() : this.options.token}` },
      handshakeTimeout: 10_000,
      lookup: this.options.lookup,
      // Compressing every small terminal frame costs more than it saves, and stalls the loop.
      perMessageDeflate: false,
      maxPayload: MAX_PAYLOAD,
    });
    let alive = true;
    let nonce: Buffer | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let rejected = false;
    // What the manager sends before hello has gone is acted on right after it, so its answers can go.
    let early: WebSocket.RawData[] | undefined = [];

    ws.on('open', async () => {
      let hello: WorkerMessage;
      try { hello = await this.options.hello(); } catch (e) {
        this.log(`Could not build hello: ${(e as Error).message}`);
        return ws.terminate();
      }
      if (ws.readyState !== WebSocket.OPEN || this.stopped) return;
      // Nothing else may be sent before hello, so only now are sends routed to this socket.
      this.socket = ws;
      // A link that stops draining is given up; the reconnect sends everything again.
      this.outbox = new Outbox(ws, id => this.options.snapshot?.(id), this.options.outbox, () => {
        this.log('The link to the manager is not taking what is sent; reconnecting.');
        ws.terminate();
      });
      this.backoff = this.options.minBackoffMs ?? 1_000;
      this.log(`Connected to the manager${this.failures ? ` after ${this.failures} failed attempts` : ''}`);
      this.failures = 0;
      this.lastProblem = '';
      ws.send(JSON.stringify(hello));
      const waiting = early ?? [];
      early = undefined;
      for (const raw of waiting) this.receive(ws, raw);
      this.options.onConnected?.();
      heartbeat = setInterval(() => {
        if (!alive) return ws.terminate();
        alive = false;
        nonce = randomBytes(8);
        ws.ping(nonce);
      }, this.options.heartbeatMs ?? 20_000);
    });
    // Only the answer to our own latest ping counts: pongs sent unasked cannot keep a dead link open.
    ws.on('pong', data => { if (nonce && Buffer.from(data).equals(nonce)) alive = true; });
    ws.on('message', raw => {
      if (!early) return this.receive(ws, raw);
      if (early.length < 1_000) early.push(raw);
    });
    ws.on('error', err => {
      this.failures++;
      rejected = /Unexpected server response: 40[13]/.test(err.message);
      if (rejected && this.options.onRejected?.()) {
        rejected = false;
        this.backoff = this.options.minBackoffMs ?? 1_000;
        return;
      }
      const problem = rejected
        ? 'The manager rejected the worker token. Check "token" in worker.json; retrying every minute.'
        : `Cannot reach the manager (${err.message}); retrying.`;
      // Only logged when the reason changes, so hours of waiting for Tailscale stay quiet.
      if (problem !== this.lastProblem) {
        this.lastProblem = problem;
        this.log(problem);
      }
    });
    ws.on('close', () => {
      clearInterval(heartbeat);
      if (this.socket === ws) {
        this.socket = undefined;
        this.outbox?.close();
        this.outbox = undefined;
        this.log('Disconnected from the manager; sessions keep running. Reconnecting...');
      }
      if (this.stopped) return;
      const delay = rejected ? (this.options.rejectedBackoffMs ?? 60_000) : this.backoff;
      this.retryTimer = setTimeout(() => this.connect(), delay);
      this.backoff = Math.min(this.backoff * 2, this.options.maxBackoffMs ?? 15_000);
    });
  }
}
