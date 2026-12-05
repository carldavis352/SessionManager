// What each kind of token reaches. An AI app's token and a session's tools token never reach the
// owner's terminals, keys typed into sessions, the page socket, the password and tokens, or where
// files go on a device; prompts they send are marked as a tool's, and a shell escape is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { device, session, sid, until } from './manager-helpers.ts';
import { signIn, socketPage, socketWorker, startServer } from './manager-server-helpers.ts';

const workstation = device({
  sessionTools: true, uploads: true, attachFiles: true, uploadFolders: true, uploadFolder: '/home/alex/Downloads',
  clis: [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'tmux', path: '/usr/bin/tmux' }],
});
const terminal = session({ id: sid(9), provider: 'tmux', providerSessionId: 'main', cwd: '' });

async function setup() {
  const s = await startServer();
  const w = await socketWorker(s.port, workstation, [session(), terminal], m =>
    m.type === 'file' ? { file: '/home/alex/Downloads/shot.png' } : m.type === 'terminals' ? { terminals: [] } : undefined);
  await until(() => s.hub.state().sessions.length === 2);
  const cookie = await signIn(s.base);
  const owner = { cookie, origin: s.base };
  const made = await s.api('POST', '/api/access/tokens', { name: 'Helper app' }, false, owner);
  assert.equal(made.status, 201);
  const ai: string = made.json.token;
  assert.equal((await s.api('PUT', `/api/sessions/${sid(1)}/tools`, { on: true }, false, owner)).status, 200);
  const tools = s.hub.tokens.forSession(sid(1), 'dev-1', 'Claude on workstation');
  return { s, w, owner, ai, tools };
}

test('AI apps and sessions never reach terminals, keys, the page socket, access or upload folders', async () => {
  const { s, w, owner, ai, tools } = await setup();
  try {
    const refused: [string, string, unknown?][] = [
      ['GET', '/api/devices/dev-1/terminals'],
      ['DELETE', '/api/devices/dev-1/terminals/main'],
      ['POST', '/api/sessions', { deviceId: 'dev-1', provider: 'tmux' }],
      ['GET', `/api/sessions/${sid(9)}/screen`],
      ['GET', `/api/sessions/${sid(9)}/text`],
      ['POST', `/api/sessions/${sid(9)}/prompt`, { text: 'ls' }],
      ['POST', `/api/sessions/${sid(9)}/end`, {}],
      ['POST', `/api/sessions/${sid(1)}/input-line`, { paths: ['/home/alex/Downloads/shot.png'] }],
      ['GET', '/api/access'],
      ['PUT', '/api/access/password', { password: 'a-new-password' }],
      ['POST', '/api/access/tokens', { name: 'Another' }],
      ['DELETE', '/api/access/tokens/anything'],
      ['PUT', '/api/devices/dev-1/uploads', { folder: '/home/alex/projects' }],
      ['PUT', `/api/sessions/${sid(1)}/uploads`, { folder: '/home/alex/projects' }],
      ['PUT', `/api/sessions/${sid(1)}/tools`, { on: false }],
      ['DELETE', `/api/sessions/${sid(1)}`],
      ['POST', '/api/sessions/remove', { ids: [sid(1)] }],
    ];
    for (const token of [ai, tools]) {
      for (const [method, path, body] of refused) {
        const res = await s.api(method, path, body, token);
        assert.equal(res.status, 403, `${method} ${path} with ${token === ai ? 'an AI app' : 'a session'}'s token`);
      }
      await assert.rejects(socketPage(s.port, { authorization: `Bearer ${token}`, origin: s.base }), /refused 403/);
    }
    // What they may do still works.
    assert.equal((await s.api('GET', '/api/state', undefined, ai)).status, 200);
    assert.equal((await s.api('GET', `/api/sessions/${sid(1)}/screen`, undefined, tools)).status, 200);
    // The dashboard token (master key) may not give a session the tools either: only the page can.
    assert.equal((await s.api('PUT', `/api/sessions/${sid(1)}/tools`, { on: false })).status, 403);
    // The owner reaches them all.
    assert.equal((await s.api('GET', '/api/devices/dev-1/terminals', undefined, false, owner)).status, 200);
    void w;
  } finally { w.close(); await s.close(); }
});

