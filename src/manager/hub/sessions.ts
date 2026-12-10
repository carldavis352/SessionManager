// Starting, stopping, resuming, restarting, forking and removing sessions.
import { randomUUID } from 'node:crypto';
import type { ModelChoice, Role, SessionInfo, StartRequest } from '../../shared/protocol/index.ts';
import { effortPattern, isProviderName, isTerminal, modelPattern, skillText } from '../../shared/protocol/index.ts';
import { normPath } from '../../shared/transcripts/paths.ts';
import { forkPrompt } from '../text/handoff.ts';
import { promptText, toolPromptText } from '../text/prompttext.ts';
import { roleText } from '../text/roletext.ts';
import { skillsWithout, withSkills } from '../text/skilltext.ts';
import type { FolderEmail } from '../text/commitemails.ts';
import { withCommitEmail } from '../text/commitemails.ts';
import { KEEP_GOING_INSTRUCTION, taskBrief, withContext } from '../text/taskreports.ts';
import type { ContextNote } from '../text/taskreports.ts';
import type { HubContext } from './context.ts';
import { HubError, fields, flag, words } from './errors.ts';
import type { Models } from './models.ts';
import type { Prompts } from './prompts.ts';
import { MAX_PROMPT } from './prompts.ts';
import type { Skills } from './skills.ts';
import { MAX_DIRS } from './tasks.ts';
import type { Tasks } from './tasks.ts';
import { remoteAsked } from './remote.ts';
import { DEFAULT_SIZE } from './terminal.ts';
import type { Caller } from './types.ts';

/** A project is run as one session for its tasks; more than this is not one session's work. */
const MAX_TASKS_PER_SESSION = 50;
const MAX_SESSION_NAME = 100;
const MAX_REMOVE_AT_ONCE = 500;
/** A first prompt longer than this is typed into a Windows session once it is up (a command line has a limit). */
const WINDOWS_PROMPT_ARG = 24_000;
/** What the overseer's tools call themselves when they start something ("Claude overseer"). */
const OVERSEER_CLIENT = /\boverseer$/i;
/** An overseer's session that did something this recently is the one busy starting a session. */
const BUSY_MS = 120_000;
/** agy is a session like any other, on any device, but never the overseer itself. */
const AGY_NOT_OVERSEER = 'agy is not the overseer: choose Claude, Codex or Grok for that. It can be a session on any device.';

export interface StartOptions {
  taskIds?: number[];
  review?: boolean;
  skills?: unknown;
  keepGoing?: unknown;
  name?: unknown;
  /** Claude's Remote Control: true or false, else as its device's default. */
  remoteControl?: unknown;
  /** Skills the session this carries on from had (moved work): given again, whoever asks. Never from a request. */
  had?: string[];
  /** The role it starts in: its instructions go first in the first prompt, its skills are given, and it is noted. Never from a request. */
  role?: Role;
  /** The id the worker is to give it, with its session tools' token, so its CLI has them from its first run (tools.ts plan). */
  planned?: { id: string; token: string };
}


/** A name the owner gives a session: one line, or undefined for none. */
export function sessionName(name: unknown): string | undefined {
  if (name === null || name === undefined) return undefined;
  if (typeof name !== 'string') throw new HubError('A name is text');
  const clean = name.replace(/\s+/g, ' ').trim();
  if (clean.length > MAX_SESSION_NAME) throw new HubError(`The name is longer than ${MAX_SESSION_NAME} characters`);
  return clean || undefined;
}

export class Sessions {
  private ctx: HubContext;
  private prompts: Prompts;
  /** The commit emails for folders on a device (set by the hub, which knows the devices' repositories). */
  emailsAt: (deviceId: string, folders: string[]) => Promise<FolderEmail[]> = async () => [];
  private models: Models;
  private skills: Skills;
  private tasks: Tasks;

  constructor(ctx: HubContext, prompts: Prompts, models: Models, skills: Skills, tasks: Tasks) {
    this.ctx = ctx;
    this.prompts = prompts;
    this.models = models;
    this.skills = skills;
    this.tasks = tasks;
  }

  nameSession(sessionId: string, name: string | undefined): void {
    if (name) this.ctx.names.set(sessionId, name);
    else this.ctx.names.delete(sessionId);
    this.ctx.store.sessions.setName(sessionId, name);
  }

  /** The notes the owner gives the sessions for these tasks in their prompts, with who wrote (or last changed) each. */
  contextFor(taskIds: number[]): ContextNote[] {
    return taskIds.flatMap(id => this.ctx.store.work.task(id)?.notes.filter(n => n.context).map(n => ({
      taskId: id, ...(n.title ? { title: n.title } : {}), text: n.text, by: n.by, ...(n.editedBy ? { editedBy: n.editedBy } : {}),
    })) ?? []);
  }

