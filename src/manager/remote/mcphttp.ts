// MCP's Streamable HTTP transport (revision 2025-06-18, the one the stdio server speaks) at /mcp:
// each POST carries one JSON-RPC message. A request is answered with JSON, or, when the client
// accepts it, as a short Server-Sent Events stream (a tool call that waits for a session's reply
// sends keep-alive comments so proxies do not cut it off). Notifications and responses get 202.
// Stateless: no Mcp-Session-Id, so GET (a server-initiated stream) and DELETE answer 405.
//
// The caller is already authenticated; here its scopes decide which tools it sees and may run,
// and every request is written to the remote call log.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { missingScopes, toolsFor } from '../../mcp/scopes.ts';
import { PROTOCOL, SUPPORTED_PROTOCOLS, handleMessage, tools } from '../../mcp/server.ts';
import { readWithin } from './body.ts';
import type { Principal, RemoteAccess } from './index.ts';

/** The largest message taken (a prompt is at most 256 KB). */
export const MCP_BODY_LIMIT = 1024 * 1024;
const KEEPALIVE_MS = 15_000;

type Headers = Record<string, string>;

function rpcError(res: ServerResponse, status: number, headers: Headers, code: number, message: string, id: unknown = null): void {
  const body = JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
  res.writeHead(status, { ...headers, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) });
  res.end(body);
}

/** What the client said it takes. */
function accepts(req: IncomingMessage): { json: boolean; sse: boolean } {
  const accept = String(req.headers.accept ?? '*/*').toLowerCase();
  const any = accept.includes('*/*');
  return { json: any || accept.includes('application/json'), sse: accept.includes('text/event-stream') };
}

export async function handleMcp(req: IncomingMessage, res: ServerResponse, remote: RemoteAccess, principal: Principal, address: string, headers: Headers): Promise<void> {
  if (req.method !== 'POST') {
    res.writeHead(405, { ...headers, allow: 'POST', 'content-type': 'application/json' });
    return void res.end(JSON.stringify({ error: 'Only POST: this server offers no event stream of its own and keeps no sessions' }));
  }
  const version = req.headers['mcp-protocol-version'];
  if (version !== undefined && !SUPPORTED_PROTOCOLS.includes(String(version))) {
    return rpcError(res, 400, headers, -32600, `Unsupported MCP-Protocol-Version (supported: ${SUPPORTED_PROTOCOLS.join(', ')})`);
  }
  if (String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json') {
    return rpcError(res, 415, headers, -32600, 'Expected Content-Type: application/json');
  }
  const can = accepts(req);
  if (!can.json && !can.sse) return rpcError(res, 406, headers, -32600, 'Accept application/json or text/event-stream');

  let message: any;
  try {
    message = JSON.parse((await readWithin(req, MCP_BODY_LIMIT, 30_000)).toString('utf8'));
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 413) return rpcError(res, 413, headers, -32600, 'Message too large');
    if (status === 408) {
      // Not waited for any longer: the connection goes once this is said.
      res.once('finish', () => req.socket.destroy());
      return rpcError(res, 408, { ...headers, connection: 'close' }, -32600, 'The message took too long');
    }
    return rpcError(res, 400, headers, -32700, 'Parse error');
  }
  if (Array.isArray(message)) return rpcError(res, 400, headers, -32600, 'Batches are not supported in this protocol revision');
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') return rpcError(res, 400, headers, -32600, 'Invalid Request');

  const id = message.id;
  // A notification or a response: taken, nothing to answer.
  if (typeof message.method !== 'string' || id === undefined || id === null) {
    if (message.method === 'notifications/cancelled') remote.running.get(`${principal.id}\n${JSON.stringify(message.params?.requestId)}`)?.abort();
    res.writeHead(202, headers);
    return void res.end();
  }

  const toolName = message.method === 'tools/call' ? String(message.params?.name ?? '').slice(0, 60) : '';
  const call = toolName ? `tools/call ${toolName}` : String(message.method).slice(0, 60);
  const missing = toolName ? missingScopes(toolName, principal.scopes) : undefined;
  if (missing?.length) {
    remote.note(principal.name, call, address, `refused: needs ${missing.join(', ')}`);
    return rpcError(res, 403, {
      ...headers, 'www-authenticate': `Bearer error="insufficient_scope", scope="${[...principal.scopes, ...missing].join(' ')}", error_description="This connection was not given ${missing.join(' and ')}"`,
    }, -32001, `This connection was not given ${missing.join(' and ')}. The owner can connect it again with more.`, id);
  }

  const key = `${principal.id}\n${JSON.stringify(id)}`;
  const controller = new AbortController();
  remote.running.set(key, controller);
  // The client went away before the answer: the call is cancelled.
  res.on('close', () => { if (!res.writableEnded) controller.abort(); });

  const sse = can.sse && (!can.json || message.method === 'tools/call');
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  if (sse) {
    res.writeHead(200, { ...headers, 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    res.flushHeaders();
    keepAlive = setInterval(() => res.write(': keep-alive\n\n'), KEEPALIVE_MS);
  }
  try {
    const reply: any = await handleMessage(message, remote.api(principal, address), controller.signal, toolsFor(tools, principal.scopes));
    if (message.method === 'initialize' && reply?.result && !SUPPORTED_PROTOCOLS.includes(reply.result.protocolVersion)) reply.result.protocolVersion = PROTOCOL;
    const outcome = reply?.error ? `error: ${String(reply.error.message).slice(0, 120)}` : reply?.result?.isError ? 'tool said no' : 'ok';
    remote.note(principal.name, call, address, controller.signal.aborted ? 'cancelled' : outcome);
    if (controller.signal.aborted || res.destroyed) return;
    const body = JSON.stringify(reply);
    if (sse) {
      res.end(`event: message\ndata: ${body}\n\n`);
    } else {
      res.writeHead(200, { ...headers, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) });
      res.end(body);
    }
  } finally {
    clearInterval(keepAlive);
    if (remote.running.get(key) === controller) remote.running.delete(key);
  }
}