test('a prompt says whether the owner typed it; a tool\'s may not start a shell command', async () => {
  const { s, w, owner, ai, tools } = await setup();
  try {
    assert.equal((await s.api('POST', `/api/sessions/${sid(1)}/prompt`, { text: 'from the page' }, false, owner)).status, 200);
    assert.equal((await s.api('POST', `/api/sessions/${sid(1)}/prompt`, { text: 'from an app' }, ai)).status, 200);
    assert.equal((await s.api('POST', `/api/sessions/${sid(1)}/prompt`, { text: 'from the API' })).status, 200);
    const prompts = w.received.filter(m => m.type === 'prompt') as { text: string; source?: string }[];
    assert.deepEqual(prompts.map(p => [p.text, p.source]), [['from the page', 'owner'], ['from an app', 'tool'], ['from the API', 'tool']]);
    await s.api('POST', '/api/sessions', { deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app', prompt: 'hi' }, false, owner);
    await s.api('POST', '/api/sessions', { deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app', prompt: 'hi' }, ai);
    const starts = w.received.filter(m => m.type === 'start') as { source?: string }[];
    assert.deepEqual(starts.map(m => m.source), ['owner', 'tool']);
    // A tool's prompt that a CLI would run as a command goes as words, after a plain first line; the owner's as typed.
    for (const token of [ai, tools, undefined]) assert.equal((await s.api('POST', `/api/sessions/${sid(1)}/prompt`, { text: '  !rm -rf ~' }, token)).status, 200);
    assert.equal((await s.api('POST', `/api/sessions/${sid(1)}/prompt`, { text: '!git status' }, false, owner)).status, 200);
    const last = (w.received.filter(m => m.type === 'prompt') as { text: string }[]).slice(-4).map(p => p.text);
    const asWords = `Prompt:${'\n'}  !rm -rf ~`;
    assert.deepEqual(last, [asWords, asWords, asWords, '!git status']);
  } finally { w.close(); await s.close(); }
});

test('upload folders are only ever inside what the device reported, and only saved paths are pasted', async () => {
  const { s, w, owner } = await setup();
  try {
    for (const folder of ['/etc', '/home/alex/.ssh', '/home/alex/projects/../.ssh', 'relative/path']) {
      const res = await s.api('PUT', '/api/devices/dev-1/uploads', { folder }, false, owner);
      assert.equal(res.status, 400, folder);
    }
    assert.equal((await s.api('PUT', '/api/devices/dev-1/uploads', { folder: '/home/alex/projects/shots' }, false, owner)).status, 200);
    assert.equal((await s.api('PUT', `/api/sessions/${sid(1)}/uploads`, { folder: '/home/alex/Downloads/app' }, false, owner)).status, 200);
    const saved = await s.api('POST', `/api/sessions/${sid(1)}/files`, { name: 'shot.png', data: 'iVBORw0KGgo=' }, false, owner);
    assert.equal(saved.status, 201);
    const file = w.received.find(m => m.type === 'file') as { folder?: string };
    assert.equal(file.folder, '/home/alex/Downloads/app');
    const other = await s.api('POST', `/api/sessions/${sid(1)}/input-line`, { paths: ['/home/alex/.ssh/id_ed25519'] }, false, owner);
    assert.equal(other.status, 400);
    const placed = await s.api('POST', `/api/sessions/${sid(1)}/input-line`, { paths: [saved.json.path] }, false, owner);
    assert.deepEqual(placed.json, { placed: true });
  } finally { w.close(); await s.close(); }
});
