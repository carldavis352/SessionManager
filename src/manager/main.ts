// The manager: serves the dashboard and its API, and takes the workers' connections.
// `node src/manager/main.ts init` writes a manager.json with fresh tokens.
import { mkdir } from 'node:fs/promises';
import { dataDir } from '../shared/config.ts';
import { onRestartRequest } from '../shared/files.ts';
import { tailscaleStatus } from '../shared/tailscale.ts';
import { assistantInfo, createAssistant } from './ai/index.ts';
import { Hosts, tailnetAddresses } from './auth/hosts.ts';
import { ConfigError, initManagerConfig, loadManagerConfig, managerConfigPath } from './config.ts';
import { Hub } from './hub/index.ts';
import { listenWithRetry } from './listen.ts';
import { publishedVersions } from './published.ts';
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
hub.parts.assistant = assistantInfo(createAssistant(config.assistant));

// The names it answers to: its own, localhost, what manager.json lists, and its tailnet name and addresses.
const hosts = new Hosts([...(config.publicNames ?? []), config.host]);
const { server, close } = createManagerServer(hub, { ...config, hosts });
listenWithRetry(server, config.port, config.host).then(
  () => console.log(`Manager listening on http://${config.host}:${config.port} (workers connect to /worker)`),
  e => { console.error(e); process.exit(1); },
);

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
  void close().finally(() => {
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
