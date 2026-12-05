// Addresses the page links to. Pure: the page's own origin is passed in.

/**
 * An address this app opens: a web or mail address, or a path in this app (one that stays on this
 * very origin once the browser has read it: "/\other.example" or a path with a tab in it would
 * not). Anything else is no link at all.
 */
export function safeUrl(url: string, origin: string): string | undefined {
  const text = url.trim();
  let parsed: URL;
  try { parsed = new URL(text, origin); } catch { return undefined; }
  if (text.startsWith('/')) return parsed.origin === origin ? parsed.pathname + parsed.search + parsed.hash : undefined;
  return /^(https?:|mailto:)/i.test(text) && ['http:', 'https:', 'mailto:'].includes(parsed.protocol) ? parsed.href : undefined;
}

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, '');

/**
 * Where a link really goes, when its words look like an address somewhere else ("[bank.example](https://evil.example)"):
 * the host to show beside them. Undefined when the words are not an address or name the same host.
 */
export function hiddenHost(text: string, href: string): string | undefined {
  const words = text.trim();
  if (!/^(?:https?:\/\/)?(?:[\w-]+\.)+[a-z]{2,}(?:[:/?#]\S*)?$/i.test(words) || words.length > 2000) return undefined;
  let shown: URL;
  let real: URL;
  try {
    shown = new URL(/^https?:\/\//i.test(words) ? words : `http://${words}`);
    real = new URL(href);
  } catch {
    return undefined;
  }
  if (real.protocol === 'mailto:') return undefined;
  return bareHost(shown.hostname) === bareHost(real.hostname) ? undefined : real.hostname;
}
