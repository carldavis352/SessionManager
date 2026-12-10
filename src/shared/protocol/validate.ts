// Runtime checks for every message that arrives over a socket. Use checkX for the reason a message
// was refused (for a log line), isX as a type guard.
import {
  anyObject, bool, commitHash, deepKeys, gitRef, gitRev, guard, id, int, isObject, list, literal, nullable, oneOf, opt, pattern, record, shape,
  someOf, str, text, union,
} from './checks.ts';
import type { Check } from './checks.ts';
import type { BrowserMessage, ManagerMessage, WorkerMessage } from './messages.ts';
import { fileName, label } from './names.ts';
import { COMMIT_EMAIL, GIT_EMAIL } from './repos.ts';
import type { RepoAskKind } from './repos.ts';
import { promptSources } from './sessions.ts';
import { MAX_CARRIED_BYTES, MAX_CARRIED_DOCS } from './files.ts';
import { MAX_SKILL_FILES, MAX_SKILL_FILES_BYTES, MAX_SKILL_PATH, skillFilesHashPattern } from './skillfiles.ts';

/** The hash naming a skill's files (hex SHA-256). */
const skillHash: Check = (v, at) => (typeof v === 'string' && skillFilesHashPattern.test(v) ? undefined : `${at} must be a hash (64 hex digits)`);
import { chatMessage, deviceInfo, effort, model, provider, remoteControl, replyFields, sessionInfo, toolStep } from './shapes.ts';

/** Terminal sizes a page or the manager may ask for. */
const cols = int(1, 1000);
const rows = int(1, 500);
const optText = opt(text);
const optBool = opt(bool);
/** A running count (messages handed over, characters of output). */
const count = int(0);

// ---- Worker to manager ------------------------------------------------------------------------

const workerShapes: Record<WorkerMessage['type'], Check> = {
  // One session the manager cannot take is left out, not the whole device.
  hello: shape({ device: deviceInfo, sessions: someOf(sessionInfo, 10_000), heads: opt(record(shape({ messages: count, output: count }), 10_000)) }),
  device: shape({ device: deviceInfo }),
  session: shape({ session: sessionInfo }),
  gone: shape({ sessionId: id }),
  output: shape({ sessionId: id, data: text, end: opt(count) }),
  snapshot: shape({ sessionId: id, data: text, end: opt(count) }),
  messages: shape({ sessionId: id, messages: list(chatMessage), replace: optBool, steps: opt(list(toolStep)), upTo: opt(count) }),
  activity: shape({ sessionId: id, at: text, busy: optBool }),
  fileChanged: shape({ path: text, file: text }),
  // The sample itself is checked by asAgySample (transcripts/agysample.ts), where it is used.
  readerTrouble: shape({ provider: literal('agy'), sample: anyObject }),
  enrolledAck: shape({ deviceId: id }),
  reply: shape(replyFields),
};

/** Every message is first checked for keys that reach a prototype, at any depth. */
const checked = (shapes: Record<string, Check>): Check => (v, at = 'message') => deepKeys(v, at) ?? union('type', shapes)(v, at);

export const checkWorkerMessage: Check = checked(workerShapes);
export const isWorkerMessage = guard<WorkerMessage>(checkWorkerMessage);

// ---- Browser to manager -----------------------------------------------------------------------

const browserShapes: Record<BrowserMessage['type'], Check> = {
  subscribe: shape({ sessionId: nullable(id) }),
  input: shape({ sessionId: id, data: str(64 * 1024) }),
  resize: shape({ sessionId: id, cols, rows }),
  away: shape({ away: bool }),
};

export const checkBrowserMessage: Check = checked(browserShapes);
export const isBrowserMessage = guard<BrowserMessage>(checkBrowserMessage);

// ---- Manager to worker ------------------------------------------------------------------------

const repoPick = shape({ path: text, from: optText, lines: opt(list(int(0))), diff: optText });
const picks = list(repoPick, 10_000);
const commitEmail = nullable(pattern(COMMIT_EMAIL, 'an email address'));
const optEmail = opt(pattern(COMMIT_EMAIL, 'an email address'));

