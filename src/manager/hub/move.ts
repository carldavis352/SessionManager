// Carrying work on elsewhere: a session moved to another device (or folder or CLI) continues from
// its conversation in a new session there; a session found running outside the app is taken over
// into a terminal the worker owns. Either way the new one takes the old one's place in the list.
import type { CarriedDoc, MovedTo, ProviderName, RepoInfo, SessionInfo } from '../../shared/protocol/index.ts';
import { MAX_CARRIED_BYTES, MAX_CARRIED_DOCS, isProviderName, isTerminal, skillText } from '../../shared/protocol/index.ts';
import { normPath } from '../../shared/transcripts/paths.ts';
import { handoffPrompt, matchingFolder, sameRepoOn } from '../text/handoff.ts';
import type { HubContext } from './context.ts';
import type { Devices } from './devices.ts';
import { HubError, fields, words } from './errors.ts';
import type { Groups } from './groups.ts';
import type { Sessions } from './sessions.ts';
import { MAX_DIRS } from './tasks.ts';
import type { Caller } from './types.ts';

export class Move {
  private ctx: HubContext;
  private sessions: Sessions;
  private groups: Groups;
  private devices: Devices;

  constructor(ctx: HubContext, sessions: Sessions, groups: Groups, devices: Devices) {
    this.ctx = ctx;
    this.sessions = sessions;
    this.groups = groups;
    this.devices = devices;
  }

  private setMoved(sessionId: string, moved: MovedTo): void {
    this.ctx.moved.set(sessionId, moved);
    this.ctx.refresh(sessionId);
  }

  /**
   * `{ deviceId, cwd?, provider?, note?, stopOriginal?, cols?, rows? }`: continues the work in a new
   * session there, from the conversation. Nothing is stopped until the new session has started.
   */
  async move(sessionId: string, body: unknown, caller: Caller): Promise<{ session: SessionInfo; originalStopped: boolean }> {
    const f = fields(body);
    const source = this.ctx.session(sessionId);
    const target = this.ctx.device(String(f.deviceId));
    if (!target) throw new HubError('Unknown device', 404);
    if (!this.ctx.online(target.id)) throw new HubError(`${target.name} is offline`, 409);
    const provider = (f.provider || source.provider) as ProviderName;
    if (!isProviderName(provider)) throw new HubError('Unknown CLI');
    if (isTerminal(source.provider) || isTerminal(provider)) throw new HubError('A terminal has no conversation to hand over.', 409);
    if (!target.clis.some(c => c.provider === provider)) throw new HubError(`${provider} is not installed on ${target.name}`, 409);
    const note = words(f.note, 'The note', 20_000, false);
    const stopOriginal = f.stopOriginal !== false;
    const from = this.ctx.device(source.deviceId);
    const there = target.repos ? await this.devices.repos(target.id).catch(() => [] as RepoInfo[]) : [];
    const here = from?.repos && this.ctx.online(source.deviceId)
      ? await this.devices.repos(source.deviceId).catch(() => [] as RepoInfo[]) : await this.devices.lastRepos(source.deviceId);
    const counterpart = (path: string) => sameRepoOn(path, { deviceId: source.deviceId, roots: from?.roots ?? [], repos: here }, { deviceId: target.id, roots: target.roots, repos: there });
    const asked = typeof f.cwd === 'string' && f.cwd.trim() ? f.cwd.trim() : undefined;
    const cwd = asked || counterpart(source.cwd) || matchingFolder(source.cwd, from?.roots ?? [], target.roots);
    if (!cwd) throw new HubError(`Choose a folder on ${target.name}: there is no obvious match for ${source.cwd}.`);
    const also: string[] = [];
    const missing: string[] = [];
    for (const dir of source.dirs ?? []) {
      const found = counterpart(dir);
      if (!found) missing.push(here.find(r => normPath(r.path) === normPath(dir))?.name ?? dir.split(/[\\/]/).filter(Boolean).pop() ?? dir);
      else if (normPath(found) !== normPath(cwd) && !also.some(d => normPath(d) === normPath(found))) also.push(found);
    }
    const dirs = target.addDirs ? also.slice(0, MAX_DIRS) : [];
    const messages = this.ctx.store.chat.messages(sessionId);
    if (!messages.length && !note) throw new HubError('This session has no conversation to hand over yet.', 409);
    const docs = await this.carried(source, !!target.carryDocs);
    const prompt = handoffPrompt({ session: source, from: from?.name ?? 'another device', sameDevice: target.id === source.deviceId, messages, note, also, missing,
      docs: { carried: docs.carried.map(d => d.path), left: docs.left } });
    const tasks = this.ctx.store.work.taskIdsOf(sessionId);
    const skills = (this.ctx.given.get(sessionId) ?? []).filter(id => { const s = this.ctx.store.skills.get(id); return !!s && !!skillText(s, provider); });
    const cli = target.chooseModel && provider === source.provider ? target.clis.find(c => c.provider === provider) : undefined;
    const sameModel = !!source.model && !!cli?.models?.some(m => m.id === source.model);
    const place = this.groups.of(sessionId);
    // Its role goes with it (its instructions first in the hand-over); tools are not carried, as before.
    const roleId = this.ctx.roles.get(sessionId);
    const role = roleId ? this.ctx.store.roles.get(roleId) : undefined;
    // Remote Control goes with it where the new one can have it; else as that device starts its sessions.
    const remote = !!source.remoteControl && !this.ctx.remote.whyNot(target.id, provider);
    const session = await this.sessions.start(target.id, {
      provider, cwd, ...(dirs.length ? { dirs } : {}), prompt, startedBy: caller.by,
      ...(Number(f.cols) > 1 && Number(f.rows) > 1 ? { cols: Math.min(Number(f.cols), 500), rows: Math.min(Number(f.rows), 200) } : {}),
      ...(sameModel ? { model: source.model, ...(source.effort ? { effort: source.effort } : {}) } : {}),
      ...(docs.carried.length ? { docs: docs.carried } : {}),
    }, { taskIds: tasks, ...(skills.length ? { skills, had: skills } : {}), name: this.ctx.names.get(sessionId), ...(role ? { role } : {}), ...(remote ? { remoteControl: true } : {}) }, caller);

    this.groups.takePlace(place, sessionId, session.id);
    // A found session belongs to its own window: only sessions the app runs are stopped.
    if (stopOriginal && !source.external) {
      if (this.ctx.online(source.deviceId) && this.ctx.sessions.get(sessionId)?.status === 'running') {
        this.ctx.stoppedOnPurpose.add(sessionId);
        await this.ctx.ask(source.deviceId, { type: 'stop', sessionId }).catch(() => { this.ctx.stoppedOnPurpose.delete(sessionId); });
      }
      const moved: MovedTo = { deviceId: target.id, sessionId: session.id, at: new Date().toISOString() };
      if (this.ctx.sessions.get(sessionId)?.status === 'running') moved.stopPending = true;
      this.setMoved(sessionId, moved);
    }
    const now = this.ctx.sessions.get(sessionId);
    return { session, originalStopped: !!now && now.status !== 'running' };
  }

