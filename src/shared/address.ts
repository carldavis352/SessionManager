// Where a token may be sent. A token goes over plain http only to this machine or inside a
// tailnet (whose traffic WireGuard encrypts); anywhere else it needs https, unless the owner says
// otherwise. And addresses as they may be shown: never with a user name or password in them.

/** What a token looks like (the manager's tokens, an AI app's, a session's): no spaces, no control characters. */
export const TOKEN_PATTERN = /^[\w.~+/=-]{1,4096}$/;

/** The token in a file's (or stdin's) text: its first line, trimmed; undefined when that is not a token. */
export function tokenFromText(text: string): string | undefined {
  const line = text.replace(/^﻿/, '').split(/\r?\n/)[0]?.trim() ?? '';
  return TOKEN_PATTERN.test(line) ? line : undefined;
}

const hostOf = (url: URL) => url.hostname.toLowerCase().replace(/^\[|\]$/g, '');

/** This machine: localhost, 127.0.0.0/8, ::1. */
export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/** A tailnet address: 100.64.0.0/10, fd7a:115c:a1e0::/48, or a MagicDNS name (*.ts.net). */
export function isTailnetHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (v4) return Number(v4[1]) >= 64 && Number(v4[1]) <= 127;
  return h.startsWith('fd7a:115c:a1e0:') || h.endsWith('.ts.net');
}

/** An address without any user name or password, for messages. */
export function safeUrl(text: string): string {
  try {
    const url = new URL(text);
    url.username = '';
    url.password = '';
    return url.href.replace(/\/$/, '');
  } catch {
    return text.replace(/\/\/[^/@\s]*@/, '//');
  }
}

/** Whether the URL is on this machine (where manager.json's own token may go). */
export function isLoopbackUrl(text: string): boolean {
  try {
    return isLoopbackHost(hostOf(new URL(text)));
  } catch {
    return false;
  }
}

/** Why a token must not be sent to this address; undefined when it may. */
export function addressProblem(text: string, allowInsecure = false): string | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return `"${safeUrl(text).slice(0, 100)}" is not an address: give it like https://manager.example.ts.net.`;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `${safeUrl(text)} must start with http:// or https://.`;
  if (url.username || url.password) return `${safeUrl(text)}: put no user name or password in the manager's address.`;
  if (url.protocol === 'https:' || allowInsecure) return undefined;
  const host = hostOf(url);
  if (isLoopbackHost(host) || isTailnetHost(host)) return undefined;
  return `${safeUrl(text)} is plain http to a machine outside this computer and the tailnet, so the token could be read on the way. ` +
    'Use https, a Tailscale address (100.x.y.z or a name ending .ts.net), or allow it anyway with --allow-insecure (SM_ALLOW_INSECURE=1 for the tools).';
}

/** Why a request failed, without anything from the request itself (which can hold the token). */
export function failureReason(e: unknown): string {
  const err = e as Error & { cause?: { code?: unknown; errors?: { code?: unknown }[] } };
  if (err?.name === 'TimeoutError') return 'no answer in time';
  if (err?.name === 'AbortError') return 'stopped';
  const code = err?.cause?.code ?? err?.cause?.errors?.[0]?.code;
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test(code)) return code;
  const message = String((err?.cause as { message?: unknown } | undefined)?.message ?? '');
  if (/redirect/i.test(message)) return 'it answered with a redirect, which is not followed: give the address it redirects to';
  if (/bad port/i.test(message)) return 'that port is not allowed';
  return 'the connection failed';
}
