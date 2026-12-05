// Skills: instructions the owner keeps for a kind of work, given to sessions.
// They go into the session's prompt, as words, so every CLI can follow them
// and no device needs anything installed: when the session starts (after its
// prompt, before a task's instructions), or as a prompt of their own later.
// A skill can have a version written for one CLI, which that CLI's sessions get
// in place of the one for any CLI.
import type { ProviderName, Skill, SkillCli } from '../../shared/protocol/index.ts';
import { skillText } from '../../shared/protocol/index.ts';

/** A skill's instructions; more is for a file in the repository, not a prompt. */
export const MAX_SKILL_CHARS = 30_000;
/** Skills one session is given at once. */
export const MAX_SKILLS = 12;

/** The names the owner knows the CLIs by. */
export const SKILL_CLI_NAMES: Record<SkillCli, string> = { claude: 'Claude', codex: 'Codex', grok: 'Grok', agy: 'Antigravity', hermes: 'Hermes' };

/**
 * A skill as written for Claude Code (SKILL.md) starts with a header between two `---` lines
 * naming it and saying when to use it. Pasted in, those fill the name and description.
 */
export function readSkillFile(text: string): { name?: string; description?: string; body: string } {
  const header = text.match(/^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!header) return { body: text };
  const field = (key: string) => {
    const m = header[1]!.match(new RegExp(`^${key}[ \\t]*:[ \\t]*(.*)$`, 'im'));
    // A folded value (description: >) runs on in the indented lines after it.
    let value = m?.[1]?.trim() ?? '';
    if (m && /^[>|][-+]?$/.test(value)) {
      const rest = header[1]!.slice(m.index! + m[0].length).split(/\r?\n/).slice(1);
      const end = rest.findIndex(l => l.trim() && !/^\s/.test(l));
      value = (end === -1 ? rest : rest.slice(0, end)).map(l => l.trim()).filter(Boolean).join(' ');
    }
    return value.replace(/^(["'])(.*)\1$/, '$2').trim() || undefined;
  };
  return { name: field('name'), description: field('description'), body: text.slice(header[0].length) };
}

/** Which of the skills have nothing for a session of this CLI. */
export function skillsWithout(skills: Skill[], provider: ProviderName): Skill[] {
  return skills.filter(s => !skillText(s, provider));
}

function one(skill: Skill, provider: ProviderName): string {
  return [`### Skill: ${skill.name}`, skill.description ? `Use it for: ${skill.description}` : '', skillText(skill, provider) ?? ''].filter(Boolean).join('\n\n');
}

/** The skills section added to the first prompt of a session of this CLI. */
export function skillsSection(skills: Skill[], provider: ProviderName): string {
  if (!skills.length) return '';
  return [
    `## Skills\nThe owner gives you ${skills.length === 1 ? 'this skill' : 'these skills'} for this session: their own instructions for this kind of work. ` +
      'Whenever the work is what a skill is for, follow it; where it and the task disagree, the task wins.',
    ...skills.map(s => one(s, provider)),
  ].join('\n\n');
}

/** A session's prompt with its skills (as written for its CLI) after what it is asked to do. */
export function withSkills(prompt: string | undefined, skills: Skill[], provider: ProviderName): string | undefined {
  const section = skillsSection(skills, provider);
  if (!section) return prompt;
  return prompt?.trim() ? `${prompt.trimEnd()}\n\n${section}` : section;
}

/** What a running session of this CLI is told when the owner gives it skills, or takes them away. */
export function skillsMessage(added: Skill[], removed: Skill[], provider: ProviderName): string {
  return [
    added.length
      ? `The owner gives you ${added.length === 1 ? 'a skill' : 'skills'} for the rest of this session. Whenever the work is what a skill is for, follow it. ` +
        'Nothing else changes: carry on with what you were doing.'
      : '',
    ...added.map(s => one(s, provider)),
    removed.length ? `The owner takes away ${removed.length === 1 ? 'the skill' : 'the skills'} ${removed.map(s => `"${s.name}"`).join(', ')}: do not follow ${removed.length === 1 ? 'it' : 'them'} any more.` : '',
  ].filter(Boolean).join('\n\n');
}

/** How the manager's AI writes a skill from what the owner says it is for. */
export const SKILL_SYSTEM = `You write skills for AI coding agents (Claude Code, Codex and the like). A skill is a short set of instructions an agent follows whenever it does a certain kind of work.
Write the skill's instructions in Markdown, from what the owner says it is for (and from their draft, when there is one, which you improve and keep the intent of).
- Start straight with the instructions: no title, no preamble, no closing remarks.
- Be concrete: steps in order, the commands to run, what to check, what never to do. Use headings and lists where they help.
- Only what the owner said or what follows clearly from it: do not invent project names, paths or commands. Where something must be filled in, write <like this>.
- Keep it short: what an agent needs, nothing more. At most about 400 words.`;

export function skillDraftPrompt(fields: { name: string; description: string; body: string; cli?: SkillCli }): string {
  return [
    `Name of the skill: ${fields.name || '(not given)'}`,
    `What it is for: ${fields.description || '(not given)'}`,
    fields.cli ? `This version is for ${SKILL_CLI_NAMES[fields.cli]} sessions only: write it for that CLI, with what it has of its own where that matters.` : '',
    fields.body.trim() ? `The owner's draft:\n${fields.body.trim()}` : '',
    'Write the instructions.',
  ].filter(Boolean).join('\n\n');
}

/** The model's answer as instructions: without a fence around all of it. */
export function readSkillDraft(reply: string): string {
  const text = reply.trim();
  const fenced = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return (fenced ? fenced[1]! : text).trim();
}
