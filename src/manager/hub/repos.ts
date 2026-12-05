// The Repos view on the manager's side: every repository on every connected device by company, and
// each question about one repository passed to its device. Each question is checked with the same
// rules the worker uses (shared validators: paths as text, refs, hashes, emails) and against what
// the device says it can do before it is sent; heavy ones queue per device (requests.ts). A save,
// an upload over a file or a discard tells every page with that file open; a change to what a
// device's list shows tells pages with the list to fetch it again.
import type {
  DashboardMessage, DeviceInfo, ProviderName, RepoAnswer, RepoAsk, RepoBoard, RepoInfo, SessionFiles, SessionInfo, TaskFile,
} from '../../shared/protocol/index.ts';
import { MAX_TEXT_BYTES, MAX_UPLOAD_BYTES, checkManagerMessage } from '../../shared/protocol/index.ts';
import { normPath } from '../../shared/transcripts/index.ts';
import { repoBoard } from '../text/repos.ts';
import type { DeviceRepos } from '../text/repos.ts';
import type { HubContext } from './context.ts';
import type { Dashboards } from './dashboards.ts';
import type { Devices } from './devices.ts';
import { HubError } from './errors.ts';

/** The most sessions whose files the overseer's Files panel shows. */
const MAX_FILES_SESSIONS = 30;
const WRITERS: readonly ProviderName[] = ['claude', 'codex'];

/** What each kind of question needs the device to be able to do, and how it says so when it cannot. */
const NEEDS: Partial<Record<RepoAsk['what'], [keyof RepoCapabilities, string]>> = {
  diff: ['commits', 'commit from here'], newCommit: ['commits', 'commit from here'], draft: ['commits', 'commit from here'],
  fetch: ['sync', 'fetch from here'], pull: ['sync', 'pull from here'], push: ['sync', 'push from here'],
  files: ['findFiles', 'search its files'], create: ['createFiles', 'make files and folders or take uploads'],
  discard: ['discardChanges', 'discard changes from here'], branches: ['switchBranches', 'switch branches from here'],
  switch: ['switchBranches', 'switch branches from here'], restore: ['switchBranches', 'switch branches from here'],
  dropLeft: ['discardLeft', 'discard changes left on a branch'], compare: ['compareBranches', 'compare branches'],
  commitEmail: ['commitEmail', 'set a commit email'],
};
type RepoCapabilities = Pick<DeviceInfo,
  'commits' | 'sync' | 'findFiles' | 'createFiles' | 'discardChanges' | 'switchBranches' | 'discardLeft' | 'compareBranches' | 'commitEmail'>;

/** Questions that change what a device's list of repositories shows. */
const RELISTS = new Set<RepoAsk['what']>(['create', 'newCommit', 'discard', 'fetch', 'pull', 'push', 'switch', 'restore', 'dropLeft', 'commitEmail', 'trust']);

/**
 * How long a device has: a commit runs the repository's hooks, an AI takes its time writing, a remote
 * can be slow, an upload can be large for a small device, a switch can set changes aside and check
 * out a large tree; branches far apart take a while to compare; the rest is quick.
 */
function waitFor(what: RepoAsk['what']): number | undefined {
  switch (what) {
    case 'draft': return 200_000;
    case 'newCommit': case 'create': return 120_000;
    case 'fetch': case 'pull': case 'push': return 150_000;
    case 'switch': case 'restore': return 300_000;
    case 'discard': case 'compare': return 60_000;
    default: return undefined;
  }
}

export class Repos {
  private ctx: HubContext;
  private devices: Devices;
  private dashboards: Dashboards;
  /** Whether the owner gave a copy an email of its own over its company's (set by the hub: commitemails.ts). */
  ownEmail: (deviceId: string, path: string) => boolean = () => false;

  constructor(ctx: HubContext, devices: Devices, dashboards: Dashboards) {
    this.ctx = ctx;
    this.devices = devices;
    this.dashboards = dashboards;
  }

  /** Every repository on every connected device, by company, with the copies of one repository side by side. */
  async board(fresh = false): Promise<RepoBoard> {
    const connected = [...this.ctx.devices.values()].map(d => d.info).filter(d => this.ctx.online(d.id) && d.repos);
    const devices = await Promise.all(connected.map(async (device): Promise<DeviceRepos> => {
      try { return { deviceId: device.id, repos: await this.devices.repos(device.id, fresh) }; } catch (e) { return { deviceId: device.id, error: (e as Error).message }; }
    }));
    const board = repoBoard(devices, this.ctx.store.work.companies());
    for (const copy of board.companies.flatMap(c => c.repos.flatMap(g => g.copies))) if (this.ownEmail(copy.deviceId, copy.path)) copy.ownEmail = true;
    return board;
  }

