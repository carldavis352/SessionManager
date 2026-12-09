// Sessions: start, prompt, stop, resume, restart, take over, move, fork, remove, arrange, skills
// and the session tools.
import type { ProviderName, StartRequest } from '../../../shared/protocol/index.ts';
import { isTerminal, isTmuxName } from '../../../shared/protocol/index.ts';
import { HubError } from '../../hub/errors.ts';
import type { Grant } from '../../auth/tokens.ts';
import type { Hub } from '../../hub/index.ts';
import type { Request, Router } from '../router.ts';
import { SCOPE_REFUSED, allowed } from '../router.ts';

const TOOLS_REFUSED = 'That role gives the session tools: only the owner, signed in on the dashboard, starts a session in it.';

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : undefined);
const opt = (v: unknown) => (v === null ? undefined : v);

/** What a request body asks to start. */
function startRequest(body: Record<string, unknown>): StartRequest {
  const provider = body.provider as ProviderName;
  const cols = num(body.cols);
  const rows = num(body.rows);
  return {
    provider, cwd: typeof body.cwd === 'string' ? body.cwd : '', dirs: opt(body.dirs) as string[] | undefined,
    prompt: typeof body.prompt === 'string' && body.prompt ? body.prompt : undefined,
    // For a terminal: the tmux session to attach to, or the name for a new one.
    resume: provider === 'tmux' && isTmuxName(body.terminal) ? body.terminal : undefined,
    ...(cols && rows ? { cols: Math.min(Math.max(cols, 2), 500), rows: Math.min(Math.max(rows, 2), 200) } : {}),
    model: opt(body.model) as string | undefined, effort: opt(body.effort) as string | undefined,
    startedBy: '',
  };
}

/** The owner's terminals are theirs alone: no AI app or session reaches them, however it asks. */
export function guardTerminals(path: string, grant: Grant, hub: Hub): void {
  if (allowed('owner', grant)) return;
  const id = path.match(/^\/api\/sessions\/([\w.~-]+)(\/|$)/)?.[1];
  const s = id ? hub.ctx.sessions.get(id) : undefined;
  if (s && isTerminal(s.provider)) throw new HubError(SCOPE_REFUSED, 403);
}

/** The model and effort asked for in a body, when there are any: only the owner chooses them. */
function ownersModel(r: Request, body: Record<string, unknown>): Record<string, unknown> | undefined {
  if (body.model === undefined && body.effort === undefined) return undefined;
  if (!allowed('owner', r.grant)) throw new HubError(SCOPE_REFUSED, 403);
  return { model: body.model, effort: body.effort };
}

/** Remote Control on or off for a session that exists, when asked: only the owner changes it. */
function ownersRemote(r: Request, body: Record<string, unknown>): unknown {
  const asked = opt(body.remoteControl);
  if (asked !== undefined && !allowed('owner', r.grant)) throw new HubError(SCOPE_REFUSED, 403);
  return asked;
}

