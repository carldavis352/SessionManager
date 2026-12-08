// Roles: the owner's standing instructions for how a session works ("Project lead", "Reviewer"),
// with the skills and the session tools that work needs. Given to a session as it starts, or later
// on its page: its instructions are sent to it, its skills given, its tools given with its access.
// Nothing ships: the owner writes their own.
import { randomUUID } from 'node:crypto';
import type { Role, SessionInfo, StartRequest, ToolAccess } from '../../shared/protocol/index.ts';
import { FULL_ACCESS, MAX_ROLES, MAX_ROLE_DESCRIPTION, MAX_ROLE_INSTRUCTIONS, MAX_ROLE_NAME, isTerminal, skillText } from '../../shared/protocol/index.ts';
import { roleText } from '../text/roletext.ts';
import { MAX_SKILLS } from '../text/skilltext.ts';
import type { Asking } from './asking.ts';
import type { HubContext } from './context.ts';
import { HubError, fields, line, words } from './errors.ts';
import type { Prompts } from './prompts.ts';
import type { Sessions, StartOptions } from './sessions.ts';
import type { Skills } from './skills.ts';
import type { SessionTools } from './tools.ts';
import type { Caller } from './types.ts';
import { OWNER } from './types.ts';

export interface RoleParts {
  prompts: Prompts;
  asking: Asking;
  skills: Skills;
  sessions: Sessions;
  tools: SessionTools;
}

export class Roles {
  private ctx: HubContext;
  private parts: RoleParts;

  constructor(ctx: HubContext, parts: RoleParts) {
    this.ctx = ctx;
    this.parts = parts;
  }

  list(): Role[] {
    return this.ctx.store.roles.list();
  }

  get(id: unknown): Role {
    const role = typeof id === 'string' ? this.ctx.store.roles.get(id) : undefined;
    if (!role) throw new HubError('Unknown role', 404);
    return role;
  }

  /** A role's fields as given, over what it had (`before`): checked, names unique, skills and companies that exist. */
  private fieldsOf(body: unknown, before?: Role): Pick<Role, 'name' | 'description' | 'instructions' | 'tools' | 'skills'> {
    const f = fields(body);
    const name = f.name === undefined && before ? before.name : line(f.name, 'A name', MAX_ROLE_NAME);
    if (this.list().some(r => r.id !== before?.id && r.name.toLowerCase() === name.toLowerCase())) throw new HubError(`There is already a role called ${name}`, 409);
    const description = f.description === undefined ? before?.description ?? '' : words(f.description, 'The description', MAX_ROLE_DESCRIPTION, false);
    const instructions = f.instructions === undefined ? before?.instructions ?? '' : words(f.instructions, 'The instructions', MAX_ROLE_INSTRUCTIONS, false);
    const skills = f.skills === undefined || f.skills === null ? before?.skills ?? [] : this.parts.skills.listOf(f.skills).map(s => s.id);
    // null: it gives no tools. Every part everywhere is kept as such: the role gives the tools as they always were.
    let tools: ToolAccess | undefined = before?.tools;
    if (f.tools === null) tools = undefined;
    else if (f.tools !== undefined) tools = this.parts.tools.access(f.tools) ?? { areas: [...FULL_ACCESS.areas] };
    return { name, description, instructions, ...(tools ? { tools } : {}), skills };
  }

  add(body: unknown): Role {
    if (this.list().length >= MAX_ROLES) throw new HubError(`There are ${MAX_ROLES} roles, as many as the manager keeps: delete one first.`, 409);
    const at = new Date().toISOString();
    const role: Role = { id: randomUUID(), ...this.fieldsOf(body), createdAt: at, updatedAt: at };
    this.ctx.store.roles.save(role);
    return role;
  }

  update(id: unknown, body: unknown): Role {
    const before = this.get(id);
    const { tools: _t, ...rest } = before;
    const role: Role = { ...rest, ...this.fieldsOf(body, before), updatedAt: new Date().toISOString() };
    this.ctx.store.roles.save(role);
    return role;
  }

  /** Off the sessions that had it too; what they were told stays told, and tools given stay given. */
  delete(id: unknown): void {
    const role = this.get(id);
    this.ctx.store.roles.delete(role.id);
    for (const [sessionId, roleId] of [...this.ctx.roles]) {
      if (roleId !== role.id) continue;
      this.ctx.roles.delete(sessionId);
      this.ctx.changes.session(sessionId);
    }
  }

  /** A skill was deleted: off every role that gave it. */
  skillDeleted(skillId: string): void {
    for (const role of this.list()) {
      if (role.skills.includes(skillId)) this.ctx.store.roles.save({ ...role, skills: role.skills.filter(s => s !== skillId) });
    }
  }

