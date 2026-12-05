#!/usr/bin/env node
// The session tools' MCP server, started by an AI app or CLI (Claude Code, Claude Desktop, Codex,
// Grok, Hermes…) as a local stdio server: one JSON-RPC message per line each way on stdin and
// stdout. Nothing else may be written to stdout. Settings: see client.ts (SM_URL, SM_TOKEN,
// SM_TOKEN_FILE, SM_CLIENT); docs/mcp.md says how each app is set up.
//
// When the app closes stdin, calls still in progress finish and the process ends by itself.
import { createApi, toolSettings } from './client.ts';
import { handleMessage } from './server.ts';
import { LineReader } from './lines.ts';

const api = createApi(await toolSettings());
const write = (reply: unknown) => process.stdout.write(`${JSON.stringify(reply)}\n`);
/** Calls in progress, by request id, so the app can cancel one (notifications/cancelled). */
const running = new Map<unknown, AbortController>();

function onLine(line: string): void {
  if (!line.trim()) return;
  let message: any;
  try {
    message = JSON.parse(line);
  } catch {
    write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  if (message?.method === 'notifications/cancelled') {
    running.get(message.params?.requestId)?.abort();
    return;
  }
  const id = message?.id;
  const controller = new AbortController();
  if (id !== undefined && id !== null) running.set(id, controller);
  void handleMessage(message, api, controller.signal).then(reply => {
    // A cancelled request gets no answer.
    if (reply && !controller.signal.aborted) write(reply);
  }, (e: unknown) => {
    // Never a crash: say what went wrong on stderr, which the app logs.
    process.stderr.write(`session tools: ${(e as Error).message}\n`);
  }).finally(() => { if (running.get(id) === controller) running.delete(id); });
}

const reader = new LineReader(onLine, () => {
  // A line this long is not a message: say so once and stop, rather than hold it all in memory.
  write({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Message too large' } });
  process.exitCode = 1;
  process.stdin.destroy();
});
process.stdin.on('data', (chunk: Buffer) => reader.push(chunk));
process.stdin.on('end', () => reader.end());
