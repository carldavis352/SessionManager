// What a session working on a task is told, and how what it reports back is
// read. A session gets no way into the manager: it ends with a report in a
// fixed form, and the manager, which keeps every session's conversation,
// finds the report there, writes it on the task and moves the task along.
//
// The owner can rewrite the instructions (how to work); the report form after
// them stays as it is, because it is what the manager reads.

/** How a session works on a task, unless the owner has written their own. */
export const DEFAULT_TASK_INSTRUCTIONS = `You are working on a task from the owner's task board. The point is that you solve it without needing the owner along the way.
- Work it through to the end on your own. Where there is a reasonable choice to make, make it and say in your report what you chose and why.
- Do what the task asks, in the repositories named. Anything else you notice that needs doing goes in your report, not into this work.
- Check your work the way the repository does (its tests, build or linter) where it has a way.
- Leave your changes uncommitted unless the task says to commit: the owner looks at them and commits them. Do not push, deploy or delete anything the task does not ask for.
- Ask the owner only when you cannot go on without them: a decision only they can make, access you do not have, or a step that is risky or cannot be undone. Then ask, write your report with Status: blocked and the question, and stop.
- When you have finished, report Status: review, so the owner looks before the task is closed. Report Status: done only when the task says you may close it yourself.`;

const TASK_HEADING = 'Task report';
const REVIEW_HEADING = 'Review report';
const NOTE_HEADING = 'Task note';

/**
 * The form a task's report takes; one per task when a session has several. `numbered`: the heading
 * names the one task, as for a session that works on others too (its reports name theirs).
 */
export function reportForm(taskIds: number[], numbered = false): string {
  const several = taskIds.length > 1;
  const number = several ? ' #<number>' : numbered ? ` #${taskIds[0]}` : '';
  return [
    several
      ? `When you have finished a task, or cannot go on with it, write its report straight away, filled in, with the task's number in the heading (## ${TASK_HEADING} #${taskIds[0]}), one per task:`
      : 'When you have finished, or cannot go on, end your last message with this report, filled in:',
    '',
    `## ${TASK_HEADING}${number}`,
    'Status: review | done | blocked   (review: finished, for the owner to look at; done: finished and closed; blocked: stopped to ask the owner)',
    'What was done: <a few sentences>',
    'Changes: <each repository and the files changed, and any commits; or "none">',
    'How to check: <what to run or look at>',
    'Open questions: <anything the owner has to decide; or "none">',
    '',
    `Something worth keeping before then (a finding, a decision you made) goes on the task too: write it in a section headed "## ${NOTE_HEADING}${number}".`,
  ].join('\n');
}

/** A note the owner gives a task's sessions, as it goes in a prompt: with who wrote it, and who last changed it. */
export interface ContextNote {
  taskId: number;
  title?: string;
  text: string;
  by?: string;
  editedBy?: string;
}

