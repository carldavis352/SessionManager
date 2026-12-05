// Companies and their repositories: a repository is the same one wherever its origin is the same,
// it is under the companies (and projects) the owner put it in, and a task or project can name the
// repositories a session for it works in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Company, ManagerMessage, RepoInfo, SessionInfo } from '../src/shared/protocol/index.ts';
import { repoBoard, repoKey } from '../src/manager/text/repos.ts';
import { device, makeHub, sid, worker } from './manager-helpers.ts';

const repo = (path: string, remote?: string, group?: string, extra: Partial<RepoInfo> = {}): RepoInfo =>
  ({ path, name: path.split(/[\\/]/).pop()!, changed: 0, ...(remote ? { remote } : {}), ...(group ? { group } : {}), ...extra });

test('a repository is the same one wherever its origin is the same', () => {
  const key = (remote: string | undefined) => repoKey({ remote, path: '/x/y' }, 'dev-1');
  assert.equal(key('https://github.com/AcmeCo/Example-Project.git'), 'github.com/acmeco/example-project');
  assert.equal(key('git@github.com:AcmeCo/Example-Project.git'), 'github.com/acmeco/example-project');
  assert.equal(key('ssh://git@github.com:22/AcmeCo/Example-Project'), 'github.com/acmeco/example-project');
  assert.equal(key('https://github.com/alex/notes/'), 'github.com/alex/notes');
  // Without an origin there is nothing to match on: it is only itself.
  assert.equal(key(undefined), 'dev-1:/x/y');
});

test('repositories are under the companies the owner put them in, whatever folder they are kept in', () => {
  const host = '/home/alex/projects';
  const companies: Company[] = [
    { id: 'c-acme', name: 'Acme Co', repos: ['github.com/acmeco/example-project', 'github.com/acmeco/sensors', 'github.com/gone/away'] },
    // Added out of order, listed by name; one repository is in two companies.
    { id: 'c-beta', name: 'Beta Ltd', repos: ['github.com/acmeco/sensors', 'laptop:C:\\projects\\scratch'] },
    { id: 'c-empty', name: 'Empty', repos: [] },
  ];
  const board = repoBoard([
    { deviceId: 'workstation', repos: [
      repo(`${host}/acme/Example-Project`, 'https://github.com/AcmeCo/Example-Project.git', 'acme'),
      repo(`${host}/acme/Sensors`, 'https://github.com/AcmeCo/Sensors.git', 'acme'),
      // In a folder called "personal", which means nothing by itself.
      repo(`${host}/personal/notes`, 'https://github.com/alex/notes.git', 'personal'),
    ] },
    // A laptop where everything sits directly in the approved folder; a repository cloned into a folder of its own name is not a company either.
    { deviceId: 'laptop', repos: [
      repo('C:\\projects\\notes', 'https://github.com/alex/notes.git', undefined, { changed: 4 }),
      repo('C:\\projects\\api-sdk\\api-sdk', 'https://github.com/someone/api-sdk.git', 'api-sdk'),
      repo('C:\\projects\\sensors-work', 'https://github.com/AcmeCo/Sensors.git'),
      repo('C:\\projects\\scratch'),
    ] },
    { deviceId: 'old', error: 'pi-kitchen cannot show repositories' },
  ], companies);
  const shape = board.companies.map(c => [c.id, c.name, c.repos.map(r => `${r.name}@${r.copies.map(x => x.deviceId).join('+')}`)]);
  assert.deepEqual(shape, [
    // A repository on its list that no connected device has is simply not shown.
    ['c-acme', 'Acme Co', ['Example-Project@workstation', 'Sensors@workstation+laptop']],
    ['c-beta', 'Beta Ltd', ['scratch@laptop', 'Sensors@workstation+laptop']],
    ['c-empty', 'Empty', []],
    [undefined, 'Other', ['api-sdk@laptop', 'notes@workstation+laptop']],
  ]);
  // The copies of one repository keep what each device reported.
  const notes = board.companies[3]!.repos[1]!;
  assert.deepEqual(notes.copies.map(c => [c.deviceId, c.changed, c.path]), [['workstation', 0, `${host}/personal/notes`], ['laptop', 4, 'C:\\projects\\notes']]);
  assert.deepEqual(board.devices, [{ deviceId: 'workstation' }, { deviceId: 'laptop' }, { deviceId: 'old', error: 'pi-kitchen cannot show repositories' }]);
  // With everything filed there is no "Other".
  assert.deepEqual(repoBoard([{ deviceId: 'laptop', repos: [repo('C:\\projects\\scratch')] }], [{ id: 'c', name: 'C', repos: ['laptop:C:\\projects\\scratch'] }]).companies.map(c => c.name), ['C']);
});