  /**
   * Starts a session. taskIds: the tasks it is for (it is noted on each, and the task instructions
   * and report form go in its prompt); skills: exactly these, else its tasks' (and the overseer's
   * own in its folder); model and effort as asked, else the owner's choice for its CLI.
   */
  async start(deviceId: string, request: StartRequest, options: StartOptions = {}, caller: Caller = { by: 'dashboard', ownerScope: true }): Promise<SessionInfo> {
    if (!isProviderName(request.provider)) throw new HubError('Unknown CLI');
    const name = sessionName(options.name);
    const remoteWanted = remoteAsked(options.remoteControl);
    const ids = [...new Set(options.taskIds ?? [])];
    if (ids.length > MAX_TASKS_PER_SESSION) throw new HubError(`A session can be for ${MAX_TASKS_PER_SESSION} tasks at most`);
    const tasks = ids.map(id => this.tasks.task(id));
    if (tasks.length && isTerminal(request.provider)) throw new HubError('A task is worked on by an AI session, not a terminal.');
    if (options.review && !tasks.length) throw new HubError('A review is of a task: say which.');
    const keepGoingAsked = flag(options.keepGoing, 'keepGoing');
    if (request.prompt !== undefined && typeof request.prompt !== 'string') throw new HubError('Prompt must be text');

    const keepGoing = !options.review && (keepGoingAsked ?? tasks.some(t => t.keepGoing));
    const overseer = !!this.ctx.overseer && deviceId === this.ctx.overseer.deviceId && !isTerminal(request.provider)
      && typeof request.cwd === 'string' && normPath(request.cwd) === normPath(this.ctx.overseer.folder);
    if (overseer && request.provider === 'agy') throw new HubError(AGY_NOT_OVERSEER, 403);
    // The overseer runs with the owner's own token: tools given less than everything do not start it.
    if (overseer && caller.limited) throw new HubError('The overseer\'s folder is the owner\'s: these session tools cannot start a session there.', 403);
    const chosen = options.skills !== undefined && options.skills !== null;
    // A skill an AI app wrote goes to a session the owner starts, or one for a task that has it.
    let skills = chosen ? this.skills.attachable(this.skills.listOf(options.skills), caller, [...tasks.flatMap(t => t.skills), ...(options.had ?? [])])
      : this.skills.named([...new Set([...tasks.flatMap(t => t.skills), ...(overseer ? this.skills.overseerSkills() : [])])]);
    if (options.role && isTerminal(request.provider)) throw new HubError('A role is for an AI session, not a terminal.');
    if (skills.length && isTerminal(request.provider)) throw new HubError('Skills are for an AI session, not a terminal.');
    const without = skillsWithout(skills, request.provider);
    if (without.length && chosen) throw new HubError(this.skills.noVersion(without, request.provider));
    skills = skills.filter(s => !without.includes(s));
    // A role's skills too, those written for this CLI (the owner chose them for the role, not for it).
    if (options.role) skills = [...skills, ...this.skills.named(options.role.skills).filter(s => !skills.some(x => x.id === s.id) && skillText(s, request.provider))];
    if (tasks.length) request = { ...request, prompt: withContext(request.prompt, this.contextFor(ids)) };
    // What can be checked before anything is put on the device (a skill's files).
    if (isTerminal(request.provider)) request = { ...request, cwd: '' };
    else if (typeof request.cwd !== 'string' || !request.cwd.trim() || request.cwd.length > 4096) throw new HubError('Folder is required');
    const dirs = request.dirs ?? [];
    if (!Array.isArray(dirs) || dirs.some(d => typeof d !== 'string' || !d.trim() || d.length > 4096)) throw new HubError('The other folders are given as a list of paths');
    if (dirs.length > MAX_DIRS) throw new HubError(`A session can be given ${MAX_DIRS} other folders at most`);
    if (dirs.length && isTerminal(request.provider)) throw new HubError('A terminal is not started in folders.');
    if (!this.ctx.online(deviceId)) throw new HubError('Device is offline', 409);
    const device = this.ctx.device(deviceId);
    if (dirs.length && !device?.addDirs) throw new HubError(`The app on ${device?.name ?? 'that device'} is too old to open several repositories in one session.`, 409);
    // A skill's files go in the new session's folder before it starts (so it has an id already),
    // once nothing else here can refuse it; taken away again if it does not start after all.
    const newId = skills.some(s => s.files) ? options.planned?.id ?? randomUUID() : options.planned?.id;
    const placed = newId && skills.some(s => s.files) ? await this.skills.files.place(deviceId, newId, skills) : undefined;
    let typed: string | undefined;
    let started: SessionInfo | undefined;
    try {
      if (skills.length) request = { ...request, prompt: withSkills(request.prompt, skills, request.provider, placed) };
      const role = options.role ? roleText(options.role) : '';
      if (role) request = { ...request, prompt: request.prompt?.trim() ? `${role}

  ${request.prompt.trimEnd()}` : role };
      // The email to commit with where it works, when the company of a repository there has one.
      if (!isTerminal(request.provider) && request.prompt?.trim() && typeof request.cwd === 'string' && request.cwd.trim()) {
        const others = Array.isArray(request.dirs) ? request.dirs.filter((d): d is string => typeof d === 'string') : [];
        request = { ...request, prompt: withCommitEmail(request.prompt, await this.emailsAt(deviceId, [request.cwd, ...others])) };
      }
      if (tasks.length) {
        const instructions = this.tasks.instructions().text + (keepGoing ? `\n${KEEP_GOING_INSTRUCTION}` : '');
        request = { ...request, prompt: taskBrief(request.prompt, instructions, ids, !!options.review) };
      }
      // The whole first prompt as composed (the caller's words, notes, skills, the task's brief) is
      // text only. A tool's cannot start as a command, and nor can one the manager put together: a
      // task's title or a skill an AI wrote is not the owner typing.
      const composed = tasks.length > 0 || skills.length > 0 || !!role;
      if (request.prompt !== undefined) {
        const clean = promptText(request.prompt);
        request = { ...request, prompt: !clean.trim() ? undefined : caller.owner && !composed ? clean : toolPromptText(clean) };
      }
      if ((request.prompt?.length ?? 0) > MAX_PROMPT) {
        throw new HubError(`The prompt is too long with what the manager adds (${request.prompt!.length.toLocaleString('en')} characters; at most ${MAX_PROMPT.toLocaleString('en')}).`);
      }
      const choice = this.models.for(request, device);
      const remoteControl = isTerminal(request.provider) ? undefined : this.ctx.remote.forStart(deviceId, request.provider, remoteWanted, name);
      const { dirs: _d, model: _m, effort: _e, remoteControl: _r, ...rest } = request;
      request = { ...rest, ...(dirs.length ? { dirs } : {}), ...choice, ...(remoteControl ? { remoteControl } : {}), startedBy: caller.by, ...(request.prompt ? { source: caller.owner && !composed ? 'owner' as const : 'tool' as const } : {}) };
      typed = device?.platform === 'win32' && !isTerminal(request.provider) && (request.prompt?.length ?? 0) > WINDOWS_PROMPT_ARG ? request.prompt : undefined;
      if (typed) request = { ...request, prompt: undefined };
      const planned = options.planned && !isTerminal(request.provider) ? { id: options.planned.id, tools: options.planned.token } : newId ? { id: newId } : {};
      started = await this.ctx.request(deviceId, { type: 'start', ...request, ...planned });
    } catch (e) {
      if (placed && newId) this.skills.files.drop(deviceId, newId);
      throw e;
    }
    if (!started) throw new HubError('Worker did not return a session', 502);
    const asked = (request.cols ?? 0) > 1 && (request.rows ?? 0) > 1;
    this.ctx.terminal(started.id).size = asked ? { cols: request.cols!, rows: request.rows! } : DEFAULT_SIZE;
    // Typed once its screen is known and asks nothing (a trust question would take its Enter).
    if (typed) this.prompts.sendWhenFree(started.id, typed);
    if (skills.length) this.skills.setGiven(started.id, skills.map(s => s.id));
    if (name) this.nameSession(started.id, name);
    if (options.role) this.ctx.setRole(started.id, options.role.id);
    this.noteOrigin(started, caller);
    if (skills.length || name) this.ctx.refresh(started.id);
    const runner = caller.from && caller.from !== started.id ? this.ctx.sessions.get(caller.from) : undefined;
    if (tasks.length) {
      this.ctx.store.db.tx(() => {
        for (const task of tasks) {
          this.ctx.store.work.linkSession(task.id, started.id, !!options.review);
          if (runner && !isTerminal(runner.provider) && !task.overseer) this.ctx.store.work.setOverseer(task.id, runner.id);
          if (task.status === 'todo' && !options.review) this.ctx.store.work.updateTask(task.id, { status: 'doing' });
          if (keepGoingAsked !== undefined && !options.review) this.ctx.store.work.setKeepGoing(task.id, keepGoing);
        }
      });
      this.ctx.changes.workChanged();
    }
    return this.ctx.sessions.get(started.id) ?? started;
  }