  /** A repository's changes, history, folders or branches, a file to read or save, or a commit, discard, sync or switch. */
  async ask(deviceId: string, path: unknown, ask: RepoAsk): Promise<RepoAnswer> {
    const device = this.ctx.onlineDevice(deviceId);
    if (!device.repos) throw new HubError(`${device.name} cannot show repositories.`, 409);
    if (typeof path !== 'string' || !path.trim() || path.length > 4096) throw new HubError('Which repository?');
    const need = NEEDS[ask?.what];
    if (need && !device[need[0]]) throw new HubError(`The worker on ${device.name} is too old to ${need[1]}; update it there first.`, 409);
    this.check(path, ask);
    if (RELISTS.has(ask.what) || ask.what === 'write') this.devices.forgetRepos(deviceId);
    const reply = await this.ctx.ask(deviceId, { type: 'repo', path, ask }, waitFor(ask.what));
    const answer = reply.repo;
    if (!answer) throw new HubError('The device did not answer', 502);
    // A file saved, written over by an upload, or put back as it was: any page with it open reads it again now.
    const written = ask.what === 'write' ? (answer.file && !answer.file.conflict ? [ask.file] : [])
      : ask.what === 'create' && ask.replace === true && !ask.folder && !answer.file?.exists ? [ask.file]
        : ask.what === 'discard' ? (answer.discarded ?? []).slice(0, 100) : [];
    for (const file of written) this.dashboards.toAll({ type: 'fileChanged', deviceId, path, file } satisfies DashboardMessage);
    if (RELISTS.has(ask.what)) this.dashboards.toAll({ type: 'reposChanged', deviceId });
    return answer;
  }

  /** Refuses a question the device would refuse anyway, before it is sent: the same checks the worker makes of the message. */
  private check(path: string, ask: RepoAsk): void {
    if (ask.what === 'write' && typeof ask.text === 'string' && ask.text.length > MAX_TEXT_BYTES) {
      throw new HubError(`That is larger than ${MAX_TEXT_BYTES / 1024 / 1024} MB, which is more than can be saved from here`, 413);
    }
    if (ask.what === 'create' && typeof ask.data === 'string' && ask.data.length > Math.ceil(MAX_UPLOAD_BYTES / 3) * 4) {
      throw new HubError(`That is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB, which is more than can be uploaded from here`, 413);
    }
    if ((ask.what === 'newCommit' || ask.what === 'draft' || ask.what === 'discard') && (!Array.isArray(ask.files) || !ask.files.length)) {
      throw new HubError(`Choose at least one file to ${ask.what === 'discard' ? 'discard' : 'commit'}`);
    }
    if (ask.what === 'newCommit' && (typeof ask.message !== 'string' || !ask.message.trim())) throw new HubError('Write a commit message first');
    if (ask.what === 'draft' && !WRITERS.includes(ask.cli)) throw new HubError('Choose Claude or Codex to write it');
    const problem = checkManagerMessage({ type: 'repo', requestId: 'check', path, ask }, 'request');
    if (problem) throw new HubError(problem.replace(/^request\.ask\./, ''));
  }

  // ---- A session's Files panel ---------------------------------------------------------------

  /** The repositories a session works in: the one each of its folders is in (a folder is usually one). */
  private reposOf(session: SessionInfo, repos: RepoInfo[]): string[] {
    const within = (repo: string, folder: string) => normPath(folder) === normPath(repo) || normPath(folder).startsWith(`${normPath(repo)}/`);
    return [...new Set([session.cwd, ...(session.dirs ?? [])]
      .map(folder => repos.filter(r => within(r.path, folder)).sort((a, b) => b.path.length - a.path.length)[0]?.path)
      .filter((p): p is string => !!p))];
  }