test('repositories are added to companies and projects, and taken out, as the owner says', () => {
  const hub = makeHub();
  const t = hub.tasks;
  const company = (id: string) => t.work().companies.find(c => c.id === id)!.repos;
  const project = (id: string) => t.work().projects.find(p => p.id === id)!.repos;
  const acme = t.addCompany({ name: 'Acme Co' });
  const beta = t.addCompany({ name: 'Beta Ltd' });
  assert.deepEqual(acme.repos, []);

  // To a company, in the order given; twice is once.
  assert.deepEqual(t.fileCompanyRepos(acme.id, { add: ['github.com/acme/web', 'github.com/acme/api', 'github.com/acme/web'] }).repos, ['github.com/acme/web', 'github.com/acme/api']);
  // To a project of another company: the project's company gets it too, so it is in both companies.
  const suite = t.addProject({ companyId: acme.id, name: 'Suite' });
  const sound = t.addProject({ companyId: beta.id, name: 'Sound desk' });
  assert.deepEqual(t.fileProjectRepos(sound.id, { add: ['github.com/acme/api'] }).repos, ['github.com/acme/api']);
  assert.deepEqual(company(beta.id), ['github.com/acme/api']);
  assert.deepEqual(company(acme.id), ['github.com/acme/web', 'github.com/acme/api']);
  // A project lists its repositories in the order they were added; one repository can be in several projects.
  t.fileProjectRepos(suite.id, { add: ['github.com/acme/web', 'github.com/acme/db', 'github.com/acme/api'] });
  assert.deepEqual(project(suite.id), ['github.com/acme/web', 'github.com/acme/db', 'github.com/acme/api']);
  assert.deepEqual(company(acme.id), ['github.com/acme/web', 'github.com/acme/api', 'github.com/acme/db']);

  // Out of a project: still in the company. Out of a company: out of its projects too, not out of others'.
  t.fileProjectRepos(suite.id, { remove: ['github.com/acme/db'] });
  assert.deepEqual([project(suite.id), company(acme.id).includes('github.com/acme/db')], [['github.com/acme/web', 'github.com/acme/api'], true]);
  t.fileCompanyRepos(acme.id, { remove: ['github.com/acme/api'] });
  assert.deepEqual([project(suite.id), project(sound.id)], [['github.com/acme/web'], ['github.com/acme/api']]);

  // A project moved to another company takes its repositories there; deleted, they stay in the company.
  t.updateProject(suite.id, { companyId: beta.id });
  assert.deepEqual(company(beta.id), ['github.com/acme/api', 'github.com/acme/web']);
  t.deleteProject(suite.id);
  assert.deepEqual(company(beta.id), ['github.com/acme/api', 'github.com/acme/web']);
  // Renamed, a company keeps them; deleted, its projects go with it.
  t.updateCompany(beta.id, { name: 'Beta AV' });
  assert.deepEqual(company(beta.id), ['github.com/acme/api', 'github.com/acme/web']);
  t.deleteCompany(acme.id);
  t.deleteCompany(beta.id);
  assert.deepEqual([t.work().companies, t.work().projects], [[], []]);

  assert.throws(() => t.fileCompanyRepos('nope', { add: ['k'] }), /Unknown company/);
  assert.throws(() => t.fileProjectRepos('nope', { add: ['k'] }), /Unknown project/);
  const again = t.addCompany({ name: 'Again' });
  assert.throws(() => t.fileCompanyRepos(again.id, { add: 'github.com/acme/api' }), /given as a list/);
  assert.throws(() => t.fileCompanyRepos(again.id, { add: [''] }), /Which repository/);
  assert.throws(() => t.fileCompanyRepos(again.id, { add: Array.from({ length: 1001 }, (_, i) => `k${i}`) }), /At most 1000/);
  hub.close();
});

