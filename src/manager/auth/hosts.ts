// The names this manager answers to. A request for any other host name is refused (421), so a page
// on another site whose name was pointed at this machine (DNS rebinding) cannot read or drive it.
// Names are compared without their port: rebinding is about the name. Allowed: manager.json's
// publicNames, this machine's name, its tailnet name and addresses (from `tailscale status` and
// this machine's own Tailscale addresses, IPv4 and IPv6), localhost and the loopback addresses.
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import type { BlockList } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { inList, proxyList } from '../../shared/proxies.ts';

/** A Host header (or an origin's host) as name and port; names lower-case, IPv6 in brackets. */
export function splitHost(host: string): { name: string; port?: string } | undefined {
  const m = host.trim().toLowerCase().match(/^(\[[0-9a-f:.]+\]|[^:[\]\s/]+)(?::(\d{1,5}))?$/);
  return m ? { name: m[1]!.replace(/\.$/, ''), ...(m[2] ? { port: m[2] } : {}) } : undefined;
}

/** Whether a peer is this machine (a proxy in front, such as `tailscale serve`). */
export function fromLoopback(req: IncomingMessage): boolean {
  const a = req.socket.remoteAddress ?? '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

/**
 * Whether X-Forwarded-For from a proxy on this machine is believed (manager.json "trustProxy"). Off by
 * default: `tailscale serve --tcp` passes connections on without it, so any client could set it.
 */
let proxyTrusted = false;
export function trustProxy(on: boolean): void {
  proxyTrusted = on;
}

/** Reverse proxies on other computers the owner listed (manager.json "trustedProxies"); none by default. */
let listed: BlockList | undefined;
export function trustProxies(entries: readonly string[] | undefined): void {
  listed = entries?.length ? proxyList(entries) : undefined;
}

/** Whether a peer is a reverse proxy on another computer that the owner listed. */
export function fromListedProxy(req: IncomingMessage): boolean {
  return !!listed && inList(listed, req.socket.remoteAddress ?? '');
}

/** Whether a peer's forwarding headers (X-Forwarded-Proto, -Host) are believed: a proxy on this machine, or a listed one. */
export function fromProxy(req: IncomingMessage): boolean {
  return fromLoopback(req) || fromListedProxy(req);
}

/**
 * Who is asking: the socket's address, or (only with "trustProxy") the client a proxy names in
 * X-Forwarded-For: a proxy on this machine, or (unless `listedToo` is false: the remote-access
 * listener keeps to this machine's) a listed one. The header is read from the right, past the
 * listed proxies in it, to the first address a proxy we believe saw; anything not an address is
 * not believed.
 */
export function clientAddress(req: IncomingMessage, trusted = proxyTrusted, listedToo = true): string {
  const peer = req.socket.remoteAddress ?? '';
  if (!trusted || !(fromLoopback(req) || (listedToo && fromListedProxy(req)))) return peer;
  const chain = String(req.headers['x-forwarded-for'] ?? '').split(',').map(a => a.trim()).filter(Boolean);
  for (let i = chain.length - 1; i >= 0; i--) {
    const a = chain[i]!;
    if (!isIP(a)) return peer;
    if (!(listedToo && listed && inList(listed, a))) return a;
  }
  return peer;
}

/**
 * The name a listed proxy on another computer says the browser asked for (X-Forwarded-Host) is one
 * this manager answers to, as the Host header must be: else a proxy with a catch-all site would let
 * any name through (DNS rebinding). A proxy on this machine is left as it was (`tailscale serve`).
 */
export function forwardedHostAllowed(req: IncomingMessage, hosts: Hosts): boolean {
  const forwarded = !fromLoopback(req) && fromListedProxy(req) ? String(req.headers['x-forwarded-host'] ?? '').split(',')[0]?.trim() : '';
  return !forwarded || hosts.allows(forwarded);
}

/** Tailscale's address ranges: 100.64.0.0/10 and fd7a:115c:a1e0::/48. */
const TAILNET_V4 = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const TAILNET_V6 = /^fd7a:115c:a1e0:/i;

/** This machine's own Tailscale addresses, as its network interfaces have them. */
export function tailnetAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (TAILNET_V4.test(a.address) || TAILNET_V6.test(a.address)) out.push(a.address);
  }
  return out;
}

export class Hosts {
  private names = new Set<string>();

  constructor(names: string[] = []) {
    this.add('localhost', '127.0.0.1', '::1', hostname(), ...names, ...tailnetAddresses());
  }

  /** More names or addresses (with or without a port). */
  add(...names: (string | undefined)[]): void {
    for (const n of names) {
      if (!n) continue;
      const bare = n.trim().toLowerCase();
      // An IPv6 address alone; otherwise a host, maybe with a port.
      const name = /^[0-9a-f:]+$/.test(bare) && bare.includes(':') ? `[${bare}]` : splitHost(bare)?.name;
      if (name && name !== '0.0.0.0' && name !== '[::]') this.names.add(name);
    }
  }

  /** Whether a Host header names this manager (on any port). */
  allows(host: string | undefined): boolean {
    const h = host ? splitHost(host) : undefined;
    return !!h && this.names.has(h.name);
  }
}
