// One MCP server's table in a TOML settings file (Codex's and Grok's config.toml): found, taken
// out and put in without touching anything else in the file, its line endings and multi-line
// strings included. A server defined another way (inline, or as dotted keys) is not guessed at:
// the file is left alone and the person told where.

export interface TomlServer {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Seconds a call may take: send_prompt waits up to nine minutes for a reply. */
  toolTimeoutSec?: number;
}

/** A TOML basic string (JSON's escapes are TOML's). */
export const tomlString = (text: string): string => JSON.stringify(text);

/** A table or key path as written, without spaces or quotes: `mcp_servers . "sessions"` → `mcp_servers.sessions`. */
const keyPath = (text: string) => text.replace(/\s+/g, '').replace(/["']/g, '');

interface Line {
  /** The line with its ending. */
  raw: string;
  /** The table it is in ('' before any). */
  table: string;
  header: boolean;
  /** Starts inside a multi-line string (part of a value, not a key or header). */
  continued: boolean;
}

type Mode = 'none' | 'basic' | 'literal';

/** Where a line leaves the multi-line string state, skipping comments and one-line strings. */
function scan(line: string, mode: Mode): Mode {
  let i = 0;
  while (i < line.length) {
    if (mode === 'basic') {
      if (line[i] === '\\') { i += 2; continue; }
      if (line.startsWith('"""', i)) { mode = 'none'; i += 3; continue; }
      i++;
      continue;
    }
    if (mode === 'literal') {
      if (line.startsWith("'''", i)) { mode = 'none'; i += 3; continue; }
      i++;
      continue;
    }
    const c = line[i];
    if (c === '#') break;
    if (line.startsWith('"""', i)) { mode = 'basic'; i += 3; continue; }
    if (line.startsWith("'''", i)) { mode = 'literal'; i += 3; continue; }
    if (c === '"') {
      i++;
      while (i < line.length && line[i] !== '"') i += line[i] === '\\' ? 2 : 1;
      i++;
      continue;
    }
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      i = end < 0 ? line.length : end + 1;
      continue;
    }
    i++;
  }
  return mode;
}

const HEADER = /^\s*\[(\[?)\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/;

function lines(text: string): Line[] {
  const out: Line[] = [];
  let mode: Mode = 'none';
  let table = '';
  for (const raw of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const body = raw.replace(/\r?\n$/, '');
    const continued = mode !== 'none';
    const h = continued ? null : HEADER.exec(body);
    if (h) table = (h[1] ? '[[' : '') + keyPath(h[2]!);
    out.push({ raw, table, header: !!h, continued });
    mode = scan(body, mode);
  }
  if (mode !== 'none') throw new Error('a multi-line string in it is not closed, so it was left as it is.');
  return out;
}

/** The TOML text with `[mcp_servers.<name>]` (and its sub-tables) taken out, and then `server`'s table put at the end. */
export function tomlWithServer(text: string, name: string, server: TomlServer | undefined): string {
  const own = `mcp_servers.${name}`;
  const all = lines(text);
  const ours = (l: Line) => l.table === own || l.table.startsWith(`${own}.`);
  all.forEach((l, i) => {
    if (l.continued || l.header) {
      if (l.header && l.table.startsWith('[[') && keyPath(l.table.slice(2)).startsWith(own)) {
        throw new Error(`line ${i + 1} makes "${name}" a list of tables ([[${own}]]): take it out by hand, then run this again.`);
      }
      return;
    }
    const key = /^\s*([\w."' -]+?)\s*=/.exec(l.raw)?.[1];
    if (!key) return;
    const path = keyPath(`${l.table && !l.table.startsWith('[[') ? `${l.table}.` : ''}${key}`);
    const inline = path === 'mcp_servers' && new RegExp(`["']?\\b${name}\\b["']?\\s*=`).test(l.raw);
    if (!ours(l) && (path === own || path.startsWith(`${own}.`) || inline)) {
      throw new Error(`line ${i + 1} already defines the "${name}" server in another form (${l.raw.trim().slice(0, 60)}): take that out by hand, then run this again.`);
    }
  });
  const kept = all.filter(l => !ours(l)).map(l => l.raw);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let rest = kept.join('');
  // Taken from the end of the file: the blank line put before it goes too.
  if (!server) return all.length && ours(all.at(-1)!) ? rest.replace(/(\r?\n)[ \t]*\r?\n$/, '$1') : rest;
  if (rest && !rest.endsWith('\n')) rest += eol;
  if (rest && !/(?:^|\n)[ \t]*\r?\n$/.test(rest)) rest += eol;
  const table = [
    `[${own}]`,
    `command = ${tomlString(server.command)}`,
    `args = [${server.args.map(tomlString).join(', ')}]`,
    ...(server.toolTimeoutSec ? [`tool_timeout_sec = ${server.toolTimeoutSec}`] : []),
    `env = { ${Object.entries(server.env).map(([k, v]) => `${k} = ${tomlString(v)}`).join(', ')} }`,
  ];
  return rest + table.join(eol) + eol;
}

/** Whether the text has `[mcp_servers.<name>]`: for doctor. */
export function hasTomlServer(text: string, name: string): boolean {
  try {
    return lines(text).some(l => l.header && l.table === `mcp_servers.${name}`);
  } catch {
    return false;
  }
}