  /**
   * The documents the session wrote, read from its computer for the new session's Docs folder
   * (newest first, as many as fit), and the ones left with it: all of them when its computer is
   * away or the new one's app cannot take them.
   */
  private async carried(source: SessionInfo, canTake: boolean): Promise<{ carried: CarriedDoc[]; left: string[] }> {
    const all = source.docs ?? [];
    if (!all.length) return { carried: [], left: [] };
    if (!canTake || !this.ctx.online(source.deviceId) || !this.ctx.device(source.deviceId)?.docs) return { carried: [], left: all.map(d => d.path) };
    const carried: CarriedDoc[] = [];
    const left: string[] = [];
    let bytes = 0;
    for (const info of all) {
      if (carried.length >= MAX_CARRIED_DOCS || bytes + info.size > MAX_CARRIED_BYTES) { left.push(info.path); continue; }
      const doc = await this.ctx.ask(source.deviceId, { type: 'doc', sessionId: source.id, path: info.path }, 60_000).then(r => r.doc, () => undefined);
      if (!doc || doc.missing || doc.tooBig || (doc.text === undefined && doc.data === undefined)) { left.push(info.path); continue; }
      bytes += doc.size;
      carried.push({ path: doc.path, ...(doc.text !== undefined ? { text: doc.text } : { data: doc.data }) });
    }
    return { carried, left };
  }

  /** Reopens a found session in a terminal the worker owns; `endOriginal` closes it in its own window first. */
  async takeOver(sessionId: string, endOriginal: boolean, caller: Caller): Promise<SessionInfo> {
    const session = this.ctx.session(sessionId);
    if (!session.external) throw new HubError('This session is already controlled by the app.', 409);
    if (session.external.background) throw new HubError('This is a background run another program started. It can be watched, but not taken over.', 409);
    if (!this.ctx.online(session.deviceId)) throw new HubError('Device is offline', 409);
    if (session.status === 'running' && !endOriginal) throw new HubError('This session is still open in its own window. Taking it over closes it there first.', 409);
    const place = this.groups.of(sessionId);
    const taken = await this.ctx.request(session.deviceId, { type: 'takeover', sessionId, endOriginal, startedBy: caller.by });
    if (!taken) throw new HubError('Worker did not return a session', 502);
    this.groups.takePlace(place, sessionId, taken.id);
    if (this.ctx.sessions.has(sessionId)) this.ctx.dropSession(sessionId);
    return this.ctx.sessions.get(taken.id) ?? taken;
  }
}
