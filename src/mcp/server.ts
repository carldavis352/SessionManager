// The session manager as tools for an AI agent (Model Context Protocol, JSON-RPC 2.0 over stdio;
// no SDK). The agent sees and drives sessions through the same API as the dashboard, so everything
// it does shows up there. It cannot remove sessions, take over ones started outside the app, or
// type raw keys into a terminal. It works the owner's tasks (adds them, notes progress, moves them
// along), gives sessions the owner's skills and, when the owner asks, files repositories into
// companies and projects and writes skills. Renaming and deleting companies and projects, and
// deleting anything else, stay with the owner. Any AI CLI can be a session it starts, agy too;
// agy is only never the overseer itself.
import type { Api, Tool } from './tools/common.ts';
import { deviceTools } from './tools/devices.ts';
import { promptTools } from './tools/prompt.ts';
import { repoTools } from './tools/repos.ts';
import { sessionTools } from './tools/sessions.ts';
import { skillTools } from './tools/skills.ts';
import { taskTools } from './tools/tasks.ts';

export type { Api, Tool } from './tools/common.ts';
export { ApiError } from './tools/common.ts';
export { setReplyTiming } from './tools/prompt.ts';

/** Every tool, in the order an agent reads them: devices, repositories and work, sessions, skills. */
export const tools: Tool[] = [...deviceTools, ...repoTools, ...taskTools, ...sessionTools, ...promptTools, ...skillTools];

export const PROTOCOL = '2025-06-18';
/** The revisions whose tools work as these do (the HTTP transport refuses any other in MCP-Protocol-Version). */
export const SUPPORTED_PROTOCOLS: readonly string[] = ['2025-03-26', PROTOCOL, '2025-11-25'];
export const SERVER_NAME = 'session-manager';
const INSTRUCTIONS = 'See and run AI coding sessions on the owner\'s devices. Everything done here is visible in their dashboard.';

type Reply = { jsonrpc: '2.0'; id: unknown; result?: unknown; error?: { code: number; message: string } };

/**
 * Answers one JSON-RPC message of the Model Context Protocol. Returns nothing for notifications,
 * which get no reply, and for anything that is not a request. `offered`: the tools this caller may
 * see and run (remote access offers those its scopes cover); every tool unless said.
 */
export async function handleMessage(message: any, api: Api, signal?: AbortSignal, offered: Tool[] = tools): Promise<Reply | undefined> {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return undefined;
  const { id, method, params } = message;
  if (id === undefined || id === null) return undefined;
  const result = (value: unknown): Reply => ({ jsonrpc: '2.0', id, result: value });
  switch (method) {
    case 'initialize':
      return result({
        // Tools work the same in every revision, so agree to the one the client speaks.
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: '1.0.0' },
        instructions: INSTRUCTIONS,
      });
    case 'ping':
      return result({});
    case 'tools/list':
      return result({ tools: offered.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = offered.find(t => t.name === params?.name);
      if (!tool) return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${params?.name}` } };
      const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
      try {
        return result({ content: [{ type: 'text', text: await tool.run(args, api, signal) }] });
      } catch (e) {
        // A refusal (offline device, folder not approved, token taken back) is something the agent should read and react to.
        return result({ content: [{ type: 'text', text: (e as Error).message }], isError: true });
      }
    }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
}
