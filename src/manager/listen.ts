import type { Server } from 'node:http';

// EADDRNOTAVAIL: listening on a Tailscale IP before Tailscale is up.
// EADDRINUSE: a previous manager process still holds the port while exiting.
const RETRYABLE = new Set(['EADDRNOTAVAIL', 'EADDRINUSE']);

/** Listens, retrying until the address is available instead of crashing. */
export function listenWithRetry(server: Server, port: number, host: string,
  options: { retryMs?: number; log?: (line: string) => void } = {}): Promise<void> {
  const retryMs = options.retryMs ?? 5_000;
  const log = options.log ?? console.log;
  let reported = '';
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const onError = (e: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        if (!e.code || !RETRYABLE.has(e.code)) return reject(e);
        if (reported !== e.code) {
          reported = e.code;
          log(`Cannot listen on ${host}:${port} yet (${e.code}); retrying every ${retryMs / 1000}s`);
        }
        setTimeout(attempt, retryMs);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    };
    attempt();
  });
}
