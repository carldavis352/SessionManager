// Running a task, a project's tasks to do, or a review of a task's work: New session opens with the
// work as the first prompt, on the connected device that has most of its repositories, starting in
// the first there with the others opened too. Nothing starts until Start (or Give to overseer).
import type { BoardTask, ProviderName, TaskNote } from '../../../../src/shared/protocol/index.ts';
import { api, path } from '../../lib/api.ts';
import { plural } from '../../logic/sessions.ts';
import { bestDevice, repoGroups, reposFor, runPrompt } from '../../logic/work.ts';
import { app, deviceById, sessionById } from '../../app/state.ts';
import { repoBoard, work } from '../../app/work.ts';
import { openNewSession } from '../../dialogs/newsession.ts';

const REPORTED = ' Your task instructions, your notes for its sessions and the report form are added to the prompt; the report is written on the task, and a finished task moves to In review.';
const AIS: ProviderName[] = ['codex', 'claude', 'grok', 'hermes', 'agy'];

const projectOf = (id: string | undefined) => (id ? work.now.projects.find(p => p.id === id) : undefined);

/** One task (or, with `projectId`, the project's tasks to do, in order) in one session. */
export async function runTasks(tasks: BoardTask[], projectId?: string): Promise<void> {
  const [first] = tasks;
  if (!first) return;
  const project = projectOf(projectId ?? first.projectId);
  const repos = reposFor(tasks, project, repoGroups(await repoBoard()));
  const deviceId = bestDevice(app.state.devices.filter(d => d.connected).map(d => d.id), repos);
  const wholeProject = !!projectId && !!project;
  openNewSession(undefined, undefined, undefined, {
    ids: tasks.map(t => t.id), repos, deviceId,
    // The tasks' skills to start with, and whether to see them through, as they are set.
    skills: [...new Set(tasks.flatMap(t => t.skills))], keepGoing: tasks.some(t => t.keepGoing),
    note: (wholeProject
      ? `For ${plural(tasks.length, 'task')} of ${project.name} (${tasks.map(t => `#${t.id}`).join(', ')}). The session is noted on each, and they move to In progress.`
      : `For task #${first.id}: ${first.title}. The session is noted on the task, and the task moves to In progress.`) + REPORTED,
    prompt: runPrompt(tasks, wholeProject ? project : undefined),
  });
}

/**
 * A review of the work done on a task in a new session: on the device where the last session for it
 * worked, in the same folder, and with another AI than that one where the device has one.
 */
export async function reviewTask(task: BoardTask): Promise<void> {
  const worked = task.sessionIds.map(id => sessionById(id)).filter(s => !!s);
  const last = worked.filter(s => !s.movedTo).at(-1) ?? worked.at(-1);
  const device = last ? deviceById(last.deviceId) : undefined;
  const there = device?.connected ? device : undefined;
  const other = there?.clis.map(c => c.provider).find(p => AIS.includes(p) && p !== last?.provider);
  // What the session that did the work said, without its heading (the review writes its own report).
  const notes = await api<TaskNote[]>('GET', path`/api/tasks/${task.id}/notes`).catch(() => [] as TaskNote[]);
  const report = [...notes].reverse().find(n => /^\W*task report/i.test(n.text));
  openNewSession(undefined, undefined, undefined, {
    ids: [task.id], review: true, skills: task.skills, keepGoing: false,
    deviceId: there?.id, provider: other, cwd: there ? last?.cwd : undefined,
    repos: reposFor([task], projectOf(task.projectId), repoGroups(await repoBoard())),
    note: `A review of task #${task.id}: ${task.title}. It changes nothing, and its findings are written on the task.`,
    prompt: [`Review the work on task #${task.id}: ${task.title}`, task.description,
      report ? `What the session that did it reported:\n${report.text.replace(/^.*\n/, '')}` : ''].filter(Boolean).join('\n\n'),
  });
}
