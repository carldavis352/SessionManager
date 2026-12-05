// The Repos API on the manager, against a fake worker: what each route asks the device, what is
// checked before anything is sent, who may change a repository, and what pages are told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ManagerMessage, RepoAsk, RepoInfo } from '../src/shared/protocol/index.ts';
import { device, session, sid, until } from './manager-helpers.ts';
import { signIn, socketPage, socketWorker, startServer } from './manager-server-helpers.ts';

const CAN = {
  repos: true, commits: true, sync: true, findFiles: true, createFiles: true, discardChanges: true,
  switchBranches: true, discardLeft: true, compareBranches: true, commitEmail: true,
} as const;
const API = '/home/alex/projects/acme/api';
const listed: RepoInfo[] = [
  { path: API, name: 'api', group: 'acme', remote: 'https://github.com/acme-co/api.git', branch: 'main', changed: 2, ahead: 1, behind: 0 },
  { path: '/home/alex/projects/notes', name: 'notes', changed: 0 },
];

type Repo = Extract<ManagerMessage, { type: 'repo' }>;

async function setup(over = {}) {
  const s = await startServer();
  const asked: ManagerMessage[] = [];
  const w = await socketWorker(s.port, device({ ...CAN, ...over }), [session({ cwd: `${API}/src` })], m => {
    asked.push(m);
    if (m.type === 'repos') return { repos: listed };
    if (m.type !== 'repo') return undefined;
    const ask = m.ask;
    switch (ask.what) {
      case 'status': return { repo: { info: listed[0], changes: [{ path: 'src/a.ts', kind: 'modified' }, { path: 'notes.md', kind: 'untracked' }] } };
      case 'log': return { repo: { commits: [{ hash: 'a'.repeat(40), subject: 'Recent', author: 'Test', at: new Date().toISOString() }, { hash: 'b'.repeat(40), subject: 'Old', author: 'Test', at: '2020-01-01T00:00:00Z' }] } };
      case 'commit': return { repo: { message: 'Recent', changes: [{ path: 'src/b.ts', kind: 'added' }] } };
      case 'write': return { repo: { file: { path: ask.file, version: 'v2' } } };
      case 'discard': return { repo: { discarded: ask.files.map(f => f.path) } };
      case 'draft': return { repo: { message: 'Add a thing' } };
      default: return { repo: { said: `did ${ask.what}` } };
    }
  });
  const cookie = await signIn(s.base);
  const owner = { cookie, origin: s.base };
  const repoAsks = () => asked.filter((m): m is Repo => m.type === 'repo').map(m => m.ask);
  return { s, w, owner, asked, repoAsks };
}

test('the board lists every device\'s repositories by company, kept a moment, and fresh asks again', async () => {
  const { s, w, owner, asked } = await setup();
  try {
    const board = await s.api('GET', '/api/repos', undefined, false, owner);
    assert.equal(board.status, 200);
    assert.deepEqual(board.json.companies.map((c: { name: string; repos: { key: string }[] }) => [c.name, c.repos.map(r => r.key)]),
      [['Other', ['github.com/acme-co/api', 'dev-1:/home/alex/projects/notes']]]);
    assert.deepEqual(board.json.devices, [{ deviceId: 'dev-1' }]);
    await s.api('GET', '/api/repos', undefined, false, owner);
    assert.equal(asked.filter(m => m.type === 'repos').length, 1);
    await s.api('GET', '/api/repos?fresh=1', undefined, false, owner);
    const lists = asked.filter((m): m is Extract<ManagerMessage, { type: 'repos' }> => m.type === 'repos');
    assert.deepEqual(lists.map(m => m.fresh), [undefined, true]);
    // Filing with the AI's help works from the same board.
    assert.deepEqual(await s.hub.filing.board?.(), board.json);
  } finally {
    w.close();
    await s.close();
  }
});

