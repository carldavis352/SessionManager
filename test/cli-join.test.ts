// `session-manager manager init`, `manager pair` and `worker join`, against a real manager on a free
// local port, in a temporary home folder: nothing reaches the settings of the computer running them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { workerSocketUrl } from '../src/cli/join.ts';
import { parseArgs, UsageError } from '../src/cli/args.ts';
import { loadWorkerConfig } from '../src/shared/config.ts';
import { tempHome } from './cli-helpers.ts';
import { DASHBOARD_TOKEN, startServer } from './manager-server-helpers.ts';

const posix = process.platform !== 'win32';
const CODE = /\b[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}\b/;

test('arguments: values, switches, and anything unknown refused', () => {
  const args = parseArgs(['http://x', 'ABCD', '--roots', '~/a,~/b', '--name=pi-kitchen', '--no-service'], ['roots', 'name'], ['no-service']);
  assert.deepEqual(args.words, ['http://x', 'ABCD']);
  assert.equal(args.options.get('roots'), '~/a,~/b');
  assert.equal(args.options.get('name'), 'pi-kitchen');
  assert.ok(args.switches.has('no-service'));
  assert.throws(() => parseArgs(['--roots'], ['roots'], []), UsageError);
  assert.throws(() => parseArgs(['--rm-rf'], [], []), /Unknown option --rm-rf/);
});

test('the manager address becomes its worker socket; plain http only to this machine or the tailnet', () => {
  assert.equal(workerSocketUrl('http://manager.example.ts.net:7400'), 'ws://manager.example.ts.net:7400/worker');
  assert.equal(workerSocketUrl('https://manager.example.ts.net:7443/some/page?x=1'), 'wss://manager.example.ts.net:7443/worker');
  assert.equal(workerSocketUrl('ws://100.64.0.10:7400/worker'), 'ws://100.64.0.10:7400/worker');
  assert.equal(workerSocketUrl('http://127.0.0.1:7410'), 'ws://127.0.0.1:7410/worker');
  assert.throws(() => workerSocketUrl('http://manager.example.com:7400'), /plain http/);
  assert.equal(workerSocketUrl('http://manager.example.com:7400', true), 'ws://manager.example.com:7400/worker');
  assert.throws(() => workerSocketUrl('https://user:pw@manager.example.ts.net'), /no user name or password/);
  assert.throws(() => workerSocketUrl('ftp://manager.example.ts.net'), /http/);
  assert.throws(() => workerSocketUrl('not an address'), /not an address/);
});

test('manager init writes manager.json (this account only), keeps its tokens when run again, and says what is next', async () => {
  const t = tempHome();
  try {
    assert.equal(await t.run('manager', 'init', '--port', '7410', '--public-names', 'manager.example.ts.net', '--yes'), 0);
    const path = join(t.home, '.session-manager', 'manager.json');
    const first = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(first.port, 7410);
    assert.equal(first.host, '127.0.0.1');
    assert.deepEqual(first.publicNames, ['manager.example.ts.net']);
    assert.ok(first.dashboardToken.length >= 24 && first.workerToken.length >= 24);
    if (posix) assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.match(t.said(), /sudo tailscale serve --bg --tcp=7410 tcp:\/\/127\.0\.0\.1:7410/);
    assert.match(t.said(), /sudo tailscale serve --bg --https=7453 http:\/\/127\.0\.0\.1:7410/);
    assert.match(t.said(), /session-manager service install --role manager/);
    assert.ok(t.said().includes(first.dashboardToken), 'the owner is shown the dashboard token once, to sign in');

    t.lines.length = 0;
    assert.equal(await t.run('manager', 'init', '--port', '7411', '--yes'), 0);
    const second = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(second.port, 7411);
    assert.equal(second.dashboardToken, first.dashboardToken, 'tokens kept');
    assert.deepEqual(second.publicNames, ['manager.example.ts.net'], 'what is not given stays as it was');
    assert.ok(!t.said().includes(first.dashboardToken), 'not shown again');

    assert.equal(await t.run('manager', 'init', '--force', '--yes'), 0);
    assert.notEqual(JSON.parse(readFileSync(path, 'utf8')).dashboardToken, first.dashboardToken, '--force makes new ones');

    assert.equal(await t.run('manager', 'init', '--port', '70000', '--yes'), 2);
    assert.equal(await t.run('manager', 'init', '--host', 'bad host!', '--yes'), 2);
  } finally {
    t.cleanup();
  }
});

