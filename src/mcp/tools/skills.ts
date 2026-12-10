// Skills: the owner's instructions for kinds of work. Listing and reading them, giving them to a
// running session, and writing one when the owner asks.
import type { ProviderName, SessionInfo, Skill, SkillCli, Work } from '../../shared/protocol/index.ts';
import { skillText } from '../../shared/protocol/index.ts';
import type { Tool } from './common.ts';
import { ApiError, actingId, aiSession, cli } from './common.ts';
import { findSkill, skillNames, skillsOf } from './work.ts';

const names = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export const skillTools: Tool[] = [
  {
    name: 'list_skills',
    description: 'The owner\'s skills: their instructions for kinds of work (how they deploy, their code style…), each with what it is for. A skill given to a session goes into its prompt; give the ones that fit the work, with start_session or give_skills. Which ones you have yourself is said too.',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, api) {
      const work: Work = await api('GET', '/api/work');
      if (!work.skills.length) return 'No skills yet. The owner adds them in the dashboard, under Skills.';
      // Written for some CLIs: a session of another gets nothing of it (or, with instructions for any CLI too, those).
      const forClis = (s: Work['skills'][number]) => (!s.clis?.length ? ''
        : s.anyCli ? ` (own versions for ${s.clis.join(', ')})` : ` (only for ${s.clis.join(', ')} sessions)`);
      return [
        ...work.skills.map(s => `${s.name}${forClis(s)}${work.overseerSkills.includes(s.id) ? ' (you have it)' : ''}: ${s.description || '(no description)'}`),
        '',
        'read_skill shows one\'s instructions. A session is given the version for its CLI.',
      ].join('\n');
    },
  },
  {
    name: 'read_skill',
    description: 'One skill\'s instructions in full: the version for a CLI, which a session of that CLI is given. Follow them yourself where the work is what it is for, or give the skill to a session.',
    inputSchema: {
      type: 'object',
      properties: {
        skill: { type: 'string', description: 'Its name, as list_skills shows it.' },
        cli: { ...cli, description: 'The CLI whose version to read (yours, for yourself). Without it: the one for any CLI, else the first there is.' },
      },
      required: ['skill'],
    },
    async run(args, api) {
      const [work, skills]: [Work, Skill[]] = await Promise.all([api('GET', '/api/work'), api('GET', '/api/skills')]);
      const id = findSkill(work, args.skill);
      const skill = skills.find(s => s.id === id);
      if (!skill) throw new Error(`The skill "${args.skill}" was just removed.`);
      const own = Object.keys(skill.versions ?? {});
      const wanted = typeof args.cli === 'string' && args.cli ? args.cli : undefined;
      const which = wanted ?? (skill.body.trim() ? undefined : own[0]);
      const body = which ? skillText(skill, which as ProviderName) : skill.body;
      if (!body) throw new Error(`${skill.name} has no instructions for ${which}: it is written for ${own.join(', ')} only.`);
      return [
        `Skill: ${skill.name}`, skill.description ? `For: ${skill.description}` : '',
        own.length ? `Versions of its own for: ${own.join(', ')}${skill.body.trim() ? '; the rest get the one for any CLI' : ' (no others get it)'}. ` +
          `This is ${which && skill.versions?.[which as SkillCli] ? `the ${which} version` : 'the one for any CLI'}.` : '',
        body,
        skill.files ? `It comes with ${skill.files.paths.length === 1 ? 'a file' : `${skill.files.paths.length} files`}, put in a folder of its own for each session given it (which is told where): ${skill.files.paths.slice(0, 40).join(', ')}${skill.files.paths.length > 40 ? ', …' : ''}.` : '',
      ].filter(Boolean).join('\n\n');
    },
  },
  {
    name: 'give_skills',
    description: 'Gives a running session skills, or takes some away: it is told in a prompt of their own and carries on. For a session that is about to do work a skill is for.',
    inputSchema: {
      type: 'object',
      properties: { session_id: actingId, add: { ...skillNames, description: 'Skills to give it.' }, remove: { ...skillNames, description: 'Skills it should no longer follow.' } },
      required: ['session_id'],
    },
    async run(args, api) {
      const { session } = await aiSession(api, args.session_id);
      const work: Work = await api('GET', '/api/work');
      const add = names(args.add).map(name => findSkill(work, name));
      const remove = names(args.remove).map(name => findSkill(work, name));
      if (!add.length && !remove.length) throw new Error('Name skills to add or remove.');
      const now: SessionInfo = await api('POST', `/api/sessions/${encodeURIComponent(session.id)}/skills`, { add, remove });
      return `${now.id} has ${now.skills?.length ? `these skills: ${skillsOf(now.skills, work)}` : 'no skills'}.`;
    },
  },
  {
    name: 'save_skill',
    description: 'Adds a skill: instructions for a kind of work that sessions can be given. Only when the owner asked for it. With the dashboard token it rewrites one of the same name; otherwise changing or deleting a skill stays with the owner, and a new one needs a new name.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'A short name, e.g. "deploy-to-staging".' },
        description: { type: 'string', description: 'What it is for, in a sentence: sessions follow it for that work.' },
        instructions: { type: 'string', description: 'The instructions themselves, in Markdown.' },
        cli: { ...cli, description: 'Save them as the version for this CLI only, which its sessions get in place of the one for any CLI (that one, and the other versions, are kept). Without it: the one for any CLI.' },
      },
      required: ['name', 'instructions'],
    },
    async run(args, api) {
      const work: Work = await api('GET', '/api/work');
      const existing = work.skills.find(s => s.name.toLowerCase() === String(args.name ?? '').trim().toLowerCase());
      const one = typeof args.cli === 'string' && args.cli ? args.cli as SkillCli : undefined;
      let fields: Record<string, unknown> = { name: args.name, description: args.description ?? undefined, body: args.instructions };
      if (one) {
        const before: Skill | undefined = existing ? (await api('GET', '/api/skills') as Skill[]).find(s => s.id === existing.id) : undefined;
        fields = { name: args.name, description: args.description ?? undefined, versions: { ...before?.versions, [one]: args.instructions }, ...(before ? {} : { body: '' }) };
      }
      let skill: Skill;
      try {
        skill = existing ? await api('PATCH', `/api/skills/${existing.id}`, fields) : await api('POST', '/api/skills', fields);
      } catch (e) {
        if (existing && e instanceof ApiError && e.status === 403) {
          throw new Error(`There is a skill called ${existing.name} already, and only the owner can change it (in the dashboard, under Skills). Save yours under a new name, or tell the owner what to change.`);
        }
        throw e;
      }
      return `${existing ? 'Rewrote' : 'Added'} the skill ${skill.name}${one ? `'s ${one} version` : ''}.`;
    },
  },
];
