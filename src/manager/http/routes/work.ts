// The owner's work and settings: companies, projects, tasks and their notes, sessions asked for more
// on a task, tasks given to the overseer, skills, the task instructions, and the model each CLI starts with.
import type { Router } from '../router.ts';

const ok = { ok: true };

export function workRoutes(router: Router): void {
  router.get('/api/work', r => r.hub.tasks.work());
  router.get('/api/models', r => r.hub.models.defaults());
  router.put('/api/models', async r => r.hub.models.setDefaults(await r.body()));
  router.get('/api/task-instructions', r => r.hub.tasks.instructions());
  router.put('/api/task-instructions', async r => r.hub.tasks.setInstructions(await r.body()), { scope: 'owner' });

  router.post('/api/companies', async r => r.hub.tasks.addCompany(await r.body(), r.caller), { status: 201 });
  // Renaming, moving and the commit email (which changes git settings on the devices) are the owner's.
  router.patch('/api/companies/:id', async r => r.hub.tasks.updateCompany(r.params[0]!, await r.body()), { scope: 'owner' });
  router.delete('/api/companies/:id', r => { r.hub.tasks.deleteCompany(r.params[0]!); return ok; }, { scope: 'owner' });
  router.post('/api/companies/:id/repos', async r => r.hub.tasks.fileCompanyRepos(r.params[0]!, await r.body(2 * 1024 * 1024), r.caller));
  router.post('/api/projects', async r => r.hub.tasks.addProject(await r.body()), { status: 201 });
  router.patch('/api/projects/:id', async r => r.hub.tasks.updateProject(r.params[0]!, await r.body()), { scope: 'owner' });
  router.delete('/api/projects/:id', r => { r.hub.tasks.deleteProject(r.params[0]!); return ok; }, { scope: 'owner' });
  router.post('/api/projects/:id/repos', async r => r.hub.tasks.fileProjectRepos(r.params[0]!, await r.body(2 * 1024 * 1024), r.caller));

  router.post('/api/tasks', async r => r.hub.tasks.addTask(await r.body(), r.caller), { status: 201 });
  router.post('/api/tasks/archive', async r => r.hub.tasks.archive((await r.body()).taskIds));
  // Tasks given to the overseer to run or have reviewed; a task's session asked for its report, or for more on it.
  router.post('/api/tasks/overseer', async r => r.hub.taskRuns.giveToOverseer(await r.body(256 * 1024), r.caller));
  router.post('/api/tasks/:id/ask-report', async r => r.hub.taskRuns.askReport(r.params[0]!, await r.body(), r.caller));
  router.post('/api/tasks/:id/continue', async r => r.hub.taskRuns.continueTask(r.params[0]!, await r.body(64 * 1024), r.caller));
  router.patch('/api/tasks/:id', async r => r.hub.tasks.updateTask(r.params[0]!, await r.body(), r.caller));
  router.delete('/api/tasks/:id', r => { r.hub.tasks.deleteTask(r.params[0]!); return ok; }, { scope: 'owner' });
  router.get('/api/tasks/:id/notes', r => r.hub.tasks.notes(r.params[0]!));
  router.post('/api/tasks/:id/notes', async r => r.hub.tasks.addNote(r.params[0]!, await r.body(), r.caller), { status: 201 });
  router.patch('/api/tasks/:id/notes/:note', async r => r.hub.tasks.updateNote(r.params[0]!, r.params[1]!, await r.body(), r.caller));
  router.delete('/api/tasks/:id/notes/:note', r => { r.hub.tasks.deleteNote(r.params[0]!, r.params[1]!); return ok; }, { scope: 'owner' });

  router.get('/api/skills', r => r.hub.skills.list());
  // An AI app or a session's tools may add a skill (written down under its name, as every change
  // they make is); changing or deleting one stays the owner's.
  router.post('/api/skills', async r => r.hub.skills.add(await r.body(), r.caller), { status: 201 });
  router.patch('/api/skills/:id', async r => r.hub.skills.update(r.params[0]!, await r.body()), { scope: 'owner' });
  router.delete('/api/skills/:id', r => { r.hub.skills.delete(r.params[0]!); return ok; }, { scope: 'owner' });
  router.put('/api/overseer/skills', async r => ({ skills: await r.hub.skills.setOverseerSkills((await r.body()).skills) }), { scope: 'owner' });
}