/** Notes written on the dashboard are the owner's own. */
const OWNERS = new Set(['dashboard']);
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A note's heading: its title on one line, and who it is from when that is not the owner. */
function noteHeading(n: ContextNote, several: boolean): string {
  const from = [n.by && !OWNERS.has(n.by) ? `note from ${flat(n.by)}` : '', n.editedBy && !OWNERS.has(n.editedBy) ? `changed by ${flat(n.editedBy)}` : ''].filter(Boolean);
  return `### ${flat(n.title ?? '') || 'Note'}${several ? ` (task #${n.taskId})` : ''}${from.length ? ` (${from.join(', ')})` : ''}`;
}

/** The notes the owner gives the sessions of these tasks, as a part of a prompt; '' when there are none. */
export function contextNotes(notes: ContextNote[]): string {
  if (!notes.length) return '';
  const tasks = [...new Set(notes.map(n => n.taskId))];
  return `The owner's notes on ${tasks.length === 1 ? `task #${tasks[0]}` : `tasks ${tasks.map(id => `#${id}`).join(', ')}`} (context for the work):\n\n` +
    notes.map(n => `${noteHeading(n, tasks.length > 1)}\n${n.text.trim()}`).join('\n\n');
}

/**
 * The notes added after a prompt. Always: what the caller wrote is never searched for them, so a
 * prompt quoting their heading cannot keep the owner's notes from the session.
 */
export function withContext(prompt: string | undefined, notes: ContextNote[]): string | undefined {
  const block = contextNotes(notes);
  if (!block) return prompt;
  return prompt?.trim() ? `${prompt.trimEnd()}\n\n${block}` : block;
}

/**
 * What a session that worked on a task is told when the owner asks it for more on that task: more
 * work (it reports again, as before), or a review of the work done (it changes nothing). The
 * owner's notes come along, as they may have changed since it started. `numbered`: the session works
 * on other tasks too, so its report names this one.
 */
export function followUp(task: { id: number; title: string }, text: string, review: boolean, notes: ContextNote[], numbered: boolean, from = 'the owner'): string {
  const asked = text.trim() || (review ? 'Review the work done on this task.' : '');
  return [
    review ? `[Review of task #${task.id} "${flat(task.title)}", asked by ${flat(from)}]` : `[Follow-up on task #${task.id} "${flat(task.title)}" from ${flat(from)}]`,
    asked,
    contextNotes(notes),
    review ? (numbered ? REVIEW_FORM.replace(`## ${REVIEW_HEADING}`, `## ${REVIEW_HEADING} #${task.id}`) : REVIEW_FORM) : reportForm([task.id], numbered),
  ].filter(Boolean).join('\n\n');
}

/** What a session reviewing a task's work is told and the form its findings take. */
export const REVIEW_FORM = `You are reviewing work done on a task, for the owner. Change nothing: no edits, commits or pushes.
Look at what was changed (git status and git diff in each repository; it is usually not committed), check it against what the task asks, and run the tests where there are any.

End your last message with this report, filled in:

## ${REVIEW_HEADING}
Verdict: looks right | needs changes
Findings: <each problem, with the file and line where it is; or "none">
Checked: <what you ran or read>`;

/**
 * Instructions and form added to the first prompt of a session started for tasks. Always: what the
 * caller wrote is never searched for them, so a prompt quoting the form cannot keep them out.
 */
export function taskBrief(prompt: string | undefined, instructions: string, taskIds: number[], review: boolean): string {
  const brief = review ? REVIEW_FORM : `${instructions.trim()}\n\n${reportForm(taskIds)}`;
  return prompt?.trim() ? `${prompt.trimEnd()}\n\n${brief}` : brief;
}

/** Added to the instructions for a task the owner wants seen through without stopping. */
export const KEEP_GOING_INSTRUCTION = '- Keep working until the task is complete. Do not stop to give a progress update or to ask whether to go on: ' +
  'if your turn ends without the report, you will be told to carry on.';

/**
 * What a session working on a task the owner wants seen through is told when it went quiet without a
 * report that finishes the task (or asks the owner something): it stopped halfway, so it carries on.
 */
export function keepGoingPrompt(taskIds: number[], reminder: number, max: number): string {
  const which = taskIds.length === 1 ? `Task #${taskIds[0]} is` : `Tasks ${taskIds.map(id => `#${id}`).join(', ')} are`;
  return `[Keep going ${reminder}/${max}] ${which} not finished: no report has finished ${taskIds.length === 1 ? 'it' : 'them'}. ` +
    'Carry on with the work now, without waiting for the owner to confirm: where a choice is needed, make the reasonable one and say in your report which you made. ' +
    'When the task is complete, write its report. Only if you cannot go on without the owner (a decision only they can make, access you do not have, ' +
    'or a step that is risky or cannot be undone), write the report with Status: blocked and your question.';
}

/** Whether a CLI's screen waits for a key (shared with the worker, which holds a first prompt it types). */
export { waitingForKey } from '../../shared/screen.ts';

/** A task's note that is a session's report stopping to ask the owner something: the board shows the task waits for them. */
export function asksOwner(note: { text: string } | undefined): boolean {
  return !!note && /^\W*task report/i.test(note.text) && /^\W*status\W*blocked/im.test(note.text);
}

/** What the owner is shown when they ask a session working on tasks for its report now. */
export function reportRequest(taskIds: number[]): string {
  return `Write your task report now, from where the work stands, as below. If you have not finished, say what is left and use Status: blocked if you need the owner for it.\n\n${reportForm(taskIds)}`;
}

export interface FoundReport {
  /** A task's report, a review's, or a note to keep on the task before the report. */
  kind: 'task' | 'review' | 'note';
  /** The task it is for, when its heading names one. */
  taskId?: number;
  /**
   * For a task, where it goes: review to In review, done to Done, blocked stays where it is with
   * the question. Which the session reports is up to its instructions and the task.
   */
  status?: 'review' | 'done' | 'blocked';
  /** The report as written, heading and all. */
  text: string;
}

// "## Task report", "### Task report #12", "**Review report**", "## Task note #3" and the like, on a line of their own.
const heading = new RegExp(`^[ \\t]*(?:#{1,4}[ \\t]*)?(?:\\*\\*)?[ \\t]*(${TASK_HEADING}|${REVIEW_HEADING}|${NOTE_HEADING})(?:[ \\t]*(?:for[ \\t]+)?(?:task[ \\t]*)?#(\\d+))?[ \\t]*:?[ \\t]*(?:\\*\\*)?[ \\t]*$`, 'gim');

/** The reports in a message a session wrote: each runs from its heading to the next report or the end. */
export function findReports(text: string): FoundReport[] {
  const starts = [...text.matchAll(heading)];
  return starts.map((m, i) => {
    const body = text.slice(m.index, starts[i + 1]?.index ?? text.length).trim().slice(0, 10_000);
    const named = m[1]!.toLowerCase();
    const kind = named === TASK_HEADING.toLowerCase() ? 'task' : named === NOTE_HEADING.toLowerCase() ? 'note' : 'review';
    const word = body.match(/^[ \t>*_-]*status[*_ \t]*:[*_ \t]*(review|in review|ready for review|finished|complete|done|closed|blocked|waiting)/im)?.[1]?.toLowerCase();
    const status = !word ? undefined : ['blocked', 'waiting'].includes(word) ? 'blocked' as const : ['done', 'closed'].includes(word) ? 'done' as const : 'review' as const;
    return { kind, ...(m[2] ? { taskId: Number(m[2]) } : {}), text: body, ...(kind === 'task' && status ? { status } : {}) };
  });
}
