// Moving work to another device: which folder it continues in there, and the
// first prompt that tells the new session what the old one was doing.
import type { ChatMessage, RepoInfo, SessionInfo } from '../../shared/protocol/index.ts';
import { normPath } from '../../shared/transcripts/paths.ts';
import { repoKey } from './repos.ts';

const segments = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').split('/');
const windowsPath = (path: string) => /^[A-Za-z]:/.test(path) || path.includes('\\');

/**
 * The same folder under another device's approved folders, e.g.
 * C:\github\app -> /home/pi/github/app. Undefined when the folder is outside
 * the source's approved folders or the target has no obvious counterpart.
 */
export function matchingFolder(cwd: string, fromRoots: string[], toRoots: string[]): string | undefined {
  const fold = (s: string) => windowsPath(cwd) ? s.toLowerCase() : s;
  const path = segments(cwd);
  const root = fromRoots.map(segments)
    .filter(r => r.length <= path.length && r.every((part, i) => fold(part) === fold(path[i]!)))
    .sort((a, b) => b.length - a.length)[0];
  if (!root) return undefined;
  // Prefer the approved folder with the same name (github -> github); otherwise only a sole one is obvious.
  const name = root.at(-1)!.toLowerCase();
  const named = toRoots.filter(r => segments(r).at(-1)!.toLowerCase() === name);
  const to = named.length === 1 ? named[0] : toRoots.length === 1 ? toRoots[0] : undefined;
  if (!to) return undefined;
  return [to.replace(/[\\/]+$/, ''), ...path.slice(root.length)].join('/');
}

interface Side {
  deviceId: string;
  roots: string[];
  /** The repositories the device listed (what it listed last, for one that is offline now). */
  repos: RepoInfo[];
}

/**
 * The folder of the same repository on another device: found by its origin, so it is found
 * whatever folder it is kept in there; failing that, the same folder under the approved folders,
 * when that is a repository there. Undefined when the other device does not have it.
 */
export function sameRepoOn(path: string, from: Side, to: Side): string | undefined {
  const mine = from.repos.find(r => normPath(r.path) === normPath(path));
  // A repository without an origin is only itself (its key names its device).
  const key = mine?.remote ? repoKey(mine, from.deviceId) : undefined;
  const byOrigin = key ? to.repos.find(r => r.remote && repoKey(r, to.deviceId) === key) : undefined;
  if (byOrigin) return byOrigin.path;
  const guess = matchingFolder(path, from.roots, to.roots);
  return guess ? to.repos.find(r => normPath(r.path) === normPath(guess))?.path : undefined;
}

export interface Handoff {
  session: SessionInfo;
  /** Name of the device the work is coming from. */
  from: string;
  sameDevice: boolean;
  summary?: string;
  messages: ChatMessage[];
  /** Anything the person or agent moving it wants the new session to know. */
  note?: string;
  /** The other folders it works in here, as the old session did there. */
  also?: string[];
  /** The other repositories the old session worked in that this device does not have. */
  missing?: string[];
  /** The documents it wrote for the owner: carried to the new session's Docs folder, or left with it. */
  docs?: { carried: string[]; left: string[] };
}

const clip = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, max)} [… shortened]`;

/** The newest messages that fit, oldest first. */
function lastMessages(messages: ChatMessage[], count: number, each: number, total: number): string[] {
  const out: string[] = [];
  let size = 0;
  for (const m of messages.slice(-count).reverse()) {
    const line = `[${m.role}] ${clip(m.text.trim(), each)}`;
    size += line.length;
    if (out.length && size > total) break;
    out.unshift(line);
  }
  return out;
}

/**
 * The first prompt of a session forked from another at one of its messages, for a CLI whose
 * conversation cannot be cut there: the messages up to it (`messages` ends with it), and what the
 * owner asked the fork to do, if anything.
 */
export function forkPrompt(f: { session: SessionInfo; messages: ChatMessage[]; prompt?: string }): string {
  const s = f.session;
  const title = s.name ?? s.title ?? s.cwd.split(/[\\/]/).filter(Boolean).pop() ?? s.cwd;
  const recent = lastMessages(f.messages, 30, 4_000, 40_000);
  return [
    `Fork of: ${title}`,
    `This conversation is a fork of another ${s.provider} session in ${s.cwd}, from the point its last message below ` +
      'was written. What that session did after it is not part of this one, though what it changed in the folder may still be there.',
    recent.length ? `Its messages up to that point:\n${recent.join('\n\n')}` : '',
    f.prompt?.trim() ? `What to do now:\n${f.prompt.trim()}` : 'Say in a sentence or two where things stood at that point, then wait for what to do next.',
  ].filter(Boolean).join('\n\n');
}

/** The first prompt of the session that takes the work over. Its first line becomes the title. */
export function handoffPrompt(h: Handoff): string {
  const s = h.session;
  const title = s.name ?? s.title ?? s.cwd.split(/[\\/]/).filter(Boolean).pop() ?? s.cwd;
  // With a summary the last few messages only show where it stopped; without one they are all there is.
  const recent = h.summary ? lastMessages(h.messages, 6, 2_000, 10_000) : lastMessages(h.messages, 30, 4_000, 40_000);
  return [
    `Continue from ${h.from}: ${title}`,
    `This work was started in another ${s.provider} session${h.sameDevice ? ' on this machine' : ` on ${h.from}`}, in ${s.cwd}. ` +
      'It has been moved to you; pick it up where that session left off.',
    h.note?.trim() ? `Note from whoever moved it:\n${h.note.trim()}` : '',
    h.also?.length ? `It also worked in other repositories, which you have here too:\n${h.also.map(path => `- ${path}`).join('\n')}` : '',
    h.missing?.length ? `It also worked in ${h.missing.join(', ')}, which ${h.sameDevice ? 'you were not given' : 'this machine does not have'}. Say so if the work needs them.` : '',
    h.docs?.carried.length ? `The documents it wrote for the owner are in your own documents folder too: ${h.docs.carried.join(', ')}. Read them where they matter to the work.` : '',
    h.docs?.left.length ? `It also wrote these documents, which stayed with that session: ${h.docs.left.join(', ')}.` : '',
    h.summary ? `Summary of that session:\n${h.summary.trim()}` : '',
    recent.length ? `Its last messages:\n${recent.join('\n\n')}` : '',
    (h.sameDevice ? '' : 'Anything that session changed but did not commit and push is not on this machine. ') +
      'Before changing anything, look at what this folder contains (for example git status and git log), ' +
      'say briefly what you found, then carry on with the next step.',
  ].filter(Boolean).join('\n\n');
}
