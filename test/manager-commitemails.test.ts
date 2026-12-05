// A company's commit email on the manager: which repository wants which, what is asked of a device
// (set where it is not used yet, put back only what the manager set), when the devices are looked
// at again, and what a session starting in such a repository is told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ManagerMessage, RepoAsk, RepoInfo } from '../src/shared/protocol/index.ts';
import { commitEmailSection, emailStep, emailsFor, wantedEmails, withCommitEmail } from '../src/manager/text/commitemails.ts';
import { device, makeHub, until, wait, worker } from './manager-helpers.ts';

const API = '/home/alex/projects/acme/api';
const KEY = 'github.com/acme-co/api';
const repo = (over: Partial<RepoInfo> = {}): RepoInfo => ({ path: API, name: 'api', remote: 'https://github.com/acme-co/api.git', changed: 0, ...over });
const company = (name: string, repos: string[], commitEmail?: string) => ({ id: name.toLowerCase(), name, repos, ...(commitEmail ? { commitEmail } : {}) });

test('a repository gets the email of the first company by name that has one', () => {
  const wanted = wantedEmails([company('Zeta', [KEY], 'dev@zeta.example'), company('Acme Co', [KEY], 'dev@acme.example'), company('Bare', ['x'])]);
  assert.deepEqual([...wanted], [[KEY, { email: 'dev@acme.example', company: 'Acme Co' }]]);
});

test('each repository is asked only what changes it, and only the manager\'s own email is taken back', () => {
  const want = 'dev@acme.example';
  assert.deepEqual(emailStep(repo(), want, undefined), { ask: { what: 'commitEmail', email: want } });
  assert.deepEqual(emailStep(repo({ email: want }), want, undefined), {}, 'git uses it already');
  assert.deepEqual(emailStep(repo({ email: want }), want, { email: 'old@acme.example', before: null }), { keep: { email: want, own: false } },
    'the company\'s email changed and it has the new one: noted, keeping what it had first');
  // The owner gave it an email of its own since the manager set one: left as it is, and noted as its own.
  assert.deepEqual(emailStep(repo({ email: 'me@laptop.example' }), want, { email: want, before: null }), { keep: { email: want, own: true } });
  assert.deepEqual(emailStep(repo({ email: 'me@laptop.example' }), want, { email: want, before: null, own: true }), {});
  // Back to what it had before, or still the manager's earlier one (the company's email changed): set again.
  assert.deepEqual(emailStep(repo({ email: 'me@home.example' }), want, { email: 'x@acme.example', before: 'me@home.example' }), { ask: { what: 'commitEmail', email: want } });
  assert.deepEqual(emailStep(repo({ email: 'x@acme.example' }), want, { email: 'x@acme.example', before: null }), { ask: { what: 'commitEmail', email: want } });
  assert.deepEqual(emailStep(repo({ error: 'broken' }), want, undefined), {});
  assert.deepEqual(emailStep(repo({ untrusted: { id: 'u1', keys: ['core.sshCommand'] } }), want, undefined), {}, 'nothing is done in an untrusted repository');
  // No longer wanted: put back what it had, where it still says what the manager set.
  assert.deepEqual(emailStep(repo({ email: want }), undefined, { email: want, before: 'me@home.example' }),
    { ask: { what: 'commitEmail', email: null, was: want, back: 'me@home.example' } });
  assert.deepEqual(emailStep(repo({ email: 'mine@home.example' }), undefined, { email: want, before: null }), { forget: true }, 'changed by someone since: left alone');
  assert.deepEqual(emailStep(repo(), undefined, undefined), {});
});

