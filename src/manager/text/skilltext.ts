// Skills: instructions the owner keeps for a kind of work, given to sessions.
// They go into the session's prompt, as words, so every CLI can follow them
// and no device needs anything installed: when the session starts (after its
// prompt, before a task's instructions), or as a prompt of their own later.
// A skill can have a version written for one CLI, which that CLI's sessions get
// in place of the one for any CLI.
import type { ProviderName, Skill, SkillCli } from '../../shared/protocol/index.ts';
import { readSkillFile, skillText } from '../../shared/protocol/index.ts';

/** A skill's instructions; more is for a file in the repository, not a prompt. */
export const MAX_SKILL_CHARS = 30_000;
/** Skills one session is given at once. */
export const MAX_SKILLS = 12;

/** The names the owner knows the CLIs by. */
export const SKILL_CLI_NAMES: Record<SkillCli, string> = { claude: 'Claude', codex: 'Codex', grok: 'Grok', agy: 'Antigravity', hermes: 'Hermes' };

/** Read from the shared protocol: pages read SKILL.md headers too. */
export { readSkillFile };

/** Which of the skills have nothing for a session of this CLI. */
export function skillsWithout(skills: Skill[], provider: ProviderName): Skill[] {
  return skills.filter(s => !skillText(s, provider));
}

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Where the files of the skills that bring some were put for a session (by skill id), or why they were not. */
export type PlacedFiles = ReadonlyMap<string, { folder: string } | { problem: string }>;

/** The most of a skill's files named to a session; the rest are in the folder all the same. */
const NAMED_FILES = 40;

/** What a session is told about a skill's files: where they are, or that they could not be put there. */
export function filesNote(skill: Skill, placed: PlacedFiles | undefined): string {
  if (!skill.files) return '';
  const where = placed?.get(skill.id);
  if (!where || 'problem' in where) {
    return `This skill comes with files (${skill.files.paths.length}), but they could not be put on this computer${where ? `: ${flat(where.problem)}` : ''}. ` +
      'Follow the instructions as far as they go without them, and say so where they would be needed.';
  }
  const shown = skill.files.paths.slice(0, NAMED_FILES).map(p => `- ${p}`).join('\n');
  const more = skill.files.paths.length > NAMED_FILES ? `\n- and ${skill.files.paths.length - NAMED_FILES} more` : '';
  return `This skill comes with files, which the owner gave with it, in this folder on this computer: ${flat(where.folder)}\n` +
    'Where its instructions name a file, script or folder, it is one in that folder: read it there, and run its scripts from there when the instructions say to. ' +
    'Leave the files as they are. Where the instructions here differ from its SKILL.md there, follow these.\n' +
    `Its files:\n${shown}${more}`;
}

/** A skill as a session gets it; one the owner did not write says who did. */
function one(skill: Skill, provider: ProviderName, placed?: PlacedFiles): string {
  return [
    `### Skill: ${flat(skill.name)}${skill.createdBy ? ` (written by ${flat(skill.createdBy)}, not the owner)` : ''}`,
    skill.description ? `Use it for: ${flat(skill.description)}` : '', skillText(skill, provider) ?? '', filesNote(skill, placed),
  ].filter(Boolean).join('\n\n');
}

/** Who gives skills: who asked, when not the owner; the owner, unless some were not the owner's own. */
const giver = (skills: Skill[], from?: string) => (from ? flat(from) : skills.some(s => s.createdBy) ? 'The manager' : 'The owner');

/** The skills section added to the first prompt of a session of this CLI. */
export function skillsSection(skills: Skill[], provider: ProviderName, placed?: PlacedFiles): string {
  if (!skills.length) return '';
  return [
    `## Skills\n${giver(skills)} gives you ${skills.length === 1 ? 'this skill' : 'these skills'} for this session: instructions for this kind of work. ` +
      'Whenever the work is what a skill is for, follow it; where it and the task disagree, the task wins.',
    ...skills.map(s => one(s, provider, placed)),
  ].join('\n\n');
}

/** A session's prompt with its skills (as written for its CLI) after what it is asked to do. */
export function withSkills(prompt: string | undefined, skills: Skill[], provider: ProviderName, placed?: PlacedFiles): string | undefined {
  const section = skillsSection(skills, provider, placed);
  if (!section) return prompt;
  return prompt?.trim() ? `${prompt.trimEnd()}\n\n${section}` : section;
}

/** What a running session of this CLI is told when the owner gives it skills, or takes them away. */
export function skillsMessage(added: Skill[], removed: Skill[], provider: ProviderName, from?: string, placed?: PlacedFiles): string {
  return [
    added.length
      ? `${giver(added, from)} gives you ${added.length === 1 ? 'a skill' : 'skills'} for the rest of this session. Whenever the work is what a skill is for, follow it. ` +
        'Nothing else changes: carry on with what you were doing.'
      : '',
    ...added.map(s => one(s, provider, placed)),
    removed.length ? `${from ? flat(from) : 'The owner'} takes away ${removed.length === 1 ? 'the skill' : 'the skills'} ${removed.map(s => `"${flat(s.name)}"`).join(', ')}: do not follow ${removed.length === 1 ? 'it' : 'them'} any more.` : '',
  ].filter(Boolean).join('\n\n');
}

/** How the manager's AI writes a skill from what the owner says it is for. */
export const SKILL_SYSTEM = `You write skills for AI coding agents (Claude Code, Codex and the like). A skill is a short set of instructions an agent follows whenever it does a certain kind of work.
Write the skill's instructions in Markdown, from what the owner says it is for (and from their draft, when there is one, which you improve and keep the intent of).
- Start straight with the instructions: no title, no preamble, no closing remarks.
- Be concrete: steps in order, the commands to run, what to check, what never to do. Use headings and lists where they help.
- Only what the owner said or what follows clearly from it: do not invent project names, paths or commands. Where something must be filled in, write <like this>.
- Keep it short: what an agent needs, nothing more. At most about 400 words.`;

/** The model's answer as instructions: without a fence around all of it. */
export function readSkillDraft(reply: string): string {
  const text = reply.trim();
  const fenced = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return (fenced ? fenced[1]! : text).trim();
}