test('a task can name the repositories it needs', () => {
  const hub = makeHub();
  const t = hub.tasks;
  const acme = t.addCompany({ name: 'Acme Co' });
  t.fileCompanyRepos(acme.id, { add: ['github.com/acme/api', 'github.com/acme/web'] });
  const task = t.addTask({ companyId: acme.id, title: 'Rename the tag field', repos: ['github.com/acme/web', 'github.com/acme/api', 'github.com/acme/web'] }, 't');
  assert.deepEqual(task.repos, ['github.com/acme/web', 'github.com/acme/api']);
  // The whole list, as it is to be; empty leaves it to the project.
  assert.deepEqual(t.updateTask(task.id, { repos: ['github.com/alex/notes'] }, 't').repos, ['github.com/alex/notes']);
  assert.deepEqual(t.updateTask(task.id, { title: 'Renamed' }, 't').repos, ['github.com/alex/notes']);
  assert.deepEqual(t.updateTask(task.id, { repos: [] }, 't').repos, []);
  assert.throws(() => t.updateTask(task.id, { repos: Array.from({ length: 22 }, (_, i) => `k${i}`) }, 't'), /21 repositories at most/);
  t.updateTask(task.id, { repos: ['github.com/acme/api'] }, 't');
  t.deleteTask(task.id);
  assert.equal(t.addTask({ companyId: acme.id, title: 'Next' }, 't').repos.length, 0);
  hub.close();
});

test('a session for a project gets its other repositories, where the device\'s app can take them', async () => {
  const hub = makeHub();
  const w = worker(hub, (m: ManagerMessage) => m.type === 'start' ? {
    id: sid(1), deviceId: 'dev-1', provider: m.provider, cwd: m.cwd, ...(m.dirs ? { dirs: m.dirs } : {}), status: 'running', createdAt: '', startedBy: m.startedBy,
  } as SessionInfo : undefined);
  const info = device({ clis: [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'tmux', path: '/usr/bin/tmux' }] });
  w.hello(info, []);
  const start = (dirs: unknown) => hub.sessions.start('dev-1', { provider: 'claude', cwd: '/home/alex/projects/api', dirs: dirs as string[], startedBy: 't' });
  // An app from before this would leave them out without a word: it is refused instead.
  await assert.rejects(start(['/home/alex/projects/web']), /too old to open several repositories/);
  hub.workerMessage(w.link, { type: 'device', device: { ...info, addDirs: true } });
  assert.deepEqual((await start(['/home/alex/projects/web'])).dirs, ['/home/alex/projects/web']);
  assert.deepEqual(w.of('start').at(-1)!.dirs, ['/home/alex/projects/web']);
  // None given: none sent.
  await start([]);
  assert.equal('dirs' in w.of('start').at(-1)!, false);
  await assert.rejects(start('/home/alex/projects/web'), /list of paths/);
  await assert.rejects(start(Array.from({ length: 21 }, () => '/x')), /20 other folders at most/);
  await assert.rejects(hub.sessions.start('dev-1', { provider: 'tmux', cwd: '', dirs: ['/x'], startedBy: 't' }), /terminal is not started in folders/);
  hub.close();
});
