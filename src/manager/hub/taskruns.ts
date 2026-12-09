// More on a task from sessions that work on it, and tasks given to the overseer to run: asking a
// session for its report now, more work or a review in the session that did the work, and handing
// tasks to the overseer, which starts their sessions and sees them through (the manager keeps it
// told: taskwatch.ts). What the manager composes is said as the manager, not typed as the owner: a
// session waiting for a key is never answered by it.
import type { ProviderName, SessionInfo, Task } from '../../shared/protocol/index.ts';
import { isTerminal, providerNames } from '../../shared/protocol/index.ts';
import { followUp, reportRequest } from '../text/taskreports.ts';
import type { Asking } from './asking.ts';
import type { HubContext } from './context.ts';
import { HubError, fields, flag, oneLine, words } from './errors.ts';

import { modelWords } from './models.ts';
import type { PromptResult, Prompts } from './prompts.ts';
import type { Sessions } from './sessions.ts';
import type { Skills } from './skills.ts';
import type { Tasks } from './tasks.ts';
import type { Caller } from './types.ts';
import { BY_DASHBOARD } from './types.ts';


/** Tasks given to the overseer at once (as many as one session is for). */
const MAX_TASKS = 50;

/** How a review given to the overseer is to be done, and how a task's session is chosen and followed. */
const FOLLOW_UP = 'Then see it through: the manager tells you here when its session reports, stops without a report, or loses its computer. ' +
  'Answer what you can, move the work to another computer if its computer goes away, and tell the owner when it is finished or needs them.';
const REVIEW_DONE = 'It changes nothing, and its findings go on the task; the manager tells you here when they are in. Then tell the owner what it found.';

/** Who asks, as the overseer or a session is told: the owner on the page, else the AI app or session tools by name (on one line). */
const asker = (caller: Caller): string => (caller.owner || caller.by === BY_DASHBOARD ? 'the owner' : oneLine(caller.by).slice(0, 80) || 'an AI app');

/** A repository key's last part, as a name. */
const repoName = (key: string) => key.split(/[/:\\]/).filter(Boolean).pop() ?? key;

export class TaskRuns {
  private ctx: HubContext;
  private tasks: Tasks;
  private prompts: Prompts;
  private sessions: Sessions;
  private skills: Skills;
  private asking: Asking;

  constructor(ctx: HubContext, deps: { tasks: Tasks; prompts: Prompts; sessions: Sessions; skills: Skills; asking: Asking }) {
    this.ctx = ctx;
    this.tasks = deps.tasks;
    this.prompts = deps.prompts;
    this.sessions = deps.sessions;
    this.skills = deps.skills;
    this.asking = deps.asking;
  }

  /** What the manager composes, sent for whoever asked: held while the session waits for a key. */
  private say(sessionId: string, text: string, caller: Caller): Promise<PromptResult> {
    return this.prompts.send(sessionId, text, { by: caller.by, ...(caller.from ? { from: caller.from } : {}) });
  }

  /** One of the task's sessions, as asked for. */
  private taskSession(task: Task, sessionId: unknown): SessionInfo {
    if (typeof sessionId !== 'string' || !task.sessionIds.includes(sessionId)) throw new HubError('That session is not working on this task', 404);
    return this.ctx.controllable(sessionId);
  }

  /**
   * Asks a session working on a task for its report now: one started before it was told to report,
   * or that stopped without writing it. Its answer is read like any report, for every task it is on.
   */
  async askReport(taskId: unknown, body: unknown, caller: Caller): Promise<PromptResult> {
    const task = this.tasks.task(taskId);
    const session = this.taskSession(task, fields(body).sessionId);
    if (isTerminal(session.provider)) throw new HubError('A terminal does not work on tasks.', 409);
    return this.say(session.id, reportRequest(this.ctx.store.work.taskIdsOf(session.id)), caller);
  }

