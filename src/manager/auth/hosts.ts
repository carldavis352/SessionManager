// The names this manager answers to. A request for any other Host is refused (421), so a web page
// on another site whose name was pointed at this machine (DNS rebinding) cannot read or drive it.
// Allowed: the names in manager.json's publicNames, this machine's name, its tailnet name and
// addresses, localhost and the loopback addresses, and the address it listens on.
import type { IncomingMessage } from 'node:http';
import { hostname } from 'node:os';

/** A Host header (or an origin's host) as name and port. */
export function splitHost(host: string): { name: string; port?: string } | undefined {
  const m = host.trim().toLowerCase().match(/^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/);
  return m ? { name: m[1]!.replace(/\.$/, ''), ...(m[2] ? { port: m[2] } : {}) } : undefined;
}

/** Whether a peer is this machine (a proxy in front, such as `tailscale serve`). */
export function fromLoopback(req: IncomingMessage): boolean {
  const a = req.socket.remoteAddress ?? '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

/** Who is asking: the socket's address, or the client a proxy on this machine names in X-Forwarded-For. */
export function clientAddress(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? '';
  if (!fromLoopback(req)) return peer;
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').map(a => a.trim()).filter(Boolean).at(-1);
  return forwarded?.slice(0, 64) || peer;
}

export class Hosts {
  private names = new Set<string>();
  private port?: string;

  constructor(names: string[] = [], port?: number) {
    this.port = port === undefined ? undefined : String(port);
    this.add('localhost', '127.0.0.1', '[::1]', hostname(), ...names);
  }

  /** More names (the tailnet's, once Tailscale is up). */
  add(...names: (string | undefined)[]): void {
    for (const n of names) {
      if (!n) continue;
      const name = n.trim().toLowerCase().replace(/\.$/, '');
      this.names.add(name.includes(':') && !name.startsWith('[') ? `[${name}]` : name);
    }
  }

  setPort(port: number): void {
    this.port = String(port);
  }

  /** Whether a Host header names this manager: a name it answers to, on its port or the default one. */
  allows(host: string | undefined): boolean {
    const h = host ? splitHost(host) : undefined;
    if (!h || !this.names.has(h.name)) return false;
    return h.port === undefined || this.port === undefined || h.port === this.port;
  }
}