  /** Which session asked for this one: as its tools said, or the one overseer session busy then. */
  private noteOrigin(session: SessionInfo, caller: Caller): void {
    if (caller.from && caller.from !== session.id && this.ctx.sessions.has(caller.from)) {
      this.ctx.store.sessions.setOrigin(session.id, caller.from, 'told');
    } else if (OVERSEER_CLIENT.test(caller.by)) {
      const busy = [...this.ctx.sessions.values()].filter(o => this.ctx.isOverseerSession(o) && o.status === 'running' && o.id !== session.id
        && Date.now() - Date.parse(o.lastActivityAt ?? '') < BUSY_MS);
      if (busy.length === 1) this.ctx.store.sessions.setOrigin(session.id, busy[0]!.id, 'guessed');
      else return;
    } else return;
    this.ctx.changes.part('origins');
  }

  async stop(sessionId: string): Promise<SessionInfo | undefined> {
    const session = this.ctx.controllable(sessionId);
    if (!this.ctx.online(session.deviceId)) throw new HubError('Device is offline', 409);
    this.ctx.stoppedOnPurpose.add(sessionId);
    return this.ctx.request(session.deviceId, { type: 'stop', sessionId }).catch(e => { this.ctx.stoppedOnPurpose.delete(sessionId); throw e; });
  }

