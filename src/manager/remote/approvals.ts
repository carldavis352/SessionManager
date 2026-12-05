// How the owner approves a remote connection: nothing on the internet-facing side ever asks for a
// password, a token or a sign-in. The owner opens an approval window in the dashboard (Access →
// Remote AI connections, ten minutes by default). Only while it is open may an app register and
// ask for a connection. Each request waits, with a short matching code shown both on the app's
// page and in the dashboard, until the owner approves (choosing scopes) or denies it there; the
// app's page polls and is sent on with the code once answered. An approval closes the window; a
// few requests denied or left to run out close it too.
//
// Requests are capped per app and per address (the oldest goes first), and so are registrations
// per address in one window.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { RemoteRequestInfo, RemoteScope, RemoteWindowInfo } from '../../shared/protocol/index.ts';
import type { AuthRequest, OAuth } from './oauth.ts';
import { OAuthError } from './oauth.ts';

export const WINDOW_MINUTES = 10;
const MAX_WINDOW_MINUTES = 30;
/** How long a request waits for the owner. */
const REQUEST_MS = 10 * 60_000;
/** Requests waiting at once: per app, per address, in all. */
const PER_CLIENT = 3;
const PER_ADDRESS = 3;
const MAX_REQUESTS = 30;
/** Registrations in one window: per address, in all. */
const REGISTRATIONS_PER_ADDRESS = 5;
const REGISTRATIONS = 20;
/** Requests denied or run out before the window closes by itself. */
const FAILURES = 3;
/** An answered request's page may fetch its answer for this long. */
const ANSWERED_MS = 2 * 60_000;
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';

interface Waiting extends AuthRequest {
  id: string;
  /** The secret the app's page polls with. */
  poll: string;
  code: string;
  address: string;
  createdAt: number;
  expiresAt: number;
  /** Where the page goes once answered. */
  answer?: string;
}

interface Window extends RemoteWindowInfo {
  until: number;
  failures: number;
  registered: Map<string, number>;
  registrations: number;
}

