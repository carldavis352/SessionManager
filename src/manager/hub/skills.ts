// Skills: the owner's instructions for kinds of work, given to sessions in their prompt (at their
// start, or later in a prompt of their own). A skill can have a version for one CLI.
import { randomUUID } from 'node:crypto';
import type { ProviderName, SessionInfo, Skill, SkillCli } from '../../shared/protocol/index.ts';
import { isTerminal, skillClis, skillText } from '../../shared/protocol/index.ts';
import { MAX_SKILLS, MAX_SKILL_CHARS, SKILL_CLI_NAMES, readSkillFile, skillsMessage, skillsWithout } from '../text/skilltext.ts';
import type { Asking } from './asking.ts';
import type { HubContext } from './context.ts';
import { HubError, fields, line, words } from './errors.ts';
import type { Prompts } from './prompts.ts';
import { SkillFilesStore } from './skillfiles.ts';
import { MAX_PROMPT } from './prompts.ts';
import type { Caller } from './types.ts';
import { BY_DASHBOARD, OWNER, callerOf, isOwnerScope } from './types.ts';


export class Skills {
  private ctx: HubContext;
  private prompts: Prompts;
  private asking: Asking;
  /** Told the id of each skill deleted (roles drop it). */
  readonly onDelete: ((id: string) => void)[] = [];
  /** The files skills bring: imported, kept, and put where sessions given them are. */
  readonly files: SkillFilesStore;

  constructor(ctx: HubContext, prompts: Prompts, asking: Asking) {
    this.ctx = ctx;
    this.files = new SkillFilesStore(ctx);
    this.prompts = prompts;
    this.asking = asking;
  }

  list(): Skill[] {
    return this.ctx.store.skills.list();
  }

  get(id: unknown): Skill {
    const skill = typeof id === 'string' ? this.ctx.store.skills.get(id) : undefined;
    if (!skill) throw new HubError('Unknown skill', 404);
    return skill;
  }

  /** Skills as given (ids): each known, each once, and not more than one session is given. */
  listOf(value: unknown): Skill[] {
    if (!Array.isArray(value)) throw new HubError('Skills are given as a list');
    const ids = [...new Set(value)];
    if (ids.length > MAX_SKILLS) throw new HubError(`At most ${MAX_SKILLS} skills at once`);
    const all = new Map(this.list().map(s => [s.id, s]));
    return ids.map(id => {
      const s = typeof id === 'string' ? all.get(id) : undefined;
      if (!s) throw new HubError('Unknown skill', 404);
      return s;
    });
  }

  /**
   * Skills as a caller may attach them (to a task, the overseer or a session): one an AI app or a
   * session's tools wrote only the owner attaches, unless it is there already (`already`).
   */
  attachable(skills: Skill[], caller: Caller | string, already: readonly string[]): Skill[] {
    if (isOwnerScope(caller)) return skills;
    const theirs = skills.filter(s => s.createdBy && !already.includes(s.id));
    if (theirs.length) {
      throw new HubError(`${theirs.map(s => s.name).join(', ')} ${theirs.length === 1 ? 'was' : 'were'} written by ${theirs[0]!.createdBy}, not the owner: only the owner gives ${theirs.length === 1 ? 'it' : 'them'} out.`, 403);
    }
    return skills;
  }

  /** The skills with these ids that still exist. */
  named(ids: string[]): Skill[] {
    const all = new Map(this.list().map(s => [s.id, s]));
    return ids.flatMap(id => all.get(id) ?? []).slice(0, MAX_SKILLS);
  }

