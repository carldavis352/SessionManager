// The worker: runs on each computer as its user, dials out to the manager, reports its sessions and
// starts and controls AI CLI sessions in terminals it owns. It never listens on a port.
import { mkdir } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import type { CliInfo, DeviceInfo, WorkerMessage } from '../shared/protocol/index.ts';
import { isTerminal } from '../shared/protocol/index.ts';
import { ConfigError, dataDir, loadWorkerConfig } from '../shared/config.ts';
import { onRestartRequest } from '../shared/files.ts';
import { onAgyTrouble } from './cli/agy.ts';
import { detectClis } from './cli/detect.ts';
import { ManagerConnection, createTailnetLookup } from './connection.ts';
import { deviceInfoBuilder } from './device.ts';
import { DeviceToken } from './devicetoken.ts';
import { ExternalSessions } from './discovery/index.ts';
import { FileFollower } from './files/follow.ts';
import { uploadsFolder } from './files/uploads.ts';
import { cliWriter } from './git/drafts.ts';
import { checkGithub } from './git/github.ts';
import { RepoTrust, Repos, findGit } from './git/index.ts';
import { createHandler } from './handlers.ts';
import { ReportedTranscripts } from './reported.ts';
import { checkClis } from './health.ts';
import { findExecutable } from '../shared/executables.ts';
import { agySignedIn, refreshAgyModels } from './models.ts';
import { systemProbe } from './processes.ts';
import { SessionManager } from './sessions/manager.ts';
import { loadPty } from './sessions/pty.ts';
import { forgetShims } from './sessions/shim.ts';
import { SessionToolsFiles } from './sessiontools.ts';
import { WorkerStateFile } from './state.ts';

const log = (line: string) => console.log(line);

// This computer's own token for the manager, once it has one (from `session-manager worker join` or
// the owner's approval); the shared token from worker.json until then.
const deviceToken = new DeviceToken(dataDir());
await deviceToken.load();

let config: Awaited<ReturnType<typeof loadWorkerConfig>>;
try {
  config = await loadWorkerConfig(undefined, undefined, { paired: !!deviceToken.current });
} catch (e) {
  // ConfigError says which setting is wrong, never what the file holds.
  console.error(e instanceof ConfigError ? e.message : `The worker could not start: ${(e as Error).message}`);
  process.exit(1);
}

const home = homedir();
const data = dataDir();
await mkdir(data, { recursive: true, mode: 0o700 });
const state = await WorkerStateFile.open(join(data, 'worker-state.json'));
const pty = await loadPty();
if (pty.problem) log(pty.problem);
let clis: CliInfo[] = await detectClis(config.terminals, platform(), home, data);
const uploadFolder = uploadsFolder(config.uploadFolder, home);
let git = await findGit();

let connection: ManagerConnection | undefined;
// The conversations reported to the manager: the only ones it may later name by path (reported.ts).
const reported = new ReportedTranscripts(undefined, state.loadReported(), paths => state.saveReported(paths));
const send = (message: WorkerMessage) => {
  reported.note(message);
  connection?.send(message);
};

// The session tools for the sessions the owner gave them to, with the tokens the manager sends.
const tools = new SessionToolsFiles(data, config.managerUrl);
if (!config.sessionTools) await tools.clear().catch(e => log(`Old session tools files could not be removed: ${(e as Error).message}`));

const sessions = new SessionManager({
  deviceId: state.deviceId,
  roots: config.roots,
  clis,
  home,
  uploadFolder,
  docsRoot: join(data, 'docs'),
  spawn: pty.spawn,
  store: state,
  emit: send,
  sessionTools: id => (config.sessionTools ? tools.current(id) : undefined),
});
await sessions.restore();

// Sessions running here that this worker did not start: reported read-only.
const found = config.discover === 'off' ? undefined : new ExternalSessions({
  deviceId: state.deviceId,
  home,
  roots: config.roots,
  scope: config.discover,
  probe: systemProbe,
  managed: () => sessions.list(),
  emit: send,
  ownDataDir: data,
});

const deviceInfo = deviceInfoBuilder({
  deviceId: state.deviceId, deviceName: config.deviceName, roots: config.roots, uploadFolder, sessionTools: config.sessionTools, clis: () => clis, git: () => git,
});

// The Repos view: files open in a page are said to have changed the moment they do, and commit
// messages are written by an AI CLI here, each run in an empty folder of its own.
const follower = new FileFollower((path, file) => send({ type: 'fileChanged', path, file }));
const repos = new Repos(config.roots, () => git, {
  follow: (path, file, real) => follower.follow(path, file, real),
  writer: cliWriter(() => clis),
  // Repositories whose own git config names programs, trusted by the owner: kept here, for this device.
  trust: new RepoTrust(join(data, 'repo-trust.json')),
});
let lastDevice: DeviceInfo | undefined;