test('a session is told the email for the repositories its folders are in, once', () => {
  const wanted = wantedEmails([company('Acme Co', [KEY], 'dev@acme.example')]);
  const list = emailsFor([`${API}/src`, API, '/home/alex/projects/other'], [repo(), repo({ path: '/home/alex/projects/other', name: 'other', remote: undefined })], 'dev-1', wanted);
  assert.deepEqual(list, [{ name: 'api', path: API, email: 'dev@acme.example' }]);
  const prompt = withCommitEmail('Fix the build', list)!;
  assert.match(prompt, /^Fix the build\n\n## Commit email\nMake every commit in api \(\/home\/alex\/projects\/acme\/api\) as dev@acme\.example\./);
  assert.equal(withCommitEmail(prompt, list), prompt, 'not twice');
  assert.equal(withCommitEmail('', list), '', 'no prompt, nothing to add to');
  assert.equal(commitEmailSection([]), '');
});

/** A hub with a fake worker whose one repository keeps its own git config. */
function setup(over: Partial<RepoInfo> = {}) {
  const hub = makeHub();
  let state = repo(over);
  const asks: RepoAsk[] = [];
  const w = worker(hub, (m: ManagerMessage) => {
    if (m.type === 'repos') return { repos: [{ ...state }] };
    if (m.type === 'start') return { session: { id: 'new-1', deviceId: 'dev-1', provider: m.provider, cwd: m.cwd, status: 'running', createdAt: new Date().toISOString(), startedBy: 'dashboard', ...(m.prompt ? { title: m.prompt.slice(0, 20) } : {}) } };
    if (m.type !== 'repo' || m.ask.what !== 'commitEmail') return undefined;
    asks.push(m.ask);
    const before = state.email;
    if (m.ask.email) {
      state = { ...state, email: m.ask.email };
      return { repo: { email: m.ask.email, emailSet: true, ...(before ? { emailBefore: before } : {}) } };
    }
    if (state.email === m.ask.was) state = { ...state, ...(m.ask.back ? { email: m.ask.back } : { email: undefined }) };
    return { repo: state.email ? { email: state.email } : {} };
  });
  w.hello(device({ repos: true, commitEmail: true }));
  return { hub, w, asks, state: () => state, setEmail: (email: string) => { state = { ...state, email }; } };
}

test('the manager sets a company\'s email in its repositories, and puts back what was there when it is cleared', async () => {
  const { hub, asks, state } = setup({ email: 'me@home.example' });
  try {
    const acme = hub.tasks.addCompany({ name: 'Acme Co' });
    hub.tasks.fileCompanyRepos(acme.id, { add: [KEY] });
    await hub.devices.repos('dev-1', true);
    await hub.commitEmails.idle;
    assert.deepEqual(asks, [], 'no email wanted, nothing asked');

    hub.tasks.updateCompany(acme.id, { commitEmail: 'dev@acme.example' });
    await until(() => state().email === 'dev@acme.example');
    assert.deepEqual(asks, [{ what: 'commitEmail', email: 'dev@acme.example' }]);
    // Listed again: nothing more to do.
    await hub.devices.repos('dev-1', true);
    await hub.commitEmails.idle;
    assert.equal(asks.length, 1);

    hub.tasks.updateCompany(acme.id, { commitEmail: '' });
    await until(() => state().email === 'me@home.example');
    assert.deepEqual(asks[1], { what: 'commitEmail', email: null, was: 'dev@acme.example', back: 'me@home.example' });
    assert.equal(hub.ctx.store.settings.get('repo-emails'), undefined, 'nothing left to take back');
  } finally { hub.close(); }
});

test('taking a repository out of the company, or deleting the company, puts its email back too', async () => {
  const { hub, state } = setup();
  try {
    const acme = hub.tasks.addCompany({ name: 'Acme Co', commitEmail: 'dev@acme.example' });
    hub.tasks.fileCompanyRepos(acme.id, { add: [KEY] });
    await until(() => state().email === 'dev@acme.example');
    hub.tasks.deleteCompany(acme.id);
    await until(() => state().email === undefined);
  } finally { hub.close(); }
});

test('a session started in such a repository is told the email in its first prompt', async () => {
  const { hub, w } = setup();
  try {
    const acme = hub.tasks.addCompany({ name: 'Acme Co', commitEmail: 'dev@acme.example' });
    hub.tasks.fileCompanyRepos(acme.id, { add: [KEY] });
    await hub.sessions.start('dev-1', { provider: 'claude', cwd: `${API}/web`, prompt: 'Fix the build', startedBy: 'dashboard' });
    const start = w.of('start').at(-1)!;
    assert.match(start.prompt ?? '', /Fix the build\n\n## Commit email\nMake every commit in api .* as dev@acme\.example\./);
    // No prompt: nothing is added.
    await hub.sessions.start('dev-1', { provider: 'claude', cwd: API, startedBy: 'dashboard' });
    assert.equal(w.of('start').at(-1)!.prompt, undefined);
    await wait(10);
  } finally { hub.close(); }
});

test('filing into or out of a company with a commit email is the owner\'s; tokens still file into companies without one', async () => {
  const { startServer } = await import('./manager-server-helpers.ts');
  const s = await startServer();
  try {
    const { token } = s.hub.tokens.issue('ai', 'Codex on laptop');
    const plain = s.hub.tasks.addCompany({ name: 'Home' });
    const acme = s.hub.tasks.addCompany({ name: 'Acme Co', commitEmail: 'dev@acme.example' });
    const project = s.hub.tasks.addProject({ companyId: acme.id, name: 'Website' });
    const asApp = (path: string, body: unknown) => s.api('POST', path, body, token);
    assert.equal((await asApp(`/api/companies/${plain.id}/repos`, { add: [KEY] })).status, 200);
    for (const [path, body] of [[`/api/companies/${acme.id}/repos`, { add: [KEY] }], [`/api/companies/${acme.id}/repos`, { remove: [KEY] }],
      [`/api/projects/${project.id}/repos`, { add: [KEY] }], ['/api/repos/file', { suggestions: [{ repo: KEY, company: 'Acme Co' }] }]] as const) {
      const res = await asApp(path, body);
      assert.equal(res.status, 403, path);
      assert.match(res.json.error, /Acme Co has a commit email.*only the owner/);
    }
    assert.deepEqual(s.hub.tasks.work().companies.find(c => c.id === acme.id)!.repos, [], 'nothing was filed');
    // Into a new company (made by the filing, so without an email): allowed.
    assert.equal((await asApp('/api/repos/file', { suggestions: [{ repo: KEY, company: 'Side work' }] })).status, 200);
    // The owner (dashboard token) may.
    assert.equal((await s.api('POST', `/api/companies/${acme.id}/repos`, { add: [KEY] })).status, 200);
  } finally { await s.close(); }
});

test('a repository that had no email of its own gets none back, however often the company\'s email changed', async () => {
  const { hub, asks, state } = setup();
  try {
    const acme = hub.tasks.addCompany({ name: 'Acme Co', commitEmail: 'a@acme.example' });
    hub.tasks.fileCompanyRepos(acme.id, { add: [KEY] });
    await until(() => state().email === 'a@acme.example');
    hub.tasks.updateCompany(acme.id, { commitEmail: 'b@acme.example' });
    await until(() => state().email === 'b@acme.example');
    hub.tasks.updateCompany(acme.id, { commitEmail: '' });
    await until(() => asks.length === 3);
    await hub.commitEmails.idle;
    assert.deepEqual(asks[2], { what: 'commitEmail', email: null, was: 'b@acme.example' }, 'not back to the manager\'s own earlier email');
    assert.equal(state().email, undefined);
  } finally { hub.close(); }
});

test('an own email as people write it is given back, and is accepted as one to give back', async () => {
  const { checkManagerMessage } = await import('../src/shared/protocol/index.ts');
  for (const back of ["o'brien@example.com", 'alex@localhost']) {
    assert.equal(checkManagerMessage({ type: 'repo', requestId: 'r', path: API, ask: { what: 'commitEmail', email: null, was: 'dev@acme.example', back } }, 'request'), undefined, back);
    const { hub, state } = setup({ email: back });
    try {
      const acme = hub.tasks.addCompany({ name: 'Acme Co', commitEmail: 'dev@acme.example' });
      hub.tasks.fileCompanyRepos(acme.id, { add: [KEY] });
      await until(() => state().email === 'dev@acme.example');
      hub.tasks.updateCompany(acme.id, { commitEmail: '' });
      await until(() => state().email === back);
    } finally { hub.close(); }
  }
  for (const back of ['-x@example.com', 'a@b.com\n[core]', 'a b@c.com']) {
    assert.match(checkManagerMessage({ type: 'repo', requestId: 'r', path: API, ask: { what: 'commitEmail', email: null, was: 'dev@acme.example', back } }, 'request') ?? '', /back/, JSON.stringify(back));
  }
});

test('an email the owner gave a repository over its company\'s is left as it is, and said so', async () => {
  const { hub, asks, state, setEmail } = setup();
  try {
    const acme = hub.tasks.addCompany({ name: 'Acme Co', commitEmail: 'dev@acme.example' });
    hub.tasks.fileCompanyRepos(acme.id, { add: [KEY] });
    await until(() => state().email === 'dev@acme.example');
    setEmail('me@laptop.example');
    for (let i = 0; i < 2; i++) {
      await hub.devices.repos('dev-1', true);
      await hub.commitEmails.idle;
    }
    assert.equal(asks.length, 1, 'not written over');
    assert.equal(state().email, 'me@laptop.example');
    assert.equal(hub.commitEmails.isOwn('dev-1', API), true);
    const board = await hub.repos.board(true);
    assert.equal(board.companies.find(c => c.name === 'Acme Co')!.repos[0]!.copies[0]!.ownEmail, true);
    // Cleared: the owner's own stays too.
    hub.tasks.updateCompany(acme.id, { commitEmail: '' });
    await wait(1_200);
    await hub.commitEmails.idle;
    assert.equal(state().email, 'me@laptop.example');
    assert.equal(asks.length, 1);
  } finally { hub.close(); }
});