test('reads go to the device as asked; anything that is not a read, a path, a ref or a hash is refused before it is sent', async () => {
  const { s, w, owner, repoAsks } = await setup();
  try {
    const get = (query: string) => s.api('GET', `/api/devices/dev-1/repo?path=${encodeURIComponent(API)}&${query}`, undefined, false, owner);
    assert.equal((await get('what=status')).status, 200);
    assert.equal((await get('what=log&limit=20&skip=40')).status, 200);
    assert.equal((await get('what=read&file=src%2Fa.ts&watch=1')).status, 200);
    assert.equal((await get(`what=read&file=src%2Fa.ts&rev=${'c'.repeat(40)}%5E`)).status, 200);
    assert.equal((await get('what=compare&base=main&head=origin%2Ffeature')).status, 200);
    assert.deepEqual(repoAsks(), [
      { what: 'status' }, { what: 'log', limit: 20, skip: 40 }, { what: 'read', file: 'src/a.ts', watch: true },
      { what: 'read', file: 'src/a.ts', rev: `${'c'.repeat(40)}^` }, { what: 'compare', base: 'main', head: 'origin/feature' },
    ] as RepoAsk[]);

    const refused: [string, number][] = [
      ['what=write&file=a', 405], ['what=newCommit', 405], ['', 400],
      ['what=read&file=a&rev=--output%3Dx', 400], ['what=commit&hash=HEAD%3B%20rm', 400], ['what=compare&base=-x&head=main', 400],
      ['what=log&limit=abc', 400], ['what=compare&base=a..b&head=main', 400],
    ];
    for (const [query, status] of refused) assert.equal((await get(query)).status, status, query);
    assert.equal(repoAsks().length, 5, 'none of those reached the device');
    assert.equal((await s.api('GET', '/api/devices/dev-1/repo?what=status', undefined, false, owner)).status, 400);
    assert.equal((await s.api('GET', '/api/devices/nope/repo?what=status&path=x', undefined, false, owner)).status, 404);
  } finally {
    w.close();
    await s.close();
  }
});

test('changes are the owner\'s alone; each becomes its ask, and pages hear of files and lists that changed', async () => {
  const { s, w, owner, repoAsks } = await setup();
  const page = await socketPage(s.port, owner);
  try {
    const made = await s.api('POST', '/api/access/tokens', { name: 'Helper app' }, false, owner);
    const ai: string = made.json.token;
    const tools = s.hub.tokens.forSession(sid(1), 'dev-1', 'Claude on workstation');
    const changes: [string, string, Record<string, unknown>][] = [
      ['PUT', 'file', { file: 'src/a.ts', text: 'x', version: 'v1' }],
      ['POST', 'create', { file: 'docs/new.md', data: 'eA==', replace: true }],
      ['POST', 'commit', { message: 'Fix it', files: [{ path: 'src/a.ts', lines: [1, 2], diff: 'd1' }] }],
      ['POST', 'draft', { cli: 'claude', files: [{ path: 'src/a.ts' }] }],
      ['POST', 'discard', { files: [{ path: 'src/a.ts' }] }],
      ['POST', 'fetch', {}], ['POST', 'pull', {}], ['POST', 'push', {}],
      ['POST', 'switch', { branch: 'feature', leave: true }],
      ['POST', 'restore', {}],
      ['POST', 'discard-left', { id: 'e'.repeat(40) }],
    ];
    for (const token of [ai, tools]) {
      for (const [method, action, body] of changes) {
        assert.equal((await s.api(method, `/api/devices/dev-1/repo/${action}`, { path: API, ...body }, token)).status, 403, `${action} with a token`);
      }
      assert.equal((await s.api('GET', `/api/devices/dev-1/repo?path=${encodeURIComponent(API)}&what=status`, undefined, token)).status, 200, 'reading is open');
      assert.equal((await s.api('GET', '/api/repos', undefined, token)).status, 200);
    }
    const before = repoAsks().length;
    for (const [method, action, body] of changes) {
      const res = await s.api(method, `/api/devices/dev-1/repo/${action}`, { path: API, ...body }, false, owner);
      assert.equal(res.status, 200, `${action}: ${res.text}`);
    }
    assert.deepEqual(repoAsks().slice(before), [
      { what: 'write', file: 'src/a.ts', text: 'x', version: 'v1' },
      { what: 'create', file: 'docs/new.md', data: 'eA==', replace: true },
      { what: 'newCommit', message: 'Fix it', files: [{ path: 'src/a.ts', lines: [1, 2], diff: 'd1' }] },
      { what: 'draft', cli: 'claude', files: [{ path: 'src/a.ts' }] },
      { what: 'discard', files: [{ path: 'src/a.ts' }] },
      { what: 'fetch' }, { what: 'pull' }, { what: 'push' },
      { what: 'switch', branch: 'feature', leave: true },
      { what: 'restore' },
      { what: 'dropLeft', id: 'e'.repeat(40) },
    ] as RepoAsk[]);
    await until(() => page.messages.filter(m => m.type === 'fileChanged').length >= 3);
    assert.deepEqual(page.messages.filter(m => m.type === 'fileChanged').map(m => m.file), ['src/a.ts', 'docs/new.md', 'src/a.ts']);
    assert.ok(page.messages.some(m => m.type === 'reposChanged' && m.deviceId === 'dev-1'));
  } finally {
    page.close();
    w.close();
    await s.close();
  }
});

