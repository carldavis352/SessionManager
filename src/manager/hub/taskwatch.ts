// What sessions working on tasks do: their reports land on the task and move it along; one the
// owner wants seen through is told to carry on when it goes quiet before its report; one waiting
// for a key shows on its task; and the session running a task (an overseer) is kept told.
// Per batch of messages this costs an index lookup unless the session works on tasks.
import type { SessionInfo, Task } from '../../shared/protocol/index.ts';
import { isTerminal } from '../../shared/protocol/index.ts';
import { findReports, keepGoingPrompt } from '../text/taskreports.ts';
import type { Asking } from './asking.ts';
import { oneLine } from './errors.ts';

import type { HubContext } from './context.ts';
import type { Prompts } from './prompts.ts';
import type { Tasks } from './tasks.ts';
import { MAX_NOTES } from './tasks.ts';


export class TaskWatch {
  private ctx: HubContext;
  private tasks: Tasks;
  private prompts: Prompts;
  private asking: Asking;
  /** Sessions told to carry on: how often, and after which of their messages the last time. */
  private nudged = new Map<string, { count: number; seq: number }>();

  constructor(ctx: HubContext, tasks: Tasks, prompts: Prompts, asking: Asking) {
    this.ctx = ctx;
    this.tasks = tasks;
    this.prompts = prompts;
    this.asking = asking;
    ctx.onDrop.push(id => {
      this.nudged.delete(id);
      if (ctx.store.work.taskIdsOf(id).length) ctx.changes.workChanged();
    });
    ctx.onEnded.push(s => {
      if (!ctx.stoppedOnPurpose.delete(s.id) && !s.movedTo) this.sessionEnded(s);
    });
  }

  label(s: SessionInfo): string {
    return `session ${s.id} (${s.provider} on ${this.ctx.deviceName(s.deviceId)})`;
  }

  /** Tells the session that runs a task something about it (held while it waits for a key). */
  tellOverseer(task: Task, text: string): void {
    if (!task.overseer) return;
    const given = this.ctx.sessions.get(task.overseer);
    const target = given?.status === 'running' || (given && !this.ctx.isOverseerSession(given)) ? given : this.ctx.overseerSession() ?? given;
    if (target) this.prompts.sendWhenFree(target.id, `[About task #${task.id} "${oneLine(task.title)}"]\n${text}`);
  }

  /** Reports in what a session working on tasks just wrote: each goes on its task, which moves where the report says. */
  onMessages(sessionId: string, afterSeq: number): void {
    const ids = this.ctx.store.work.taskIdsOf(sessionId);
    if (!ids.length) return;
    const tasks = ids.flatMap(id => this.ctx.store.work.task(id) ?? []);
    const session = this.ctx.sessions.get(sessionId);
    const device = this.ctx.deviceName(session?.deviceId ?? '');
    const by = (kind: 'task' | 'review' | 'note') => `${session?.provider ?? 'AI'} ${kind === 'review' ? 'review' : 'session'} on ${device}`;
    let changed = false;
    for (const m of this.ctx.store.chat.messagesAfter(sessionId, afterSeq)) {
      if (m.role !== 'assistant') continue;
      for (const report of findReports(m.text)) {
        const named = report.taskId === undefined ? tasks : tasks.filter(t => t.id === report.taskId);
        for (const task of named.length ? named : tasks.length === 1 ? tasks : []) {
          // A task keeps so many notes: beyond them a report still moves it, and is in the session's conversation.
          if (this.ctx.store.work.noteCount(task.id) < MAX_NOTES) {
            this.ctx.store.work.addNote(task.id, { at: m.timestamp ?? new Date().toISOString(), by: by(report.kind), text: report.text });
          }
          changed = true;
          if (report.kind === 'note') continue;
          const now = this.ctx.store.work.task(task.id)?.status;
          const to = report.kind !== 'task' ? undefined : report.status === 'done' ? 'done' : report.status === 'review' ? 'review' : undefined;
          if (to && now !== 'done' && now !== to) this.ctx.store.work.updateTask(task.id, { status: to });
          if (session && task.overseer && task.overseer !== sessionId) {
            this.tellOverseer(task, `Its ${this.label(session)} wrote a ${report.kind === 'review' ? 'review' : 'report'}` +
              `${report.kind === 'task' ? ` (status ${report.status ?? 'not given'}; the task is now ${to && now !== 'done' ? to : now})` : ''}:\n\n${report.text}\n\n` +
              (report.kind === 'task' && report.status === 'blocked'
                ? 'It is waiting for an answer: give it with send_prompt when what the owner told you answers it; otherwise tell the owner what it asks.'
                : 'Tell the owner what came of it, and stop the session if its work is done.'));
          }
        }
      }
    }
    if (changed) this.ctx.changes.workChanged();
  }