test('manager init asks for what is not given, when someone is there to answer', async () => {
  const t = tempHome();
  try {
    t.answers.push('7412', '', 'manager.example.ts.net, phone.example.ts.net');
    const other = join(t.home, 'second-copy');
    assert.equal(await t.run('manager', 'init', '--data-dir', other), 0);
    assert.equal(t.asked.length, 3);
    const config = JSON.parse(readFileSync(join(other, 'manager.json'), 'utf8'));
    assert.deepEqual([config.port, config.host, config.publicNames], [7412, '127.0.0.1', ['manager.example.ts.net', 'phone.example.ts.net']]);
    assert.match(t.said(), /--data-dir/);
  } finally {
    t.cleanup();
  }
});

test('manager pair makes a code through the manager running here; worker join takes it from stdin, once, and is connected', async () => {
  const s = await startServer();
  const manager = tempHome();
  const worker = tempHome();
  try {
    mkdirSync(join(manager.home, '.session-manager'), { recursive: true });
    writeFileSync(join(manager.home, '.session-manager', 'manager.json'), JSON.stringify({ host: '127.0.0.1', port: s.port, dashboardToken: DASHBOARD_TOKEN }));
    assert.equal(await manager.run('manager', 'pair', '--name', 'pi-kitchen', '--ttl', '15m', '--url', s.base), 0);
    const code = CODE.exec(manager.said())?.[0];
    assert.ok(code, manager.said());
    assert.ok(manager.said().includes(`session-manager worker join ${s.base} --name pi-kitchen\n`), manager.said());
    assert.equal(manager.said().split(code!).length, 2, 'the code is shown once, and in no command');
    assert.match(manager.said(), /bash install-session-manager\.sh worker/);
    assert.equal(await manager.run('manager', 'pair', '--ttl', 'forever'), 2);
    assert.equal(await manager.run('manager', 'pair', '--device', '../x'), 2);

    // A dry run checks everything and uses nothing (not even asking for the code).
    const work = join(worker.home, 'work');
    mkdirSync(work);
    assert.equal(await worker.run('worker', 'join', s.base, '--roots', work, '--dry-run'), 0);
    assert.match(worker.said(), /Would ask for the pairing code/);
    assert.equal(s.hub.pairing.list().length, 1, 'the code is not used by a dry run');

    // The code on the command line is refused before anything else.
    worker.lines.length = 0;
    assert.equal(await worker.run('worker', 'join', s.base, code!, '--roots', work), 2);
    assert.match(worker.said(), /off the command line/);
    assert.equal(s.hub.pairing.list().length, 1);

    worker.input.stdin = `${code!.toLowerCase()}\n`;
    assert.equal(await worker.run('worker', 'join', s.base, '--code-stdin', '--roots', work, '--name', 'pi-kitchen', '--no-service'), 0, worker.said());
    const data = join(worker.home, '.session-manager');
    const config = JSON.parse(readFileSync(join(data, 'worker.json'), 'utf8'));
    assert.deepEqual(config, { managerUrl: `ws://127.0.0.1:${s.port}/worker`, roots: [work], deviceName: 'pi-kitchen', discover: 'approved' });
    if (posix) assert.equal(statSync(join(data, 'worker.json')).mode & 0o777, 0o600);
    const token = readFileSync(join(data, 'device', 'token'), 'utf8').trim();
    const deviceId = JSON.parse(readFileSync(join(data, 'worker-state.json'), 'utf8')).deviceId;
    assert.equal(s.hub.ctx.deviceTokens.verify(token), deviceId);
    assert.match(worker.said(), /Connection checked/);
    assert.match(worker.said(), /service install --role worker/);
    // The worker reads it back: no shared token needed now it has its own.
    const loaded = await loadWorkerConfig(join(data, 'worker.json'), {}, { paired: true });
    assert.deepEqual(loaded.roots, [work]);
    assert.equal(s.hub.state().pendingDevices, undefined);

    // Used once: a second join with it (from a file this time) fails, and says why.
    worker.lines.length = 0;
    const file = join(worker.base, 'code.txt');
    writeFileSync(file, code!);
    assert.equal(await worker.run('worker', 'join', s.base, '--code-file', file, '--roots', work, '--no-service'), 1);
    assert.match(worker.said(), /did not take that code/);
  } finally {
    manager.cleanup();
    worker.cleanup();
    await s.close();
  }
});

