// Request bodies on the remote listener: small, and in on time. A client that sends a body slowly
// (holding a connection open a byte at a time) is cut off at the deadline.
import type { IncomingMessage } from 'node:http';
import { HubError } from '../hub/errors.ts';
import { readBody } from '../http/respond.ts';

/** What anyone may send without credentials (forms, registrations). */
export const SMALL_BODY = 8 * 1024;
/** How long an unauthenticated body may take (tests shorten it). */
export const bodyTiming = { deadlineMs: 10_000 };

export function readWithin(req: IncomingMessage, limit: number, deadlineMs = bodyTiming.deadlineMs): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Too slow: answered 408, and the connection is closed once that is sent (see server.ts).
    const timer = setTimeout(() => reject(new HubError('The request body took too long', 408)), deadlineMs);
    readBody(req, limit).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** An error from a client that went away (reset, aborted): nothing to answer and nothing to log. */
export const isAbort = (e: unknown): boolean => {
  const code = (e as { code?: string })?.code;
  return code === 'ECONNRESET' || code === 'ECONNABORTED' || code === 'ERR_STREAM_PREMATURE_CLOSE' || (e as Error)?.message === 'aborted';
};