  overseerSkills(): string[] {
    const ids = this.ctx.store.settings.json<unknown>('overseerSkills', []);
    const known = new Set(this.list().map(s => s.id));
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && known.has(id)) : [];
  }

  /** Why these skills cannot be given to a session of this CLI. */
  noVersion(skills: Skill[], provider: ProviderName): string {
    const cli = SKILL_CLI_NAMES[provider as SkillCli] ?? provider;
    const forClis = [...new Set(skills.flatMap(s => skillClis.filter(c => s.versions?.[c])))].map(c => SKILL_CLI_NAMES[c]).join(', ');
    return `${skills.map(s => s.name).join(', ')} ${skills.length === 1 ? 'has' : 'have'} no instructions for ${cli}: ` +
      `${skills.length === 1 ? 'it is' : 'they are'} written for ${forClis} only. Add a ${cli} version under Skills, or leave ${skills.length === 1 ? 'it' : 'them'} out.`;
  }

  /** A SKILL.md pasted in whole gives the name and description it has where they are left empty. */
  private fieldsOf(body: unknown, before?: Skill): Pick<Skill, 'name' | 'description' | 'body' | 'versions'> {
    const f = fields(body);
    const file = f.body === undefined ? undefined : readSkillFile(words(f.body, 'The instructions', MAX_SKILL_CHARS, false));
    const text = (value: unknown, what: string, max: number) => (value === undefined ? '' : words(value, what, max, false));
    const name = line(text(f.name, 'A name', 80) || file?.name || before?.name, 'A name', 80);
    if (this.list().some(s => s.id !== before?.id && s.name.toLowerCase() === name.toLowerCase())) throw new HubError(`There is already a skill called ${name}`, 409);
    const description = text(f.description, 'The description', 1_000) || file?.description || (f.description === undefined ? before?.description : '') || '';
    const instructions = file ? file.body.trim() : before?.body ?? '';
    const versions = f.versions === undefined ? before?.versions : this.versions(f.versions);
    if (!instructions && !versions) throw new HubError('A skill needs its instructions: for any CLI, or for one');
    return { name, description: description.slice(0, 1_000), body: instructions, versions };
  }

  private versions(value: unknown): Skill['versions'] {
    if (value === null) return undefined;
    if (typeof value !== 'object' || Array.isArray(value)) throw new HubError('A skill\'s versions are given as { cli: instructions }');
    const out: Partial<Record<SkillCli, string>> = {};
    for (const [cli, given] of Object.entries(value as Record<string, unknown>)) {
      if (!skillClis.includes(cli as SkillCli)) throw new HubError(`A skill has no versions for ${cli.slice(0, 40)}`);
      const text = words(given, `The ${SKILL_CLI_NAMES[cli as SkillCli]} version`, MAX_SKILL_CHARS, false);
      if (text) out[cli as SkillCli] = text;
    }
    return Object.keys(out).length ? out : undefined;
  }

  /** By an AI app or a session's tools, it is written down as theirs (see attachable). */
  add(body: unknown, who: Caller | string = 'dashboard'): Skill {
    const caller = callerOf(who);
    const at = new Date().toISOString();
    const given = fields(body).files;
    // Files are things a session may open and run: only the owner gives a skill some.
    if (given !== undefined && given !== null && !isOwnerScope(caller)) throw new HubError('Only the owner adds files to a skill.', 403);
    const skill: Skill = { id: randomUUID(), ...this.fieldsOf(body), ...(isOwnerScope(caller) ? {} : { createdBy: caller.by }), createdAt: at, updatedAt: at };
    if (!skill.versions) delete skill.versions;
    const files = given === undefined || given === null ? undefined : this.files.take(given);
    if (files) skill.files = files.info;
    this.ctx.store.skills.save(skill, files?.files);
    this.ctx.changes.workChanged();
    return skill;
  }

  /** The owner's change (an owner-only route): saved by the owner, it is the owner's own from then on. */
  update(id: unknown, body: unknown): Skill {
    const before = this.get(id);
    const skill: Skill = { ...before, ...this.fieldsOf(body, before), updatedAt: new Date().toISOString() };
    delete skill.createdBy;
    if (!skill.versions) delete skill.versions;
    // files: an import's id (these files from now on), null (none any more), absent (as they were).
    const given = fields(body).files;
    const files = given === undefined ? undefined : given === null ? null : this.files.take(given);
    if (files) skill.files = files.info;
    else if (files === null) delete skill.files;
    this.ctx.store.skills.save(skill, files === undefined ? undefined : files?.files ?? null);
    this.ctx.changes.workChanged();
    return skill;
  }

  /** Off every task, the overseer and the sessions' lists; what a session was told stays told. */
  delete(id: unknown): void {
    const skill = this.get(id);
    this.ctx.store.skills.delete(skill.id);
    for (const hook of this.onDelete) hook(skill.id);
    this.ctx.store.settings.set('overseerSkills', JSON.stringify(this.overseerSkills()));
    for (const [sessionId, ids] of this.ctx.given) {
      if (!ids.includes(skill.id)) continue;
      const left = ids.filter(i => i !== skill.id);
      if (left.length) this.ctx.given.set(sessionId, left);
      else this.ctx.given.delete(sessionId);
      this.ctx.refresh(sessionId);
    }
    this.ctx.changes.workChanged();
  }

  /** The skills the overseer always has; ones added are given to it now where it runs. */
  async setOverseerSkills(value: unknown): Promise<string[]> {
    if (!this.ctx.overseer) throw new HubError('No overseer is set up on this manager.', 409);
    const skills = this.listOf(value ?? []);
    const before = new Set(this.overseerSkills());
    this.ctx.store.settings.set('overseerSkills', JSON.stringify(skills.map(s => s.id)));
    this.ctx.changes.workChanged();
    const running = this.ctx.overseerSession();
    const added = skills.filter(s => !before.has(s.id) && (!running || skillText(s, running.provider)));
    if (running && added.length) await this.give(running.id, { add: added.map(s => s.id) }, OWNER, true).catch(() => {});
    return skills.map(s => s.id);
  }

  /** Remembers the skills a session was given. */
  setGiven(sessionId: string, ids: string[]): void {
    if (ids.length) this.ctx.given.set(sessionId, ids);
    else this.ctx.given.delete(sessionId);
    this.ctx.store.sessions.setSkills(sessionId, ids);
  }

  /**
   * Gives a running session skills (in a prompt of their own), or tells it to drop some. While it
   * waits for a key that is refused when asked from the page; done by the manager itself (`held`),
   * it is said once the question is answered.
   */
  async give(sessionId: string, body: unknown, caller: Caller, held = false): Promise<SessionInfo> {
    const session = this.ctx.controllable(sessionId);
    const change = fields(body);
    if (isTerminal(session.provider)) throw new HubError('Skills are for an AI session, not a terminal.', 409);
    const waiting = this.asking.waitsForKey(sessionId);
    if (waiting && !held) throw new HubError(`It is waiting in its terminal for ${waiting}. Answer that first (in its Terminal tab), then give it skills.`, 409);
    const has = this.ctx.given.get(sessionId) ?? [];
    const add = change.add === undefined ? [] : this.attachable(this.listOf(change.add).filter(s => !has.includes(s.id)), caller, []);
    const remove = change.remove === undefined ? [] : this.listOf(change.remove).filter(s => has.includes(s.id));
    if (!add.length && !remove.length) return session;
    const without = skillsWithout(add, session.provider);
    if (without.length) throw new HubError(this.noVersion(without, session.provider));
    const now = [...has.filter(id => !remove.some(s => s.id === id)), ...add.map(s => s.id)];
    if (now.length > MAX_SKILLS) throw new HubError(`A session can have ${MAX_SKILLS} skills at most`);
    const placed = add.some(s => s.files) ? await this.files.forSession(session, add) : undefined;
    const text = skillsMessage(add, remove, session.provider, caller.owner || caller.by === BY_DASHBOARD ? undefined : caller.by, placed);
    if (text.length > MAX_PROMPT) throw new HubError('Those skills are too long to give in one prompt; give them one at a time.');
    if (held) this.prompts.sendWhenFree(sessionId, text);
    else await this.prompts.send(sessionId, text, caller);
    this.setGiven(sessionId, now);
    this.ctx.refresh(sessionId);
    return this.ctx.sessions.get(sessionId)!;
  }
}