  /** The sessions the overseer's session runs: given tasks, or started by it (and those only guessed to be). */
  private overseen(overseer: SessionInfo, withGuessed: boolean): { sessions: SessionInfo[]; guessed: string[] } {
    const ids = new Set<string>();
    const guessed = new Set<string>();
    for (const t of this.ctx.store.work.tasks()) if (t.overseer === overseer.id) for (const id of t.sessionIds) ids.add(id);
    for (const [id, origin] of this.ctx.store.sessions.origins()) {
      if (origin.from !== overseer.id) continue;
      if (origin.how === 'told') ids.add(id);
      else guessed.add(id);
    }
    for (const id of ids) guessed.delete(id);
    const listed = (list: Set<string>) => [...list].map(id => this.ctx.sessions.get(id)).filter((s): s is SessionInfo => !!s && s.id !== overseer.id);
    const maybe = listed(guessed);
    return {
      sessions: [...listed(ids), ...(withGuessed ? maybe : [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MAX_FILES_SESSIONS),
      guessed: maybe.map(s => s.id),
    };
  }

  /** A repository's uncommitted files, and the files of the commits made there from `since` until `until` (the newest ten). */
  private async changedFiles(deviceId: string, repo: string, since: number, until: number, named: (path: string) => boolean): Promise<TaskFile[]> {
    const mark = (path: string) => (named(path) ? { named: true } : {});
    const status = await this.ask(deviceId, repo, { what: 'status' });
    const files: TaskFile[] = (status.changes ?? []).slice(0, 100).map(c => ({ deviceId, repo, path: c.path, kind: c.kind, ...mark(c.path) }));
    const log = await this.ask(deviceId, repo, { what: 'log', limit: 20 });
    for (const commit of (log.commits ?? []).filter(c => Date.parse(c.at) >= since && Date.parse(c.at) <= until).slice(0, 10)) {
      const made = await this.ask(deviceId, repo, { what: 'commit', hash: commit.hash });
      files.push(...(made.changes ?? []).slice(0, 100).map(c => ({ deviceId, repo, path: c.path, kind: c.kind, commit: commit.hash, ...mark(c.path) })));
    }
    return files;
  }

  /**
   * The files with changes in the repositories a session works in, as they are now: uncommitted, and
   * in the commits made there while it ran. For the overseer's session, the same for each of the
   * sessions it runs; `guessed` takes in those only guessed to be its own too. A file named in a
   * session's conversation is marked so.
   */
  async sessionFiles(sessionId: string, options: { guessed?: boolean } = {}): Promise<SessionFiles> {
    const session = this.ctx.session(sessionId);
    const { sessions: run, guessed } = this.ctx.isOverseerSession(session) ? this.overseen(session, options.guessed === true) : { sessions: [session], guessed: [] };
    const places = new Map<string, { deviceId: string; repo: string; sessionIds: string[]; since: number; until: number }>();
    const unknown: string[] = [];
    const lists = new Map<string, Promise<RepoInfo[]>>();
    for (const s of run) {
      if (!this.ctx.device(s.deviceId)?.repos || !this.ctx.online(s.deviceId)) { unknown.push(s.id); continue; }
      if (!lists.has(s.deviceId)) lists.set(s.deviceId, this.devices.repos(s.deviceId));
      let repos: RepoInfo[];
      try { repos = await lists.get(s.deviceId)!; } catch { unknown.push(s.id); continue; }
      // A minute's room for the device's clock either side; one still running, up to now.
      const since = (Date.parse(s.createdAt) || 0) - 60_000;
      const until = s.status === 'running' ? Infinity : (Date.parse(s.lastActivityAt ?? '') || Infinity) + 60_000;
      for (const repo of this.reposOf(s, repos)) {
        const key = `${s.deviceId}\n${repo}`;
        const place = places.get(key) ?? { deviceId: s.deviceId, repo, sessionIds: [], since, until };
        place.sessionIds.push(s.id);
        place.since = Math.min(place.since, since);
        place.until = Math.max(place.until, until);
        places.set(key, place);
      }
    }
    const said = new Map(run.map(s => [s.id, this.ctx.store.chat.messagesAfter(s.id, 0, 400).map(m => m.text).join('\n')]));
    // Two repositories at a time: each is a few questions to its device, which queues heavy ones (requests.ts).
    const list = [...places.values()].slice(0, MAX_FILES_SESSIONS);
    const repos: SessionFiles['repos'] = new Array(list.length);
    let next = 0;
    await Promise.all([0, 1].map(async () => {
      while (next < list.length) {
        const index = next++;
        repos[index] = await this.placeFiles(list[index]!, said);
      }
    }));
    return {
      at: new Date().toISOString(), sessionIds: run.map(s => s.id), repos, unknown,
      ...(guessed.length ? { guessed, guessedShown: options.guessed === true } : {}),
    };
  }

  /** One repository's files for the Files panel, or why there are none. */
  private async placeFiles({ since, until, ...place }: { deviceId: string; repo: string; sessionIds: string[]; since: number; until: number },
    said: Map<string, string>): Promise<SessionFiles['repos'][number]> {
    const text = place.sessionIds.map(id => said.get(id) ?? '').join('\n');
    const named = (path: string) => text.includes(path) || text.includes(path.split('/').pop()!);
    try {
      return { ...place, files: await this.changedFiles(place.deviceId, place.repo, since, until, named) };
    } catch (e) {
      return { ...place, files: [], error: (e as Error).message };
    }
  }
}