export const matchingCode = (): string => Array.from({ length: 6 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');

export class Approvals {
  private oauth?: OAuth;
  private now: () => number;
  private current?: Window;
  private waiting = new Map<string, Waiting>();
  /** Told of each decision, for the log. */
  onDecision?: (r: { clientName: string; address: string }, outcome: string) => void;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  use(oauth: OAuth): void {
    this.oauth = oauth;
  }

  /** Opens (or opens again) the window, for `minutes`, naming the app expected and one more exact callback for it. */
  open(options: { minutes?: unknown; app?: unknown; redirectUri?: string }): RemoteWindowInfo {
    const minutes = options.minutes === undefined ? WINDOW_MINUTES : Number(options.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_WINDOW_MINUTES) throw new OAuthError('invalid_request', `minutes is a whole number from 1 to ${MAX_WINDOW_MINUTES}`);
    const app = typeof options.app === 'string' ? options.app.replace(/\p{C}/gu, '').trim().slice(0, 60) : '';
    const now = this.now();
    this.close();
    this.current = {
      openedAt: new Date(now).toISOString(), expiresAt: new Date(now + minutes * 60_000).toISOString(), until: now + minutes * 60_000,
      ...(app ? { app } : {}), ...(options.redirectUri ? { redirectUri: options.redirectUri } : {}),
      failures: 0, registered: new Map(), registrations: 0,
    };
    return this.window()!;
  }

  /** Closes the window: requests not answered yet are dropped (their pages say it ran out). */
  close(): void {
    this.current = undefined;
    for (const [id, w] of this.waiting) if (!w.answer) this.waiting.delete(id);
  }

  window(): RemoteWindowInfo | undefined {
    this.sweep();
    if (!this.current) return undefined;
    const { until: _u, failures: _f, registered: _r, registrations: _n, ...info } = this.current;
    return info;
  }

  /** The extra callback allowed while the window is open. */
  windowRedirect(): string | undefined {
    return this.window() ? this.current?.redirectUri : undefined;
  }

  /** Why an app may not register now; undefined when it may (and it is counted). */
  register(address: string): string | undefined {
    if (!this.window() || !this.current) return 'No connection is being allowed now: the owner opens one under Access → Remote AI connections.';
    const w = this.current;
    const mine = w.registered.get(address) ?? 0;
    if (mine >= REGISTRATIONS_PER_ADDRESS || w.registrations >= REGISTRATIONS) return 'Too many registrations in this window.';
    w.registered.set(address, mine + 1);
    w.registrations++;
    return undefined;
  }

  /** A checked request waits for the owner; returns the secret its page polls with. Undefined: no window is open. */
  add(r: AuthRequest, address: string): string | undefined {
    if (!this.window()) return undefined;
    const evictOldest = (same: (w: Waiting) => boolean, max: number) => {
      const list = [...this.waiting.values()].filter(w => !w.answer && same(w));
      for (const w of list.slice(0, Math.max(0, list.length - max + 1))) this.waiting.delete(w.id);
    };
    evictOldest(w => w.clientId === r.clientId, PER_CLIENT);
    evictOldest(w => w.address === address, PER_ADDRESS);
    evictOldest(() => true, MAX_REQUESTS);
    const now = this.now();
    const w: Waiting = { ...r, id: randomUUID(), poll: randomBytes(32).toString('base64url'), code: matchingCode(), address, createdAt: now, expiresAt: now + REQUEST_MS };
    this.waiting.set(w.id, w);
    return w.poll;
  }

  /** The requests waiting for the owner, oldest first. */
  list(): RemoteRequestInfo[] {
    this.sweep();
    return [...this.waiting.values()].filter(w => !w.answer).map(w => ({
      id: w.id, clientName: w.clientName, redirectUri: w.redirectUri, offered: w.offered, ticked: w.ticked, code: w.code, address: w.address,
      createdAt: new Date(w.createdAt).toISOString(), expiresAt: new Date(w.expiresAt).toISOString(),
    }));
  }

  /** The owner approved, with these scopes: a code goes to the app's page; the window closes. */
  approve(id: string, scopes: RemoteScope[]): void {
    const w = this.pending(id);
    w.answer = this.oauth!.issueCode(w, scopes);
    w.expiresAt = this.now() + ANSWERED_MS;
    this.onDecision?.(w, `approved: ${w.offered.filter(s => scopes.includes(s)).join(' ')}`);
    this.close();
  }

  deny(id: string): void {
    const w = this.pending(id);
    w.answer = this.oauth!.denied(w);
    w.expiresAt = this.now() + ANSWERED_MS;
    this.onDecision?.(w, 'denied');
    this.failed();
  }

  /** What the app's page shows: still waiting (with the code), or where to go now (once). Undefined: unknown or ran out. */
  poll(secret: string): { code: string; clientName: string } | { redirect: string } | undefined {
    this.sweep();
    const w = [...this.waiting.values()].find(x => x.poll === secret);
    if (!w) return undefined;
    if (!w.answer) return { code: w.code, clientName: w.clientName };
    this.waiting.delete(w.id);
    return { redirect: w.answer };
  }

  private pending(id: string): Waiting {
    this.sweep();
    const w = this.waiting.get(id);
    if (!w || w.answer) throw new OAuthError('invalid_request', 'That request ran out or was answered already.');
    if (!this.oauth) throw new OAuthError('invalid_request', 'Remote access is not running.');
    return w;
  }

  private failed(): void {
    if (this.current && ++this.current.failures >= FAILURES) this.close();
  }

  /** Forgets what ran out: a request nobody answered counts against the window, which itself may run out. */
  private sweep(): void {
    const now = this.now();
    if (this.current && this.current.until <= now) this.close();
    for (const [id, w] of this.waiting) {
      if (w.expiresAt > now) continue;
      this.waiting.delete(id);
      if (!w.answer) {
        this.onDecision?.(w, 'ran out');
        this.failed();
      }
    }
  }
}
