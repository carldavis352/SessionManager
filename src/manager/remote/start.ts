// Starting the remote access listener, or refusing to: it serves TLS itself (the certificate files
// in manager.json) or plain http on this machine only, behind a TLS proxy ('proxy'). It never
// serves plain http to the network. The signing keys are read from the data folder (made there if
// missing).
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { isLoopbackHost } from '../../shared/address.ts';
import type { RemoteConfig } from '../../shared/remoteconfig.ts';
import { startProblems } from '../../shared/remoteconfig.ts';
import { listenWithRetry } from '../listen.ts';
import type { RemoteAccess } from './index.ts';
import type { Restrict } from './keys.ts';
import { KeyRing, ensureKeys, keysPath } from './keys.ts';
import { createRemoteServer } from './server.ts';

export class RemoteStartError extends Error {
  override name = 'RemoteStartError';
}

export interface RemoteListener {
  server: Server;
  port: number;
  close: () => Promise<void>;
}

export async function startRemote(remote: RemoteAccess, config: RemoteConfig, options: { dataDir: string; log?: (line: string) => void; now?: () => number; restrict?: Restrict }): Promise<RemoteListener> {
  const log = options.log ?? console.log;
  const problems = [...new Set([...config.problems, ...startProblems(config)])];
  if (problems.length) throw new RemoteStartError(`Remote access is not started:\n- ${problems.join('\n- ')}`);
  let tls: { cert: Buffer; key: Buffer } | undefined;
  if (config.tls === 'proxy') {
    // Checked again here, whatever the settings said: plain http only on a loopback address.
    if (!isLoopbackHost(config.host)) throw new RemoteStartError(`Remote access is not started: plain http (tls "proxy") is served on this machine only, not on ${config.host}.`);
  } else if (config.tls) {
    try {
      tls = { cert: await readFile(config.tls.cert), key: await readFile(config.tls.key) };
    } catch (e) {
      throw new RemoteStartError(`Remote access is not started: cannot read its certificate files (${(e as NodeJS.ErrnoException).code ?? 'unreadable'}).`);
    }
  }
  const { keys, written } = await ensureKeys(keysPath(options.dataDir), options.restrict ? { restrict: options.restrict } : {});
  if (written) log('Remote access: made new signing keys in the data folder.');
  const oauth = remote.useKeys(new KeyRing(keys), options.now);
  let made: ReturnType<typeof createRemoteServer>;
  try {
    made = createRemoteServer(remote, oauth, config, tls);
  } catch (e) {
    throw new RemoteStartError(`Remote access is not started: ${(e as Error).message}`);
  }
  const { server } = made;
  await listenWithRetry(server, config.port, config.host, { log });
  const port = (server.address() as AddressInfo).port;
  log(`Remote access (experimental) listening on ${tls ? 'https' : 'http, behind a TLS proxy,'} ${config.host}:${port} for ${config.publicUrl}/mcp`);
  return {
    server, port,
    close: () => new Promise<void>(resolve => {
      made.stop();
      remote.close();
      server.close(() => resolve());
      server.closeIdleConnections();
      setTimeout(() => server.closeAllConnections(), 2_000).unref();
    }),
  };
}