export function sessionRoutes(router: Router): void {
  router.post('/api/sessions', async r => {
    const body = await r.body();
    if (body.taskIds !== undefined && body.taskIds !== null && !Array.isArray(body.taskIds)) throw new HubError('taskIds must be a list');
    const taskIds = [...((body.taskIds ?? []) as unknown[]), ...(body.taskId === undefined || body.taskId === null ? [] : [body.taskId])].map(Number);
    if (body.review !== undefined && typeof body.review !== 'boolean') throw new HubError('review is true or false');
    const request = startRequest(body);
    if (isTerminal(request.provider) && !allowed('owner', r.grant)) throw new HubError(SCOPE_REFUSED, 403);
    const options = { taskIds, review: body.review === true, skills: opt(body.skills), keepGoing: opt(body.keepGoing), name: opt(body.name), remoteControl: opt(body.remoteControl) };
    const roleId = opt(body.roleId);
    if (roleId === undefined) return r.hub.sessions.start(String(body.deviceId), request, options, r.caller);
    // A role is the owner's to give; one that gives the tools only from the page, signed in (as /tools).
    if (!allowed('owner', r.grant)) throw new HubError(SCOPE_REFUSED, 403);
    if (r.hub.roles.get(roleId).tools && !allowed('browser', r.grant)) throw new HubError(TOOLS_REFUSED, 403);
    return r.hub.roles.start(roleId, String(body.deviceId), request, options, r.caller);
  }, { status: 201 });

  router.post('/api/sessions/remove', async r => r.hub.sessions.remove(await r.body()), { scope: 'owner' });
  router.delete('/api/sessions/:id', async r => {
    await r.hub.sessions.forget(r.params[0]!);
    return { ok: true };
  }, { scope: 'owner' });
  router.patch('/api/sessions/:id', async r => r.hub.groups.place(r.params[0]!, await r.body()));

  router.post('/api/sessions/:id/prompt', async r => r.hub.prompts.send(r.params[0]!, (await r.body(256 * 1024)).text, r.caller));
  router.post('/api/sessions/:id/stop', async r => { await r.body(); return r.hub.sessions.stop(r.params[0]!); });
  // With { model, effort }: it goes on with those from now on. That is the owner's choice only.
  // With { remoteControl }: Claude's Remote Control on or off from now on. Also the owner's only (as
  // model and effort): no AI app or session given the tools turns the owner's view of a session in the
  // Claude app off (or on), its own or another's. The overseer, which runs with the owner's token, can.
  router.post('/api/sessions/:id/resume', async r => {
    const body = await r.body();
    return r.hub.sessions.resume(r.params[0]!, ownersModel(r, body), ownersRemote(r, body));
  });
  router.post('/api/sessions/:id/restart', async r => {
    const body = await r.body();
    return r.hub.sessions.restart(r.params[0]!, ownersModel(r, body), ownersRemote(r, body));
  });
  router.post('/api/sessions/:id/takeover', async r => r.hub.move.takeOver(r.params[0]!, (await r.body()).endOriginal === true, r.caller), { scope: 'owner' });
  router.post('/api/sessions/:id/move', async r => r.hub.move.move(r.params[0]!, await r.body(), r.caller), { status: 201 });
  router.post('/api/sessions/:id/fork', async r => r.hub.sessions.fork(r.params[0]!, await r.body(), r.caller), { status: 201 });
  router.post('/api/sessions/:id/end', async r => {
    await r.body();
    await r.hub.sessions.end(r.params[0]!, (deviceId, name) => r.hub.devices.endTerminal(deviceId, name));
    return { ok: true };
  }, { scope: 'owner' });
  router.post('/api/sessions/:id/skills', async r => r.hub.skills.give(r.params[0]!, await r.body(), r.caller));
  // Only the owner, on the page, signed in there: no AI with the tools (or the dashboard token) gives them out.
  // `access`: what they reach (absent, null or everything: no limit).
  router.put('/api/sessions/:id/tools', async r => {
    const body = await r.body();
    await r.hub.tools.set(r.params[0]!, body.on, body.restart, body.access);
    return r.hub.parts.sessionView(r.hub.ctx.session(r.params[0]!));
  }, { scope: 'browser' });
  // A role gives the tools too: only from the page, signed in.
  router.put('/api/sessions/:id/role', async r => {
    await r.hub.roles.give(r.params[0]!, await r.body());
    return r.hub.parts.sessionView(r.hub.ctx.session(r.params[0]!));
  }, { scope: 'browser' });

  router.post('/api/groups', async r => r.hub.groups.add(await r.body()), { status: 201 });
  router.patch('/api/groups/:id', async r => r.hub.groups.update(r.params[0]!, await r.body()));
  router.delete('/api/groups/:id', r => { r.hub.groups.delete(r.params[0]!); return { ok: true }; }, { scope: 'owner' });
  // A tool may cancel a tool's prompt; one the owner typed only the owner.
  router.delete('/api/queue/:id', r => { r.hub.prompts.cancel(r.params[0]!, allowed('owner', r.grant)); return { ok: true }; });
}