  /**
   * More on a task in a session that worked on it, rather than a new one: more work (it reports
   * again, which moves the task as any report does; one in review or done is in progress again
   * meanwhile), or a review of the work done (it changes nothing; its findings go on the task). The
   * owner's notes for the task's sessions come along, as they may have changed.
   */
  async continueTask(taskId: unknown, body: unknown, caller: Caller): Promise<{ delivered: boolean; session: SessionInfo }> {
    const task = this.tasks.task(taskId);
    const f = fields(body);
    const session = this.taskSession(task, f.sessionId);
    if (isTerminal(session.provider)) throw new HubError('A terminal does not work on tasks.', 409);
    if (session.movedTo) throw new HubError('Its work was moved on to another session: continue there.', 409);
    const review = flag(f.review, 'review') ?? false;
    const text = words(f.prompt, 'The prompt', 20_000, false);
    if (!review && !text) throw new HubError('Say what it should do next.');
    // Typed now, it would answer the question its terminal asks.
    const waiting = this.asking.waitsForKey(session.id);
    if (waiting) throw new HubError(`It is waiting in its terminal for ${waiting}. Answer that first (in its Terminal tab), then continue.`, 409);
    const others = this.ctx.store.work.taskIdsOf(session.id).some(id => id !== task.id);
    const sent = await this.say(session.id, followUp(task, text, review, this.sessions.contextFor([task.id]), others, asker(caller)), caller);
    const where = `its ${session.provider} session on ${this.ctx.deviceName(session.deviceId)}`;
    this.ctx.store.db.tx(() => {
      if (!review && (task.status === 'review' || task.status === 'done')) this.ctx.store.work.updateTask(task.id, { status: 'doing' });
      this.ctx.store.work.addNote(task.id, {
        at: new Date().toISOString(), by: caller.by, title: review ? 'Review asked' : 'Follow-up',
        text: review ? `Asked ${where} to review the work${text ? `:\n${text}` : '.'}` : `Asked ${where}:\n${text}`,
      });
    });
    this.ctx.changes.workChanged();
    return { delivered: sent.delivered, session: this.ctx.sessions.get(session.id) ?? session };
  }