  /**
   * choice: another model and effort from now on, as the owner chose (body of the route, checked here).
   * remote: Remote Control on or off from now on (absent: as it was).
   */
  async resume(sessionId: string, choice?: unknown, remote?: unknown): Promise<SessionInfo | undefined> {
    const session = this.ctx.controllable(sessionId);
    const chosen = choice === undefined ? undefined : this.chosenModel(session, choice);
    const remoteWanted = remoteAsked(remote);
    if (remoteWanted !== undefined) this.ctx.remote.forResume(session, remoteWanted);
    if (!this.ctx.online(session.deviceId)) throw new HubError('Device is offline; it will resume when the device reconnects', 409);
    if (this.ctx.moved.delete(sessionId)) this.ctx.refresh(sessionId);
    await this.prompts.resume(sessionId, chosen, remoteWanted);
    return this.ctx.sessions.get(sessionId);
  }

  /** Stops an AI session and starts it again on its own conversation, so its CLI starts afresh. */
  async restart(sessionId: string, choice?: unknown, remote?: unknown): Promise<SessionInfo | undefined> {
    const session = this.ctx.controllable(sessionId);
    if (isTerminal(session.provider)) throw new HubError('A terminal has no conversation to start again: end it and open a new one.', 409);
    if (choice !== undefined) this.chosenModel(session, choice);
    const remoteWanted = remoteAsked(remote);
    if (remoteWanted !== undefined) this.ctx.remote.forResume(session, remoteWanted);
    if (!this.ctx.online(session.deviceId)) throw new HubError('Device is offline', 409);
    if (session.status === 'running') {
      await this.stop(sessionId);
      await new Promise(resolve => setTimeout(resolve, this.ctx.options.restartPauseMs ?? 1500));
    }
    return this.resume(sessionId, choice, remoteWanted);
  }

  /** A model and effort for a session to go on with: single words its CLI takes, on a computer whose app can. */
  chosenModel(session: SessionInfo, choice: unknown): ModelChoice {
    if (isTerminal(session.provider)) throw new HubError('A terminal has no model.', 409);
    if (!this.ctx.device(session.deviceId)?.switchModel) throw new HubError(`The app on ${this.ctx.deviceName(session.deviceId)} cannot change a session's model: it needs an update.`, 409);
    const f = fields(choice);
    const word = (v: unknown, pattern: RegExp, what: string) => {
      if (v === undefined || v === null || v === '') return undefined;
      if (typeof v !== 'string' || !pattern.test(v) || v.startsWith('-')) throw new HubError(`That is not ${what}.`);
      return v;
    };
    const model = word(f.model, modelPattern, 'a model name');
    const effort = word(f.effort, effortPattern, 'an effort level');
    return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  }

  async forget(sessionId: string): Promise<void> {
    const session = this.ctx.controllable(sessionId);
    if (session.status === 'running') throw new HubError('Stop the session before removing it', 409);
    if (this.ctx.online(session.deviceId)) {
      await this.ctx.ask(session.deviceId, { type: 'forget', sessionId }).catch(e => { if (!/Unknown session/.test((e as Error).message)) throw e; });
    } else {
      this.ctx.store.sessions.addForgotten(sessionId, session.deviceId);
    }
    this.ctx.dropSession(sessionId);
  }