  /** A task's session ended by itself before its report finished the task: whoever runs it looks into it. */
  private sessionEnded(s: SessionInfo): void {
    const ids = this.ctx.store.work.taskIdsOf(s.id);
    for (const id of ids) {
      const task = this.ctx.store.work.task(id);
      if (!task?.overseer || (task.status !== 'todo' && task.status !== 'doing')) continue;
      this.tellOverseer(task, `Its ${this.label(s)} ended (${s.status}${s.exitCode !== undefined ? `, exit code ${s.exitCode}` : ''}) without a report that finished the task. ` +
        'Look with read_session: resume it with resume_session to carry on its conversation, ask it for its report with send_prompt, or start the work again.');
    }
  }

  /** A device stayed away: whoever runs its tasks is told they are cut off. */
  deviceGone(deviceId: string): void {
    if (!this.ctx.store.work.hasTaskSessions()) return;
    const name = this.ctx.deviceName(deviceId);
    for (const task of this.ctx.store.work.openTasks()) {
      if (!task.overseer) continue;
      for (const id of task.sessionIds) {
        const s = this.ctx.sessions.get(id);
        if (!s || s.deviceId !== deviceId || s.movedTo || (s.status !== 'running' && s.status !== 'interrupted')) continue;
        this.tellOverseer(task, `${name} has been offline for a while, so its ${this.label(s)} is cut off. ` +
          'If the work should not wait for it, carry it on elsewhere with move_session. If you wait, the session resumes by itself when the computer is back.');
      }
    }
  }

  /** Whether a session wrote a report for the task (or one naming none) since it was last prompted. */
  private reportedSince(sessionId: string, taskId: number): boolean {
    return this.ctx.store.chat.messagesAfter(sessionId, this.ctx.store.chat.lastUserSeq(sessionId))
      .some(m => m.role === 'assistant' && findReports(m.text).some(r => r.kind !== 'note' && (r.taskId === undefined || r.taskId === taskId)));
  }

  /** Looks at the sessions working on unfinished tasks; runs every few seconds. */
  check(now = Date.now()): void {
    if (!this.ctx.store.work.hasTaskSessions()) return;
    const quietMs = this.ctx.options.quietMs ?? 90_000;
    const max = this.ctx.options.keepGoingMax ?? 10;
    const reviews = this.ctx.store.work.reviewSessions();
    const attention = new Map<number, string>();
    const behind = new Map<string, Task[]>();
    for (const task of this.ctx.store.work.openTasks()) {
      for (const id of task.sessionIds) {
        const s = this.ctx.sessions.get(id);
        if (!s || s.status !== 'running' || s.external || s.movedTo || isTerminal(s.provider) || reviews.has(id) || !this.ctx.online(s.deviceId)) continue;
        const last = this.ctx.store.chat.lastMessage(id);
        const since = Math.max(this.ctx.terminals.get(id)?.outputAt ?? 0, Date.parse(last?.timestamp ?? '') || 0, Date.parse(s.createdAt) || 0);
        if (now - since < quietMs) continue;
        const key = this.asking.waitsForKey(id);
        if (key) {
          attention.set(task.id, `Its ${this.label(s)} is waiting in its terminal for ${key}.`);
          continue;
        }
        if (!task.keepGoing || last?.role !== 'assistant' || this.reportedSince(id, task.id)) continue;
        behind.set(id, [...(behind.get(id) ?? []), task]);
      }
    }
    let changed = attention.size !== this.tasks.attention.size;
    for (const [taskId, text] of attention) {
      if (this.tasks.attention.get(taskId) === text) continue;
      changed = true;
      const task = this.ctx.store.work.task(taskId);
      if (task) this.tellOverseer(task, `${text} Only the owner can answer it there (you cannot type keys into a session): tell them.`);
    }
    this.tasks.attention = attention;
    if (changed) this.ctx.changes.workChanged();

    for (const [id, tasks] of behind) {
      const last = this.ctx.store.chat.lastMessage(id)!;
      const was = this.nudged.get(id) ?? { count: 0, seq: 0 };
      if (was.seq === last.seq || was.count > max) continue;
      if (was.count === max) {
        this.nudged.set(id, { count: max + 1, seq: last.seq });
        const s = this.ctx.sessions.get(id)!;
        for (const task of tasks) {
          const text = `Its ${this.label(s)} was told ${max} times to carry on and has still not finished; it is not told again. Look at what it is doing.`;
          this.ctx.store.work.addNote(task.id, { at: new Date(now).toISOString(), by: 'manager', text });
          this.tellOverseer(task, `${text} Read it with read_session, and answer it, start the work again, or tell the owner.`);
        }
        this.ctx.changes.workChanged();
        continue;
      }
      this.nudged.set(id, { count: was.count + 1, seq: last.seq });
      this.prompts.send(id, keepGoingPrompt(tasks.map(t => t.id), was.count + 1, max), { by: 'manager' }).catch(() => {});
    }
  }
}
