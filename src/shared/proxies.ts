// The reverse proxies on other computers whose forwarding headers the manager believes (manager.json
// "trustedProxies"): single addresses or ranges, IPv4 or IPv6. A proxy on this machine (loopback) is
// believed without being listed, as before.
import { BlockList, isIP } from 'node:net';

/** The widest ranges taken: wider would believe whole swathes of the internet. */
const MIN_PREFIX = { ipv4: 8, ipv6: 16 } as const;

type Range = { address: string; prefix?: number; family: 'ipv4' | 'ipv6' };

/**
 * An address or a range as written ("192.168.1.5", "10.0.10.0/24", "fd00::/8"), or undefined when
 * it is neither or is not one to believe: wider than /8 (IPv4) or /16 (IPv6), an IPv6 range that
 * holds every IPv4 address written as IPv6 (::ffff:0:0/96), loopback (a proxy on this machine is
 * believed already, and its X-Forwarded-For only with "trustProxy"), the unspecified address, or
 * a zone (%eth0, which would be ignored).
 */
export function proxyRange(text: string): Range | undefined {
  const m = /^([0-9a-fA-F:.]+)(?:\/(\d{1,3}))?$/.exec(text.trim());
  if (!m) return undefined;
  const v = isIP(m[1]!);
  if (!v) return undefined;
  const family = v === 4 ? 'ipv4' : 'ipv6';
  const prefix = m[2] === undefined ? undefined : Number(m[2]);
  if (prefix !== undefined && (prefix < MIN_PREFIX[family] || prefix > (v === 4 ? 32 : 128))) return undefined;
  const range: Range = { address: m[1]!, ...(prefix !== undefined ? { prefix } : {}), family };
  const one = matcher([range]);
  if (['127.0.0.1', '0.0.0.0'].some(a => one.check(a, 'ipv4')) || ['::1', '::'].some(a => one.check(a, 'ipv6'))) return undefined;
  if (family === 'ipv6' && (prefix ?? 128) <= 96 && one.check('::ffff:0:0', 'ipv6')) return undefined;
  return range;
}

function matcher(ranges: Range[]): BlockList {
  const list = new BlockList();
  for (const r of ranges) {
    if (r.prefix === undefined) list.addAddress(r.address, r.family);
    else list.addSubnet(r.address, r.prefix, r.family);
  }
  return list;
}

/** The list as one BlockList (used here only as an address matcher). Entries not understood are skipped: config checks them. */
export function proxyList(entries: readonly string[]): BlockList {
  return matcher(entries.map(proxyRange).filter((r): r is Range => !!r));
}

/** A peer's address as the list compares it: an IPv4 address written as IPv6 (::ffff:a.b.c.d) is the IPv4 one. */
export function plainAddress(address: string): string {
  const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  return m ? m[1]! : address;
}

export function inList(list: BlockList, address: string): boolean {
  const a = plainAddress(address);
  const v = isIP(a);
  return v !== 0 && list.check(a, v === 4 ? 'ipv4' : 'ipv6');
}