test('worker join checks the code, the address and the folders before using anything, and can install the service', async () => {
  const s = await startServer();
  const t = tempHome();
  try {
    t.answers.push('not-a-code');
    assert.equal(await t.run('worker', 'join', s.base, '--roots', t.home), 2);
    assert.match(t.said(), /not a pairing code/);
    assert.equal(await t.run('worker', 'join', 'http://manager.example.com', '--roots', t.home), 2);
    assert.equal(await t.run('worker', 'join', s.base, '--roots', 'relative/folder'), 2);
    // No ~/github and no one to ask: which folders must be given; no one to ask the code either.
    t.lines.length = 0;
    assert.equal(await t.run('worker', 'join', s.base), 2);
    assert.match(t.said(), /--roots/);
    t.lines.length = 0;
    assert.equal(await t.run('worker', 'join', s.base, '--roots', t.home), 2);
    assert.match(t.said(), /No pairing code/);

    // ~/github is the default; the code is asked for; asked, "y" installs the service (the fake systemctl here).
    mkdirSync(join(t.home, 'github'));
    const code = (await s.api('POST', '/api/access/pairing', {})).json.code as string;
    t.answers.push(code, 'y');
    assert.equal(await t.run('worker', 'join', s.base), 0, t.said());
    assert.deepEqual(JSON.parse(readFileSync(join(t.home, '.session-manager', 'worker.json'), 'utf8')).roots, [join(t.home, 'github')]);
    assert.deepEqual(t.ran.map(([file, args]) => [file, ...args].join(' ')), [
      'systemctl --user daemon-reload', 'systemctl --user enable session-manager-worker', 'systemctl --user restart session-manager-worker',
    ]);
    assert.ok(readFileSync(join(t.home, '.config', 'systemd', 'user', 'session-manager-worker.service'), 'utf8').includes('src/worker/main.ts'));
  } finally {
    t.cleanup();
    await s.close();
  }
});

test('plain http goes only to a device Tailscale here lists; a look-alike name or no Tailscale is refused', async () => {
  const t = tempHome();
  try {
    const work = join(t.home, 'work');
    mkdirSync(work);
    // No Tailscale here: a *.ts.net name over plain http is not trusted on its looks.
    assert.equal(await t.run('worker', 'join', 'http://manager.example.ts.net:7400', '--roots', work, '--dry-run'), 2);
    assert.match(t.said(), /Tailscale is not running/);
    // With Tailscale: a device it lists is fine; another name is not.
    t.programs.tailscale = '/usr/bin/tailscale';
    t.outputs['/usr/bin/tailscale'] = { code: 0, output: JSON.stringify({
      Self: { DNSName: 'laptop.example.ts.net.', TailscaleIPs: ['100.64.0.20'], Online: true },
      Peer: { a: { DNSName: 'manager.example.ts.net.', TailscaleIPs: ['100.64.0.10'], Online: true } },
    }) };
    t.lines.length = 0;
    assert.equal(await t.run('worker', 'join', 'http://manager.example.ts.net:7400', '--roots', work, '--dry-run'), 0, t.said());
    assert.equal(await t.run('worker', 'join', 'http://100.64.0.10:7400', '--roots', work, '--dry-run'), 0);
    t.lines.length = 0;
    assert.equal(await t.run('worker', 'join', 'http://other.example.ts.net:7400', '--roots', work, '--dry-run'), 2);
    assert.match(t.said(), /not a device in your tailnet/);
    // https needs no such check; --allow-insecure says the person knows.
    assert.equal(await t.run('worker', 'join', 'https://other.example.ts.net:7443', '--roots', work, '--dry-run'), 0);
    assert.equal(await t.run('worker', 'join', 'http://other.example.ts.net:7400', '--roots', work, '--dry-run', '--allow-insecure'), 0);
  } finally {
    t.cleanup();
  }
});

test('manager init on Windows makes the data folder this account\'s alone by its ACL', async () => {
  const t = tempHome('win32');
  try {
    assert.equal(await t.run('manager', 'init', '--yes'), 0);
    assert.deepEqual(t.restricted, [join(t.home, '.session-manager')]);
  } finally {
    t.cleanup();
  }
});

test('manager pair prints the https address computers should join over, when it is served so', async () => {
  const s = await startServer();
  const t = tempHome();
  try {
    assert.equal(await t.run('manager', 'init', '--port', String(s.port), '--https-port', '7443', '--yes'), 0);
    const path = join(t.home, '.session-manager', 'manager.json');
    const config = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(config.httpsPort, 7443);
    writeFileSync(path, JSON.stringify({ ...config, dashboardToken: DASHBOARD_TOKEN }));
    t.programs.tailscale = '/usr/bin/tailscale';
    t.outputs['/usr/bin/tailscale'] = { code: 0, output: JSON.stringify({ Self: { DNSName: 'manager.example.ts.net.', TailscaleIPs: ['100.64.0.10'] } }) };
    t.lines.length = 0;
    assert.equal(await t.run('manager', 'pair'), 0, t.said());
    assert.match(t.said(), /Manager address used: https:\/\/manager\.example\.ts\.net:7443/);
  } finally {
    t.cleanup();
    await s.close();
  }
});
