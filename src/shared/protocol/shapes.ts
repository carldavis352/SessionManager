// Checks for the data types that travel inside messages (sessions, devices, chat).
import { anyObject, bool, id, int, list, num, oneOf, opt, pathText, pattern, shape, someOf, str, text } from './checks.ts';
import type { Check } from './checks.ts';
import { toolKinds } from './chat.ts';
import { effortPattern, modelPattern } from './models.ts';
import { label } from './names.ts';
import { isRemoteName, providerNames, remoteUrlPattern, sessionStatuses } from './sessions.ts';

const optText = opt(text);
const optBool = opt(bool);
const optId = opt(id);

export const provider = oneOf(providerNames);
export const model = pattern(modelPattern, 'a model name (letters, digits and . : / @ [ ] + -, not starting with -)');
export const effort = pattern(effortPattern, 'an effort (a short lower-case word)');

/** Remote Control for a Claude session, with the name it is listed under there. */
export const remoteControl = shape({ name: opt((v, at) => (isRemoteName(v) ? undefined : `${at} is not a name Remote Control can be given`)) });
const remoteUrl = pattern(remoteUrlPattern, 'a Remote Control address');

export const toolStep = shape({
  id, tool: optText, kind: opt(oneOf(toolKinds)), title: optText, input: optText, output: optText,
  done: optBool, failed: optBool, added: opt(int(0)), removed: opt(int(0)), timestamp: opt(str(64)),
});

export const chatMessage = shape({
  role: oneOf(['user', 'assistant'] as const), text, timestamp: opt(str(64)), id: optId, seq: opt(int(0)), steps: opt(list(toolStep)),
});

const ranWith = shape({ model: optText, effort: optText });
const docInfo = shape({ path: pathText, size: num, at: text });

export const sessionInfo = shape({
  id, deviceId: id, provider, providerSessionId: opt(label), cwd: text, dirs: opt(list(text)), title: optText, name: optText,
  uploadsTo: optText, status: oneOf(sessionStatuses), exitCode: opt(int()), pid: opt(int(0)), createdAt: text,
  lastActivityAt: optText, lastMessageAt: optText, transcriptPath: optText, startedBy: text,
  external: opt(shape({ match: oneOf(['exact', 'likely'] as const), busy: optBool, source: optText, background: optBool })),
  movedTo: opt(shape({ deviceId: id, sessionId: id, at: text, stopPending: optBool })),
  skills: opt(someOf(label)), model: optText, effort: optText, ran: opt(ranWith), docs: opt(someOf(docInfo)), asking: optText, tools: optBool,
  remoteControl: opt(remoteControl), remoteUrl: opt(remoteUrl), remoteRefused: optBool,
});

const modelOption = shape({ id: model, name: optText, efforts: opt(list(text)) });
const cliHealth = shape({
  checkedAt: text, version: optText, latest: optText, channel: optText, updateNote: optText,
  signedIn: optBool, account: optText, signedInUntil: optText, error: optText,
});
const cliInfo = shape({
  provider, path: text, models: opt(list(modelOption)), efforts: opt(list(text)),
  defaultModel: optText, defaultEffort: optText, health: opt(cliHealth),
});
const githubHealth = shape({ checkedAt: text, git: opt(anyObject), gh: opt(anyObject) });

/** DeviceInfo's yes-or-no capabilities. */
const capabilities = [
  'browse', 'uploads', 'repos', 'commits', 'sync', 'findFiles', 'addDirs', 'chooseModel', 'switchModel', 'carryDocs', 'createFiles', 'discardChanges',
  'switchBranches', 'discardLeft', 'compareBranches', 'attachFiles', 'uploadFolders', 'browseFiles', 'commitEmail', 'docs',
  'toolSteps', 'forks', 'fullChat', 'cliHealth', 'githubHealth', 'sessionTools', 'subagents', 'remoteControl', 'skillFiles',
] as const;

export const deviceInfo = shape({
  id, name: str(200), hostname: str(255), platform: str(40), arch: str(40), tailscaleIp: opt(str(64)),
  clis: list(cliInfo, 50), roots: list(text, 500), uploadFolder: optText, github: opt(githubHealth),
  ...Object.fromEntries(capabilities.map(c => [c, optBool])),
});

// Names in these only describe: they are labels, and a worker checks them again where it uses them (names.ts).
export const tmuxSession = shape({ name: label, windows: int(0), attached: bool, createdAt: optText, open: optBool });
export const subagentInfo = shape({
  id: label, type: optText, description: optText, model: optText, running: bool,
  startedAt: optText, endedAt: optText, status: optText, toolUseId: optText,
});

const folderListing = shape({ path: optText, parent: optText, folders: someOf(shape({ path: text, name: text })), truncated: optBool });
const browseListing = shape({ path: optText, parent: optText, entries: someOf(shape({ path: text, name: text, folder: optBool })), truncated: optBool });
const repoInfo = shape({ path: text, name: text, changed: int(0), error: optText });
const docFile = shape({ path: text, size: num, text: optText, data: optText, missing: optBool, tooBig: optBool });

/**
 * A worker's reply: every answer it may carry is checked for its outline; large repository answers
 * pass whole. In lists, an entry that does not fit is left out rather than refusing the reply.
 */
export const replyFields: Record<string, Check> = {
  requestId: id, ok: bool, error: optText, session: opt(sessionInfo), folders: opt(folderListing), browse: opt(browseListing),
  terminals: opt(someOf(tmuxSession)), file: optText, text: optText, repos: opt(someOf(repoInfo)), repo: opt(anyObject),
  doc: opt(docFile), forked: optId, chat: opt(list(chatMessage)), subagents: opt(someOf(subagentInfo)), cut: optBool,
  skillFolder: optText, missing: optBool,
};