  /** `{ ids, stopRunning? }`: each as Remove does; those that cannot go are left, with why. */
  async remove(body: unknown): Promise<{ removed: string[]; left: { id: string; why: string }[] }> {
    const { ids, stopRunning } = (body ?? {}) as { ids?: unknown; stopRunning?: unknown };
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) throw new HubError('ids must be a list of session ids');
    if (ids.length > MAX_REMOVE_AT_ONCE) throw new HubError(`At most ${MAX_REMOVE_AT_ONCE} sessions at once`);
    const stop = flag(stopRunning, 'stopRunning') ?? false;
    const removed: string[] = [];
    const left: { id: string; why: string }[] = [];
    for (const id of new Set(ids as string[])) {
      try {
        const session = this.ctx.session(id);
        if (session.external) throw new HubError('It was started outside the app, and is shown while it is there');
        if (session.status === 'running') {
          if (!stop) throw new HubError('It is running');
          await this.stop(id);
        }
        await this.forget(id);
        removed.push(id);
      } catch (e) {
        left.push({ id, why: (e as Error).message });
      }
    }
    return { removed, left };
  }

  /**
   * A new session carrying on a session's conversation from one of its messages: cut there by Claude
   * itself where the device can (`forks`), else started with the conversation so far in its prompt.
   */
  async fork(sessionId: string, body: { at?: unknown; prompt?: unknown }, caller: Caller): Promise<{ session: SessionInfo; exact: boolean }> {
    const source = this.ctx.session(sessionId);
    if (isTerminal(source.provider)) throw new HubError('A terminal has no conversation to fork.', 409);
    const at = Number(body.at);
    const point = Number.isSafeInteger(at) && at > 0 ? this.ctx.store.chat.message(sessionId, at) : undefined;
    if (!point) throw new HubError('That message is no longer kept: fork from a later one.', 404);
    const prompt = words(body.prompt, 'The prompt', 20_000, false) || undefined;
    const device = this.ctx.device(source.deviceId);
    if (!this.ctx.online(source.deviceId)) throw new HubError(`${device?.name ?? 'Its device'} is offline`, 409);
    const label = this.ctx.names.get(sessionId) ?? source.title ?? source.cwd.split(/[\\/]/).filter(Boolean).pop() ?? 'session';
    const name = `${label.slice(0, 80)} (fork)`;
    const choice = device?.chooseModel ? { ...(source.model ? { model: source.model } : {}), ...(source.effort ? { effort: source.effort } : {}) } : {};
    // A fork keeps Remote Control where it still can have it.
    const remote = !!source.remoteControl && !this.ctx.remote.whyNot(source.deviceId, source.provider) ? { remoteControl: true } : {};
    const base = { provider: source.provider, cwd: source.cwd, ...(source.dirs?.length ? { dirs: source.dirs } : {}), startedBy: caller.by, ...choice };
    if (source.provider === 'claude' && device?.forks && point.id && source.providerSessionId) {
      const reply = await this.ctx.ask(source.deviceId, { type: 'fork', provider: 'claude', cwd: source.cwd, from: source.providerSessionId, at: point.id, ...(source.model ? { model: source.model } : {}) }, 6 * 60_000);
      if (!reply.forked) throw new HubError('The worker did not make the fork', 502);
      return { session: await this.start(source.deviceId, { ...base, resume: reply.forked, ...(prompt ? { prompt } : {}) }, { name, ...remote }, caller), exact: true };
    }
    const messages = this.ctx.store.chat.messagesAfter(sessionId, 0).filter(m => m.seq <= at).map(({ seq: _seq, ...m }) => m);
    return { session: await this.start(source.deviceId, { ...base, prompt: forkPrompt({ session: source, messages, prompt }) }, { name, ...remote }, caller), exact: false };
  }

  /** Ends a terminal the app has open: the tmux session it shows, or the PowerShell itself. */
  async end(sessionId: string, endTerminal: (deviceId: string, name: string) => Promise<void>): Promise<void> {
    const session = this.ctx.controllable(sessionId);
    if (!isTerminal(session.provider)) throw new HubError('Only terminals are ended this way; stop and remove an AI session instead.', 409);
    if (!this.ctx.online(session.deviceId)) throw new HubError('Device is offline', 409);
    if (session.provider === 'tmux' && session.providerSessionId) return endTerminal(session.deviceId, session.providerSessionId);
    if (session.status === 'running') await this.ctx.request(session.deviceId, { type: 'stop', sessionId });
    await this.forget(sessionId);
  }
}
