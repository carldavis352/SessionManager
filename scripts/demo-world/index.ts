// The demo world: several invented computers (a Windows PC that really runs the demo worker, a Mac,
// a Raspberry Pi, a cloud VM and one that is offline), sessions in every state, a company with
// tasks, skills, tokens, a computer waiting to join and a cloud app asking to connect. It is what
// the documentation's screenshots (scripts/screenshots.ts) show. Nothing here is real or personal.
import type { DeviceInfo } from '../../src/shared/protocol/index.ts';
import type { Hub } from '../../src/manager/hub/index.ts';
import { buildCast } from './cast.ts';
import type { FakeWorker } from './fake.ts';
import { fakeWorker } from './fake.ts';
import { laptopRepos, piRepos } from './repos.ts';
import { seedWork } from './work.ts';
import type { Call } from './work.ts';

export interface WorldInput {
  hub: Hub;
  url: string;
  dashboardToken: string;
  /** The time the world is counted back from (ms). */
  now: number;
  realDeviceId: string;
  /** The real computer's folder with the example repositories. */
  root: string;
  password?: string;
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function seedWorld(i: WorldInput): Promise<{ workers: FakeWorker[] }> {
  const { hub } = i;
  const cast = buildCast(i.now);
  const call: Call = async (method, path, body, token) => {
    const res = await fetch(`${i.url}${path}`, {
      method, headers: { authorization: `Bearer ${token ?? i.dashboardToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : undefined;
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return json;
  };

  // Computers.
  const laptop = fakeWorker(hub, cast.laptop.device, cast.laptop.sessions, { repos: laptopRepos(i.now) });
  const pi = fakeWorker(hub, cast.pi.device, cast.pi.sessions, { repos: piRepos(i.now) });
  const cloud = fakeWorker(hub, cast.cloud.device, cast.cloud.sessions);
  const mini = fakeWorker(hub, cast.mini.device, cast.mini.sessions);
  const workers = [laptop, pi, cloud, mini];
  for (const w of workers) w.connect();
  mini.disconnect();
  hub.useOverseer({ deviceId: 'cloud-vm', folder: '/home/alex/work/session-overseer' });

  // The demo's own computer, which really runs sessions: two of its own.
  for (let n = 0; n < 100 && !hub.ctx.online(i.realDeviceId); n++) await wait(100);
  const start = (prompt: string, name: string, cwd: string) => call('POST', '/api/sessions', { deviceId: i.realDeviceId, provider: 'claude', cwd: `${i.root}/${cwd}`, prompt, name });
  const dark = await start('Add a dark mode toggle to the settings page', 'Dark mode toggle', 'acme-web');
  const flaky = await start('Fix the flaky login test', 'Flaky login test', 'acme-api');
  await wait(2500);

  // Work: companies, tasks, skills.
  const { password } = i;
  const aiTokens = {
    hermes: hub.tokens.issue('ai', 'Hermes on Telegram'),
    desktop: hub.tokens.issue('ai', 'Claude Desktop on workstation'),
    code: hub.tokens.issue('ai', 'Claude Code on laptop'),
  };
  const made = await seedWork(call, { ...cast.ids, darkMode: dark.id }, aiTokens.hermes.token);

  // Groups, pins and names.
  const checkout = await call('POST', '/api/groups', { name: 'Checkout redesign', sessionIds: [cast.ids.checkout, dark.id, cast.ids.releaseNotes] });
  const upkeep = await call('POST', '/api/groups', { name: 'Upkeep', sessionIds: [cast.ids.slowQuery, cast.ids.nightly] });
  await call('PATCH', `/api/sessions/${cast.ids.checkout}`, { pinned: true, groups: [checkout.id], name: 'Checkout validation' });
  await call('PATCH', `/api/sessions/${cast.ids.releaseNotes}`, { name: 'Release notes v2.3' });
  await call('PATCH', `/api/sessions/${cast.ids.nightly}`, { name: 'Nightly dependency update' });
  await call('PATCH', `/api/sessions/${cast.ids.slowQuery}`, { name: 'Slow dashboard query' });
  await call('PATCH', `/api/sessions/${cast.ids.overseer}`, { pinned: true });
  await call('PATCH', `/api/sessions/${flaky.id}`, { groups: [upkeep.id] });

  // Defaults, and skills given to one session.
  await call('PUT', '/api/models', { claude: { model: 'sonnet', effort: 'medium' }, codex: { model: 'gpt-5-codex', effort: 'medium' }, grok: { model: 'grok-4' } });
  await call('POST', `/api/sessions/${cast.ids.releaseNotes}/skills`, { skills: [made.skills.releaseStyle] });

  // Summaries (made by the pretend AI), a held prompt and one waiting for a computer that is offline.
  for (const id of [cast.ids.checkout, cast.ids.releaseNotes, cast.ids.slowQuery]) await call('POST', `/api/sessions/${id}/summary`, {});
  await call('POST', `/api/sessions/${cast.ids.nightly}/prompt`, { text: 'When you are back, also run the linter and tell me what it finds.' });
  await wait(600);
  await call('POST', `/api/sessions/${cast.ids.checkout}/prompt`, { text: 'After the tests, also check that the error messages are readable on a phone.' }, aiTokens.hermes.token);
  await call('GET', '/api/state', undefined, aiTokens.code.token);

  // A session the owner gave the session tools.
  await hub.tools.set(cast.ids.checkout, true, false);

  // Access: a password, browsers signed in, each computer's own token, and one waiting to join.
  if (password) await hub.password.set(password);
  hub.tokens.issue('browser', 'Chrome on Windows');
  hub.tokens.issue('browser', 'Safari on iPhone');
  for (const id of ['laptop', 'pi-kitchen', 'cloud-vm', 'mini-pc']) hub.ctx.deviceTokens.issue(id);
  const guest: DeviceInfo = { id: 'guest-laptop', name: 'guest-laptop', hostname: 'guest-laptop', platform: 'linux', arch: 'x64', clis: [], roots: ['/home/guest/code'] };
  const guestLink = fakeWorker(hub, guest, [], {});
  guestLink.link.credential = { enrolling: true };
  guestLink.link.address = '100.64.0.57';
  guestLink.connect();

  void laptop; void pi; void cloud;
  return { workers };
}