/** Picks up Tailscale coming up after connecting, and CLIs installed or updated since start. */
async function refreshDevice(): Promise<void> {
  clis = await detectClis(config.terminals, platform(), home, data);
  git = await findGit();
  forgetShims();
  sessions.updateClis(clis);
  if (!connection?.connected) return;
  const device = await deviceInfo();
  if (JSON.stringify(device) === JSON.stringify(lastDevice)) return;
  lastDevice = device;
  send({ type: 'device', device });
}

/** agy keeps no list of its models: it is asked now and then, and at once on Check now. */
async function refreshAgy(now = false): Promise<void> {
  const agy = clis.find(c => c.provider === 'agy');
  if (!agy) return;
  const before = await agySignedIn(data);
  await refreshAgyModels(agy.path, home, data, undefined, now ? 0 : undefined).catch(() => {});
  await refreshDevice().catch(() => {});
  // A sign-in or sign-out found here shows at once, not at the next hourly check.
  if (!now && (await agySignedIn(data)) !== before) await checkHealth().catch(() => {});
}

let checking: Promise<void> | undefined;
/** Each AI CLI's version, updates and sign-in: one check at a time. */
function checkHealth(): Promise<void> {
  checking ??= Promise.all([checkClis(clis, home, data), findExecutable('gh').then(gh => checkGithub(git, gh))])
    .then(() => refreshDevice()).finally(() => { checking = undefined; });
  return checking;
}

const handle = createHandler({
  home, roots: config.roots, uploadFolder, sessionTools: config.sessionTools, sessions, found, tools, reported, repos,
  clis: () => clis, send, log,
  checkNow: () => refreshAgy(true).then(() => checkHealth()),
  // Approved by the owner: the token is kept, then the manager is told (it sends it again until then).
  enrolled: (token, deviceId) => void deviceToken.save(token).then(() => {
    if (deviceToken.current === token) send({ type: 'enrolledAck', deviceId });
    log('Approved by the owner: this computer has its own token now.');
  }, e => log(`The device token could not be kept: ${(e as Error).message}`)),
});

connection = new ManagerConnection({
  url: config.managerUrl,
  token: () => deviceToken.current ?? config.token,
  // Its own token refused (taken back, or the manager lost it): connect with the shared token and wait
  // for approval. With no shared token (it joined with a code), it keeps its token and waits for a new code.
  onRejected: () => {
    if (!deviceToken.current) return false;
    if (!config.token) {
      log('The manager no longer knows the token of this computer. Make a pairing code under Access and run: session-manager worker join <manager> <code>');
      return false;
    }
    log('The manager no longer knows the token of this computer: connecting again, to be approved under Access.');
    void deviceToken.clear();
    return true;
  },
  lookup: createTailnetLookup(),
  hello: async () => {
    lastDevice = await deviceInfo();
    // Each session with how far its streams have got: the manager asks (resend) for what it lacks.
    const hello: WorkerMessage = { type: 'hello', device: lastDevice, sessions: [...sessions.list(), ...(found?.list() ?? [])], heads: { ...sessions.heads(), ...(found?.heads() ?? {}) } };
    reported.note(hello);
    return hello;
  },
  onMessage: handle,
  snapshot: id => sessions.snapshot(id),
});

// A conversation the agy map no longer reads goes to the manager, which works out a new map.
onAgyTrouble(sample => {
  log(`agy conversation not read as expected (${sample.reason}); asking the manager for a new map.`);
  send({ type: 'readerTrouble', provider: 'agy', sample });
});

// Periodic work, staggered so no two start in the same moment.
const every = (ms: number, first: number, work: () => Promise<void>) => {
  setTimeout(() => {
    void work().catch(() => {});
    setInterval(() => void work().catch(() => {}), ms).unref();
  }, first).unref();
};
every(30 * 60_000, 5_000, () => refreshAgy());
every(60 * 60_000, 30_000, () => checkHealth());
every(60_000, 47_000, () => refreshDevice());

async function shutdown(code = 0): Promise<void> {
  found?.stop();
  follower.close();
  sessions.shutdown();
  connection?.stop();
  await state.flush();
  process.exit(code);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
onRestartRequest(data, 'worker', () => {
  log('Restart requested; exiting so the service starts the current code.');
  void shutdown(0);
});

const terminal = clis.find(c => isTerminal(c.provider));
log(`Worker ${state.deviceId}: CLIs ${clis.filter(c => !isTerminal(c.provider)).map(c => c.provider).join(', ') || 'none found'}; ` +
  `terminals from the dashboard: ${terminal ? `on (${terminal.provider})` : config.terminals ? 'on, but none is installed' : 'off'}; ` +
  `${config.roots.length} approved folders; sessions started outside the app: ${config.discover === 'off' ? 'not shown' : config.discover === 'all' ? 'all shown' : 'shown when in approved folders'}.`);
found?.start();
connection.start();