  /**
   * A company was deleted: off every role's tools. A role whose tools reached only deleted companies
   * gives no tools from then on, rather than reach every company.
   */
  companyDeleted(companyId: string): void {
    for (const role of this.list()) {
      const companies = role.tools?.companies;
      if (!companies?.includes(companyId)) continue;
      const left = companies.filter(c => c !== companyId);
      const { tools, ...rest } = role;
      this.ctx.store.roles.save(left.length ? { ...rest, tools: { ...tools!, companies: left } } : rest);
    }
  }

  /**
   * Gives a session a role (`{ roleId, restart? }`): its tools with the role's access (a role without
   * tools leaves the session's as they are; `restart` starts a running one again to take them), its
   * instructions sent to it and its skills given. roleId null forgets the role; tools it gave stay
   * until the owner takes them back.
   */
  async give(sessionId: string, body: unknown): Promise<SessionInfo> {
    const f = fields(body);
    const session = this.ctx.controllable(sessionId);
    if (isTerminal(session.provider)) throw new HubError('A role is for an AI session, not a terminal.', 409);
    if (f.restart !== undefined && typeof f.restart !== 'boolean') throw new HubError('restart is true or false');
    if (f.roleId === null) {
      this.ctx.setRole(session.id, undefined);
      return this.view(session.id);
    }
    const role = this.get(f.roleId);
    // Everything checked before anything changes: its state, its skills, whether it can take the tools.
    const waiting = this.parts.asking.waitsForKey(session.id);
    if (waiting) throw new HubError(`It is waiting in its terminal for ${waiting}. Answer that first (in its Terminal tab), then give it a role.`, 409);
    const has = this.ctx.given.get(session.id) ?? [];
    const skills = this.parts.skills.named(role.skills).filter(s => !has.includes(s.id) && skillText(s, session.provider)).map(s => s.id);
    if (has.length + skills.length > MAX_SKILLS) throw new HubError(`A session can have ${MAX_SKILLS} skills at most: take some back before giving it this role.`, 409);
    if (role.tools) {
      this.parts.tools.check(session);
      this.parts.tools.access(role.tools);
    }
    const tokenBefore = this.ctx.tokens.ofSession(session.id);
    const before = tokenBefore ? { id: tokenBefore.id, ...(tokenBefore.access ? { access: tokenBefore.access } : {}) } : undefined;
    const roleBefore = this.ctx.roles.get(session.id);
    const restart = !!role.tools && f.restart === true && session.status === 'running';
    const text = roleText(role);
    try {
      if (role.tools) await this.parts.tools.set(session.id, true, false, role.tools);
      this.ctx.setRole(session.id, role.id);
      if (restart) {
        // Started again to take the tools: what it is told waits until it is up and asks nothing.
        await this.parts.sessions.restart(session.id);
        if (text) this.parts.prompts.sendWhenFree(session.id, text);
        if (skills.length) await this.parts.skills.give(session.id, { add: skills }, OWNER, true);
      } else {
        if (text) await this.parts.prompts.send(session.id, text, OWNER);
        if (skills.length) await this.parts.skills.give(session.id, { add: skills }, OWNER);
      }
    } catch (e) {
      // Not left half given: its tools and role as they were.
      if (role.tools) this.parts.tools.restore(session.id, before);
      this.ctx.setRole(session.id, roleBefore);
      throw e;
    }
    return this.view(session.id);
  }

  private view(sessionId: string): SessionInfo {
    return this.ctx.sessions.get(sessionId)!;
  }

  /**
   * Starts a session in a role: as Sessions.start, with the role's instructions first in its first
   * prompt and its skills, and its tools (with the role's access) already there for its first run.
   */
  async start(roleId: unknown, deviceId: string, request: StartRequest, options: StartOptions, caller: Caller): Promise<SessionInfo> {
    const role = this.get(roleId);
    if (isTerminal(request.provider)) throw new HubError('A role is for an AI session, not a terminal.');
    if (!role.tools) return this.parts.sessions.start(deviceId, request, { ...options, role }, caller);
    if (!this.ctx.online(deviceId)) throw new HubError('Device is offline', 409);
    const planned = this.parts.tools.plan({ provider: request.provider, deviceId, cwd: typeof request.cwd === 'string' ? request.cwd : '' }, role.tools);
    let started: SessionInfo | undefined;
    try {
      started = await this.parts.sessions.start(deviceId, request, { ...options, role, planned }, caller);
      return started;
    } finally {
      this.parts.tools.settle(planned, started, role.tools);
    }
  }
}
