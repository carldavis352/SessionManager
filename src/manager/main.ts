// The manager: serves the dashboard and its API, and takes the workers' connections.
// `node src/manager/main.ts init` writes a manager.json with fresh tokens.
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { dataDir } from '../shared/config.ts';
import { remoteSettings } from '../shared/remoteconfig.ts';
import { onRestartRequest } from '../shared/files.ts';
import { tailscaleStatus } from '../shared/tailscale.ts';
import { listAccountArtifacts, ptySpawner } from './ai/accountartifacts.ts';
import { createAssistant, findClaudeCli } from './ai/assistant.ts';
import { assistantSettings } from './ai/settings.ts';
import { Hosts, tailnetAddresses, trustProxies, trustProxy } from './auth/hosts.ts';
import { ConfigError, initManagerConfig, loadManagerConfig, managerConfigPath } from './config.ts';
import { Hub } from './hub/index.ts';
import { listenWithRetry } from './listen.ts';
import { publishedVersions } from './published.ts';
import { RemoteAccess } from './remote/index.ts';
import { startRemote } from './remote/start.ts';
import type { RemoteListener } from './remote/start.ts';
import { createManagerServer } from './server.ts';
import { Store } from './store/index.ts';

if (process.argv[2] === 'init') {
  const config = await initManagerConfig();
  console.log(`Wrote ${managerConfigPath()}

Dashboard token (sign in with this):   ${config.dashboardToken}
Worker token (put in each worker.json): ${config.workerToken}`);
  process.exit(0);
}

let config: Awaited<ReturnType<typeof loadManagerConfig>>;
try {
  config = await loadManagerConfig();
} catch (e) {
  console.error(e instanceof ConfigError ? e.message : `The manager could not start: ${(e as Error).message}`);
  process.exit(1);
}

await mkdir(dataDir(), { recursive: true, mode: 0o700 });
const store = new Store(config.dbPath);
const hub = new Hub(store);
hub.useOverseer(config.overseer);
// The model behind summaries, questions and drafts (the Claude CLI signed in here, or the API).
let settings: ReturnType<typeof assistantSettings>;
try {
  settings = assistantSettings(config.assistant);
} catch (e) {
  console.error(e instanceof ConfigError ? e.message : `The manager could not start: ${(e as Error).message}`);
  process.exit(1);
}
const assistant = await createAssistant(settings.assistant, dataDir());
hub.ai.use(assistant, settings.summaries, settings.limits);
console.log(assistant.available ? `The manager's AI: ${assistant.backend.name} (${assistant.backend.model})` : `The manager's AI is off: ${assistant.reason}`);

// The owner's whole list of claude.ai artifacts, read through Claude Code here in a folder it
// trusts: soon after starting, every six hours, and when the Artifacts view asks.
// It runs in a folder of its own, empty, in the data folder (or the one the owner names): never in a
// folder with a project's files in it.
const claude = await findClaudeCli();
const artifactsFolder = config.artifactsFolder ?? join(dataDir(), 'artifacts-run');
if (claude) {
  await mkdir(artifactsFolder, { recursive: true, mode: 0o700 });
  hub.artifacts.useLister(async onStart => listAccountArtifacts({ claude, cwd: artifactsFolder, home: homedir(), spawn: await ptySpawner(), onStart }));
  const refreshArtifacts = () => hub.artifacts.refresh().then(list => { if (list.listError) console.log(`Artifact list: ${list.listError}`); }, () => {});
  setTimeout(refreshArtifacts, 2 * 60_000).unref();
  setInterval(refreshArtifacts, 6 * 60 * 60_000).unref();
}

// The names it answers to: its own, localhost, what manager.json lists, and its tailnet name and addresses.
trustProxy(config.trustProxy);
trustProxies(config.trustedProxies);
const hosts = new Hosts([...(config.publicNames ?? []), config.host]);
// Remote access for cloud AI apps (experimental): off unless manager.json turns it on. A problem
// with it keeps it off and is said here; the dashboard runs either way.
const remoteConfig = config.remote ?? remoteSettings(undefined);
const remote = new RemoteAccess(hub, remoteConfig);
const { server, close } = createManagerServer(hub, { ...config, hosts, remote });
listenWithRetry(server, config.port, config.host).then(
  () => console.log(`Manager listening on http://${config.host}:${config.port} (workers connect to /worker)`),
  e => { console.error(e); process.exit(1); },
);
let remoteListener: RemoteListener | undefined;
if (remoteConfig.enabled) {
  startRemote(remote, remoteConfig, { dataDir: dataDir() }).then(l => { remoteListener = l; }, (e: Error) => {
    remote.problem = e.message;
    console.error(e.message);
  });
}

// The tailnet's devices (until Tailscale is up this finds nothing and fills in later).
const refreshTailnet = async () => {
  const status = await tailscaleStatus().catch(() => undefined);
  if (!status) return;
  hub.devices.setTailnet(status.devices);
  hosts.add(status.self?.dnsName, status.self?.name, status.self?.ip, ...tailnetAddresses());
};
void refreshTailnet();
setInterval(() => void refreshTailnet(), 30_000).unref();

// The newest Claude Code and Codex published, for the CLIs view: soon after starting and every six hours.
const lookUpPublished = () => publishedVersions().then(p => hub.devices.setPublished(p), () => {});
setTimeout(lookUpPublished, 20_000).unref();
setInterval(lookUpPublished, 6 * 60 * 60_000).unref();

// Space freed by deleted messages goes back to the disk now and then.
const compact = () => {
  try {
    const freed = store.chat.compact();
    if (freed > 0) console.log(`Database compacted: ${Math.round(freed / 1024)} KB given back`);
  } catch (e) {
    console.error('Database compaction failed', e);
  }
};
setTimeout(compact, 60_000).unref();
setInterval(compact, 6 * 60 * 60_000).unref();

let stopping = false;
const shutdown = () => {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(0), 5_000).unref();
  void Promise.all([close(), remoteListener?.close()]).finally(() => {
    hub.close();
    store.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
onRestartRequest(dataDir(), 'manager', () => {
  console.log('Restart requested; exiting so the service starts the current code.');
  shutdown();
});
