#!/usr/bin/env node
// The session tools' MCP server, started by an AI app or CLI (Claude Code, Claude Desktop, Codex,
// Grok, Hermes…) as a local stdio server: one JSON-RPC message per line each way on stdin and
// stdout. Nothing else may be written to stdout. Settings: see client.ts (SM_URL, SM_TOKEN,
// SM_TOKEN_FILE, SM_CLIENT); docs/mcp.md says how each app is set up.
//
// When the app closes stdin, calls still in progress finish and the process ends by itself.
import { createInterface } from 'node:readline';
import { createApi, toolSettings } from './client.ts';
import { handleMessage } from './server.ts';

const api = createApi(await toolSettings());

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', line => {
  if (!line.trim()) return;
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
    return;
  }
  void handleMessage(message, api).then(reply => {
    if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
  }, (e: unknown) => {
    // Never a crash: say what went wrong on stderr, which the app logs.
    process.stderr.write(`session tools: ${(e as Error).message}\n`);
  });
});
