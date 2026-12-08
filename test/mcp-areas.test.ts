// The session tools a session is offered when the owner gave it only some parts of them, and that
// those tools work against a manager that cuts down what such a token reaches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ToolAccess } from '../src/shared/protocol/index.ts';
import { TOOL_AREAS } from '../src/shared/protocol/index.ts';
import { TOOL_AREAS_NEEDED, offeredTools, toolsForAccess } from '../src/mcp/areas.ts';
import { createApi } from '../src/mcp/client.ts';
import { ApiError, handleMessage, tools } from '../src/mcp/server.ts';
import type { Api } from '../src/mcp/server.ts';
import { TOOL_SCOPES } from '../src/mcp/scopes.ts';
import { sid } from './manager-helpers.ts';
import { device, session, start, worker } from './toolaccess-helpers.ts';

const names = (list: { name: string }[]) => list.map(t => t.name).sort();

test('every tool is placed in a part on purpose, as for remote access', () => {
  assert.deepEqual(Object.keys(TOOL_AREAS_NEEDED).sort(), names(tools));
  assert.deepEqual(Object.keys(TOOL_AREAS_NEEDED).sort(), Object.keys(TOOL_SCOPES).sort());
  for (const [tool, areas] of Object.entries(TOOL_AREAS_NEEDED)) for (const a of areas) assert.ok(TOOL_AREAS.includes(a), `${tool}: ${a}`);
});

test('a session is offered only the tools its parts cover', () => {
  const tasksOnly: ToolAccess = { areas: ['tasks:read', 'tasks:write'] };
  assert.deepEqual(names(toolsForAccess(tools, tasksOnly)),
    ['add_company', 'add_project', 'add_task', 'list_companies', 'list_skills', 'list_tasks', 'read_skill', 'read_task', 'update_task']);
  assert.deepEqual(names(toolsForAccess(tools, { areas: ['sessions:read'] })),
    ['find_folders', 'list_devices', 'list_repos', 'list_sessions', 'list_skills', 'read_session', 'read_skill']);
  assert.ok(names(toolsForAccess(tools, { areas: ['sessions:read', 'tasks:read', 'tasks:write'] })).includes('file_repos'));
  assert.ok(!names(toolsForAccess(tools, { areas: ['tasks:read', 'tasks:write', 'sessions:read'] })).includes('continue_task'));
  assert.equal(toolsForAccess(tools, { areas: [...TOOL_AREAS] }).length, tools.length);
});

test('who the token is decides what is offered; an older manager offers everything', async () => {
  const me = (answer: unknown): Api => async (_m, path) => { if (path === '/api/me') return answer; throw new Error(path); };
  assert.deepEqual(names((await offeredTools(me({ kind: 'session', sessionId: 's', access: { areas: ['skills:write'] } }), tools)).tools),
    ['list_skills', 'read_skill', 'save_skill']);
  assert.equal((await offeredTools(me({ kind: 'session', sessionId: 's' }), tools)).tools.length, tools.length);
  assert.equal((await offeredTools(me({ kind: 'master' }), tools)).tools.length, tools.length);
  const old = await offeredTools(async () => { throw new ApiError(404, 'Not found'); }, tools);
  assert.deepEqual([old.tools.length, old.known], [tools.length, false]);
});

test('with tasks only, the tools it is offered work against the manager, and the others are refused there too', async () => {
  const s = await start();
  try {
    const w = worker(s.hub);
    w.hello(device(), [session(), session({ id: sid(2), providerSessionId: 'p-2' })]);
    const acme = (await s.send('POST', '/api/companies', 'master', { name: 'Acme Co' })).json;
    await s.send('POST', '/api/tasks', 'master', { companyId: acme.id, title: 'Write the docs' });
    await s.give(sid(1), { areas: ['tasks:write'] });
    const api = createApi({ url: s.base, token: w.tokens()![sid(1)]!, client: 'test' });
    const { tools: offered } = await offeredTools(api, tools);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const reply = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, api, undefined, offered);
      return reply as { result?: { content: { text: string }[]; isError?: boolean }; error?: { message: string } };
    };
    const listed = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, api, undefined, offered) as { result: { tools: { name: string }[] } };
    assert.ok(!listed.result.tools.some(t => t.name === 'list_sessions'));

    for (const [name, args] of [['list_companies', {}], ['list_tasks', {}], ['read_task', { task: 1 }], ['list_skills', {}]] as const) {
      const reply = await call(name, args);
      assert.equal(reply.result?.isError, undefined, `${name}: ${reply.result?.content[0]?.text}`);
    }
    assert.match((await call('list_tasks')).result!.content[0]!.text, /Write the docs/);
    assert.match((await call('list_sessions')).error!.message, /Unknown tool/);
    // Asked directly, the manager refuses what it was not given.
    await assert.rejects(api('GET', '/api/repos'), /See sessions/);
  } finally { await s.close(); }
});
