// Runtime checks for every message that arrives over a socket. Use checkX for the reason a message
// was refused (for a log line), isX as a type guard.
import { anyObject, bool, guard, id, int, list, literal, nullable, oneOf, opt, pattern, record, shape, str, text, union } from './checks.ts';
import type { Check } from './checks.ts';
import type { BrowserMessage, ManagerMessage, WorkerMessage } from './messages.ts';
import { COMMIT_EMAIL } from './repos.ts';
import type { RepoAskKind } from './repos.ts';
import { chatMessage, deviceInfo, effort, model, provider, replyFields, sessionInfo, toolStep } from './shapes.ts';

/** Terminal sizes a page or the manager may ask for. */
const cols = int(1, 1000);
const rows = int(1, 500);
const optText = opt(text);
const optBool = opt(bool);

// ---- Worker to manager ------------------------------------------------------------------------

const workerShapes: Record<WorkerMessage['type'], Check> = {
  hello: shape({ device: deviceInfo, sessions: list(sessionInfo, 10_000) }),
  device: shape({ device: deviceInfo }),
  session: shape({ session: sessionInfo }),
  gone: shape({ sessionId: id }),
  output: shape({ sessionId: id, data: text }),
  snapshot: shape({ sessionId: id, data: text }),
  messages: shape({ sessionId: id, messages: list(chatMessage), replace: optBool, steps: opt(list(toolStep)) }),
  fileChanged: shape({ path: text, file: text }),
  // The sample itself is checked by asAgySample (transcripts/agysample.ts), where it is used.
  readerTrouble: shape({ provider: literal('agy'), sample: anyObject }),
  reply: shape(replyFields),
};

export const checkWorkerMessage: Check = (v, at = 'message') => union('type', workerShapes)(v, at);
export const isWorkerMessage = guard<WorkerMessage>(checkWorkerMessage);

// ---- Browser to manager -----------------------------------------------------------------------

const browserShapes: Record<BrowserMessage['type'], Check> = {
  subscribe: shape({ sessionId: nullable(id) }),
  input: shape({ sessionId: id, data: str(64 * 1024) }),
  resize: shape({ sessionId: id, cols, rows }),
  away: shape({ away: bool }),
};

export const checkBrowserMessage: Check = (v, at = 'message') => union('type', browserShapes)(v, at);
export const isBrowserMessage = guard<BrowserMessage>(checkBrowserMessage);

// ---- Manager to worker ------------------------------------------------------------------------

const repoPick = shape({ path: text, from: optText, lines: opt(list(int(0))), diff: optText });
const picks = list(repoPick, 10_000);
const commitEmail = nullable(pattern(COMMIT_EMAIL, 'an email address'));
const optEmail = opt(pattern(COMMIT_EMAIL, 'an email address'));

const repoAskShapes: Record<RepoAskKind, Check> = {
  status: shape({}),
  log: shape({ limit: opt(int(1, 10_000)), skip: opt(int(0)) }),
  commit: shape({ hash: id }),
  list: shape({ dir: optText }),
  read: shape({ file: text, rev: opt(id), watch: optBool }),
  write: shape({ file: text, text, version: optText }),
  create: shape({ file: text, folder: optBool, data: optText, replace: optBool }),
  diff: shape({ file: text, watch: optBool }),
  files: shape({}),
  newCommit: shape({ message: text, files: picks }),
  draft: shape({ cli: provider, files: picks }),
  discard: shape({ files: picks }),
  fetch: shape({}),
  pull: shape({}),
  push: shape({}),
  branches: shape({}),
  compare: shape({ base: id, head: id }),
  switch: shape({ branch: id, track: opt(id), create: optBool, leave: optBool }),
  restore: shape({}),
  dropLeft: shape({ id }),
  commitEmail: shape({ email: commitEmail, was: optEmail, back: optEmail }),
};

const request = (fields: Record<string, Check>) => shape({ requestId: id, ...fields });

const managerShapes: Record<ManagerMessage['type'], Check> = {
  start: request({
    provider, cwd: text, dirs: opt(list(text, 100)), prompt: optText, model: opt(model), effort: opt(effort),
    resume: opt(id), cols: opt(cols), rows: opt(rows), startedBy: text,
  }),
  input: shape({ sessionId: id, data: text }),
  prompt: request({ sessionId: id, text }),
  resize: shape({ sessionId: id, cols, rows }),
  redraw: shape({ sessionId: id }),
  stop: request({ sessionId: id }),
  resume: request({ sessionId: id, session: opt(sessionInfo) }),
  forget: request({ sessionId: id }),
  folders: request({ path: optText, query: optText }),
  browse: request({ path: optText, query: optText, hidden: optBool, uploads: optText }),
  terminals: request({}),
  endTerminal: request({ name: id }),
  file: request({ sessionId: id, name: id, data: text, kind: opt(oneOf(['picture', 'file'] as const)), folder: optText }),
  capture: request({ sessionId: id, lines: opt(int(1, 1_000_000)) }),
  repos: request({}),
  repo: request({ path: text, ask: union('what', repoAskShapes) }),
  doc: request({ sessionId: id, path: text }),
  chat: request({ sessionId: id, provider, transcriptPath: optText, providerSessionId: opt(id) }),
  subagents: request({ provider, transcriptPath: text, agentId: opt(id) }),
  checkClis: request({}),
  takeover: request({ sessionId: id, endOriginal: bool, startedBy: text }),
  readerMaps: shape({ maps: shape({ agy: opt(anyObject) }) }),
  sessionTools: shape({ tokens: record(str(4096)) }),
  fork: request({ provider, cwd: text, from: id, at: id, model: opt(model) }),
};

export const checkManagerMessage: Check = (v, at = 'message') => union('type', managerShapes)(v, at);
export const isManagerMessage = guard<ManagerMessage>(checkManagerMessage);

/**
 * Parses a socket frame as JSON and checks it. Returns the message, or the reason it was refused
 * (never the frame itself, which may hold secrets).
 */
export function parseMessage<T>(frame: string, check: Check): { message: T } | { problem: string } {
  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return { problem: 'message is not JSON' };
  }
  const problem = check(value, 'message');
  return problem ? { problem } : { message: value as T };
}