test('what the device would refuse is refused here first, and an old worker is told to update', async () => {
  const { s, w, owner, repoAsks } = await setup({ sync: false });
  try {
    const post = (action: string, body: Record<string, unknown>) => s.api('POST', `/api/devices/dev-1/repo/${action}`, { path: API, ...body }, false, owner);
    assert.equal((await post('push', {})).status, 409);
    assert.match((await post('push', {})).json.error, /too old to push/);
    const bad: [string, Record<string, unknown>][] = [
      ['switch', { branch: '-f' }], ['switch', { branch: 'a b' }], ['switch', { branch: 'x', track: '--upload-pack=evil' }],
      ['commit', { message: '', files: [{ path: 'a' }] }], ['commit', { message: 'x', files: [] }],
      ['commit', { message: 'x', files: [{ path: 'a', lines: ['1'] }] }], ['draft', { cli: 'tmux', files: [{ path: 'a' }] }],
      ['discard-left', { id: 'HEAD' }], ['discard', { files: 'all' }], ['create', { file: 'a', data: 7 }],
    ];
    for (const [action, body] of bad) assert.equal((await post(action, body)).status, 400, `${action} ${JSON.stringify(body)}`);
    assert.equal((await post('create', { file: 'big.bin', data: 'A'.repeat(28 * 1024 * 1024 - 100) })).status, 413);
    assert.equal(repoAsks().length, 0);
  } finally {
    w.close();
    await s.close();
  }
});

test('a session\'s Files panel lists its repository\'s uncommitted files and those of commits made while it ran', async () => {
  const { s, w, owner } = await setup();
  try {
    s.hub.ctx.store.chat.take(sid(1), [{ role: 'assistant', text: 'I changed src/a.ts for you.', timestamp: new Date().toISOString() }]);
    const res = await s.api('GET', `/api/sessions/${sid(1)}/changes`, undefined, false, owner);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.json.sessionIds, [sid(1)]);
    assert.equal(res.json.repos.length, 1);
    const [place] = res.json.repos;
    assert.deepEqual([place.deviceId, place.repo, place.sessionIds], ['dev-1', API, [sid(1)]]);
    assert.deepEqual(place.files, [
      { deviceId: 'dev-1', repo: API, path: 'src/a.ts', kind: 'modified', named: true },
      { deviceId: 'dev-1', repo: API, path: 'notes.md', kind: 'untracked' },
      { deviceId: 'dev-1', repo: API, path: 'src/b.ts', kind: 'added', commit: 'a'.repeat(40) },
    ]);
  } finally {
    w.close();
    await s.close();
  }
});

test('the owner trusts a repository whose own config names programs; no token can', async () => {
  const { s, w, owner, repoAsks } = await setup();
  try {
    const id = 'a'.repeat(24);
    const made = await s.api('POST', '/api/access/tokens', { name: 'Helper app' }, false, owner);
    assert.equal((await s.api('POST', '/api/devices/dev-1/repo/trust', { path: API, id }, made.json.token)).status, 403);
    assert.equal((await s.api('POST', '/api/devices/dev-1/repo/trust', { path: API, id: 'not-an-id' }, false, owner)).status, 400);
    const res = await s.api('POST', '/api/devices/dev-1/repo/trust', { path: API, id }, false, owner);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(repoAsks(), [{ what: 'trust', id }] as RepoAsk[]);
  } finally {
    w.close();
    await s.close();
  }
});