const repoAskShapes: Record<RepoAskKind, Check> = {
  status: shape({}),
  log: shape({ limit: opt(int(1, 10_000)), skip: opt(int(0)) }),
  commit: shape({ hash: commitHash }),
  list: shape({ dir: optText }),
  read: shape({ file: text, rev: opt(gitRev), watch: optBool }),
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
  compare: shape({ base: gitRev, head: gitRev }),
  switch: shape({ branch: gitRef, track: opt(gitRef), create: optBool, leave: optBool }),
  restore: shape({}),
  dropLeft: shape({ id: commitHash }),
  commitEmail: shape({ email: commitEmail, was: optEmail, back: opt(pattern(GIT_EMAIL, 'an email')) }),
  trust: shape({ id: pattern(/^[0-9a-f]{24}$/, 'the id of what was shown') }),
};

const request = (fields: Record<string, Check>) => shape({ requestId: id, ...fields });
const both = (a: Check, b: Check): Check => (v, at) => a(v, at) ?? b(v, at);

/** What start may resume: a CLI's conversation ID (an argument to it), or for tmux the name of a tmux session (checked with isTmuxName where used). */
const resumeFor: Check = (v, at) => {
  if (!isObject(v) || v.resume === undefined) return undefined;
  return (v.provider === 'tmux' ? label : id)(v.resume, `${at}.resume`);
};

const managerShapes: Record<ManagerMessage['type'], Check> = {
  start: both(request({
    provider, cwd: text, dirs: opt(list(text, 100)), prompt: optText, model: opt(model), effort: opt(effort),
    resume: opt(str(128)), cols: opt(cols), rows: opt(rows), startedBy: text, source: opt(oneOf(promptSources)),
    id: opt(id), tools: opt(str(4096)), remoteControl: opt(remoteControl),
    docs: opt(list(shape({ path: str(1000), text: opt(str(MAX_CARRIED_BYTES)), data: opt(str(Math.ceil(MAX_CARRIED_BYTES * 4 / 3) + 4)) }), MAX_CARRIED_DOCS)),
  }), resumeFor),
  input: shape({ sessionId: id, data: text }),
  prompt: request({ sessionId: id, text, source: opt(oneOf(promptSources)) }),
  resize: shape({ sessionId: id, cols, rows }),
  redraw: shape({ sessionId: id }),
  resend: shape({ sessionId: id, messagesAfter: opt(count), snapshot: optBool }),
  stop: request({ sessionId: id }),
  resume: request({ sessionId: id, session: opt(sessionInfo), choice: opt(shape({ model: opt(model), effort: opt(effort) })),
    remoteControl: opt(nullable(remoteControl)) }),
  forget: request({ sessionId: id }),
  folders: request({ path: optText, query: optText }),
  browse: request({ path: optText, query: optText, hidden: optBool, uploads: optText }),
  terminals: request({}),
  // A label: the worker gives tmux only names that pass isTmuxName.
  endTerminal: request({ name: label }),
  file: request({ sessionId: id, name: fileName, data: text, kind: opt(oneOf(['picture', 'file'] as const)), folder: optText }),
  capture: request({ sessionId: id, lines: opt(int(1, 1_000_000)) }),
  repos: request({ fresh: optBool }),
  repo: request({ path: text, ask: union('what', repoAskShapes) }),
  doc: request({ sessionId: id, path: text }),
  chat: request({ sessionId: id, provider, transcriptPath: optText, providerSessionId: opt(id) }),
  // agentId is a label; the worker uses it in a file name only when it passes isSafeId.
  subagents: request({ provider, transcriptPath: text, agentId: opt(label) }),
  checkClis: request({}),
  takeover: request({ sessionId: id, endOriginal: bool, startedBy: text }),
  readerMaps: shape({ maps: shape({ agy: opt(anyObject) }) }),
  sessionTools: shape({ tokens: record(str(4096), 10_000, id) }),
  enrolled: shape({ deviceId: id, token: str(512) }),
  skillFiles: request({ sessionId: id, skillId: id, hash: skillHash, drop: optBool, files: opt(list(shape({ path: str(MAX_SKILL_PATH), data: str(Math.ceil(MAX_SKILL_FILES_BYTES * 4 / 3) + 4) }), MAX_SKILL_FILES)) }),
  fork: request({ provider, cwd: text, from: id, at: id, model: opt(model) }),
};

export const checkManagerMessage: Check = checked(managerShapes);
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