  /**
   * Gives tasks to the overseer to run: told in its running session, or in a new one when none runs.
   * `deviceId`, `provider`, `model` and `effort` are where and with what the owner would like it done;
   * without them the overseer chooses the computer and CLI, and `pickModel` / `pickEffort` leave the
   * model and effort to it too. `prompt` is the task as the owner's dialog showed it (made from the
   * tasks when not given); `note` is anything else it should know.
   */
  async giveToOverseer(body: unknown, caller: Caller): Promise<{ session: SessionInfo; started: boolean }> {
    const overseer = this.ctx.overseer;
    if (!overseer) throw new HubError('No overseer is set up on this manager.', 409);
    const f = fields(body);
    if (!Array.isArray(f.taskIds) || !f.taskIds.length) throw new HubError('Which tasks?');
    if (f.taskIds.length > MAX_TASKS) throw new HubError(`${MAX_TASKS} tasks at most at once`);
    const tasks = [...new Set(f.taskIds.map(Number))].map(id => this.tasks.task(id));
    const review = flag(f.review, 'review') ?? false;
    if (review && tasks.length > 1) throw new HubError('A review is of one task.');
    const keepGoing = flag(f.keepGoing, 'keepGoing');
    // Claude's Remote Control for the session it starts: true or false as the owner would like; absent, as the device starts them.
    const remoteControl = flag(f.remoteControl, 'remoteControl');
    // Skills for the session it starts besides the tasks' own (which the manager gives it anyway).
    const own = new Set(tasks.flatMap(t => t.skills));
    const extra = f.skills === undefined || f.skills === null ? [] : this.skills.attachable(this.skills.listOf(f.skills).filter(s => !own.has(s.id)), caller, []);
    const device = f.deviceId ? this.ctx.device(String(f.deviceId)) : undefined;
    if (f.deviceId && !device) throw new HubError('Unknown device', 404);
    const provider = f.provider ? String(f.provider) as ProviderName : undefined;
    if (provider && (!providerNames.includes(provider) || isTerminal(provider))) throw new HubError('Unknown CLI');
    const choice = modelWords({ model: f.model, effort: f.effort });
    if ((choice.model || choice.effort) && !provider) throw new HubError('A model and effort go with a CLI: say which.');
    const pickModel = flag(f.pickModel, 'pickModel') ?? false;
    const pickEffort = flag(f.pickEffort, 'pickEffort') ?? false;
    if ((pickModel && choice.model) || (pickEffort && choice.effort)) throw new HubError('Give a model or effort, or leave it to the overseer, not both.');
    const note = words(f.note, 'The note', 10_000, false);
    const asked = words(f.prompt, 'The prompt', 100_000, false);

    const chosen = [choice.model ? `model ${choice.model}` : '', choice.effort ? `effort ${choice.effort}` : ''].filter(Boolean).join(', ');
    const picks = [pickModel ? 'model' : '', pickEffort ? 'effort' : ''].filter(Boolean).join(' and ');
    const prompt = this.overseerPrompt({ who: asker(caller), tasks, review, asked, device: device?.name, provider, chosen, picks, pickModel, pickEffort, extra: extra.map(s => s.name), keepGoing, remoteControl, note });

    let session = this.ctx.overseerSession();
    let started = false;
    if (session) await this.say(session.id, prompt, caller);
    else {
      session = await this.sessions.start(overseer.deviceId, { ...this.brain(), cwd: overseer.folder, prompt, startedBy: caller.by }, {}, caller);
      started = true;
    }
    const at = new Date().toISOString();
    const how = [chosen, picks ? `${picks} of the overseer's choosing` : ''].filter(Boolean).join('; ');
    this.ctx.store.db.tx(() => {
      for (const t of tasks) {
        this.ctx.store.work.setOverseer(t.id, session.id);
        if (keepGoing !== undefined && !review) this.ctx.store.work.setKeepGoing(t.id, keepGoing);
        this.ctx.store.work.addNote(t.id, {
          at, by: caller.by,
          text: `Given to the overseer to ${review ? 'have reviewed' : 'run'}${device ? ` on ${device.name}` : ''}${provider ? ` with ${provider}` : ''}${how ? ` (${how})` : ''}.${note ? `\n${note}` : ''}`,
        });
      }
    });
    this.ctx.changes.workChanged();
    return { session: this.ctx.sessions.get(session.id) ?? session, started };
  }

  /** The CLI (and model and effort) the overseer last ran with, so the owner's choice of "brain" holds. */
  private brain(): { provider: ProviderName; model?: string; effort?: string } {
    let last: SessionInfo | undefined;
    for (const s of this.ctx.sessions.values()) {
      if (this.ctx.isOverseerSession(s) && s.provider !== 'agy' && (!last || s.createdAt > last.createdAt)) last = s;
    }
    if (!last) return { provider: 'claude' };
    const can = this.ctx.device(last.deviceId)?.chooseModel;
    return { provider: last.provider, ...(can && last.model ? { model: last.model } : {}), ...(can && last.effort ? { effort: last.effort } : {}) };
  }

  /** Where a task is: its company, and its project. */
  private place(t: Task): string {
    return [this.ctx.store.work.company(t.companyId)?.name, t.projectId ? this.ctx.store.work.project(t.projectId)?.name : undefined]
      .filter((n): n is string => !!n).map(oneLine).join(' › ');
  }

  private overseerPrompt(o: {
    /** Who asks: "the owner", or the AI app or session tools that did. */
    who: string;
    tasks: Task[]; review: boolean; asked: string; device?: string; provider?: string; chosen: string; picks: string;
    pickModel: boolean; pickEffort: boolean; extra: string[]; keepGoing?: boolean; remoteControl?: boolean; note: string;
  }): string {
    const { tasks, review } = o;
    const Who = o.who.charAt(0).toUpperCase() + o.who.slice(1);
    const first = tasks[0]!;
    // The task as the session would be given it; built from the tasks when not given.
    const taskText = o.asked || tasks.map(t => [
      `Task #${t.id}: ${oneLine(t.title)}`, t.description, t.repos.length ? `Repositories it needs: ${t.repos.map(repoName).join(', ')}` : '',
    ].filter(Boolean).join('\n\n')).join('\n\n');
    // Where the work was done, for a review to look at it there.
    const worked = review ? first.sessionIds.map(id => this.ctx.sessions.get(id)).filter((s): s is SessionInfo => !!s && !s.movedTo).at(-1) : undefined;
    // Reviewed in the session that did the work, unless the owner would like it elsewhere.
    const inPlace = worked && !worked.external && !isTerminal(worked.provider) && !o.device && !o.provider ? worked : undefined;
    const withCli = o.provider ? `with ${o.provider}${o.chosen ? ` (${o.chosen}: give them to start_session)` : ''}` : '';
    const wish = o.device || o.provider ? ` ${[o.device ? `on ${o.device}` : '', withCli].filter(Boolean).join(' ')}, as the owner would like` : '';
    const both = o.pickModel && o.pickEffort;
    return [
      review
        ? `${Who} asks you to have the work on task #${first.id} reviewed (${this.place(first)}):`
        : tasks.length === 1
          ? `${Who} gives you task #${first.id} to run (${this.place(first)}):`
          : `${Who} gives you these tasks to run, in this order (${[...new Set(tasks.map(t => this.place(t)))].join('; ')}):`,
      taskText,
      review && inPlace
        ? `Have it reviewed in session ${inPlace.id}, which did the work (${inPlace.provider} on ${this.ctx.deviceName(inPlace.deviceId)}), ` +
          `with continue_task, the task and review, rather than in a new session. ${REVIEW_DONE}`
        : review
          ? `Start a review session for it with start_session, the task and review${wish || (worked
            ? `, preferably on ${this.ctx.deviceName(worked.deviceId)} where the work was done (in ${worked.cwd}) and with another CLI than its ${worked.provider}`
            : ', with another CLI than the one that did the work')}. ${REVIEW_DONE}`
          : `Start a session for ${tasks.length === 1 ? 'it' : 'each'} with start_session and the task${wish || ', on the computer and with the CLI you judge best'}, giving it the task as above ` +
            `(the manager adds the owner's task instructions, the report form and the task's skills). ${FOLLOW_UP}`,
      o.picks ? `Choose the session's ${o.picks} yourself, to suit the work (${both ? 'a lighter model and less effort for simple work, a stronger one and more effort for hard work'
        : o.pickModel ? 'a lighter model for simple work, a stronger one for hard work' : 'less effort for simple work, more for hard work'}), ` +
        `from what list_devices shows for ${o.provider ?? 'its CLI'} on that computer, and give ${both ? 'them' : 'it'} to start_session.` : '',
      o.extra.length ? `Give that session ${o.extra.length === 1 ? 'this skill' : 'these skills'} too, with start_session's skills: ${o.extra.join(', ')}.` : '',
      o.remoteControl === undefined || inPlace ? ''
        : o.remoteControl ? 'If it is a Claude session, start it with remote_control true (Remote Control on), as the owner would like.'
          : 'Start it with remote_control false (no Remote Control), as the owner would like.',
      o.keepGoing === true && !review ? `${Who} wants it seen through without stopping: the manager reminds its session to carry on when it stops before its report.` : '',
      o.note ? `Note from ${o.who}: ${o.note}` : '',
    ].filter(Boolean).join('\n\n');
  }
}
