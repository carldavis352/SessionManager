// A skill's or a role's instructions written by the AI from what the owner says it is for. Only a draft: it is
// shown for the owner to read and change, and saved only when they save it.
import type { SkillCli } from '../../shared/protocol/index.ts';
import { MAX_SKILL_CHARS, SKILL_CLI_NAMES, SKILL_SYSTEM, readSkillDraft } from '../text/skilltext.ts';
import { ROLE_SYSTEM } from '../text/roletext.ts';
import { MAX_ROLE_INSTRUCTIONS } from '../../shared/protocol/index.ts';
import type { AssistantBackend } from './assistant.ts';
import { Prompt, answerText } from './prompt.ts';

export interface SkillFields {
  name: string;
  description: string;
  body: string;
  /** The version being written, when it is one CLI's. */
  cli?: SkillCli;
}

export async function draftSkill(backend: AssistantBackend, fields: SkillFields): Promise<{ body: string }> {
  const request = new Prompt()
    .say('Write the skill\'s instructions from what is in the blocks below.')
    .say(fields.cli ? `This version is for ${SKILL_CLI_NAMES[fields.cli]} sessions only: write it for that CLI, with what it has of its own where that matters.` : '')
    .data('skill-name', fields.name, 200)
    .data('skill-purpose', fields.description, 2_000)
    .data('owner-draft', fields.body, MAX_SKILL_CHARS)
    .say('Now write the instructions.')
    .build(SKILL_SYSTEM);
  const body = readSkillDraft(answerText(await backend.complete({ ...request, effort: 'medium' }), MAX_SKILL_CHARS));
  if (!body) throw new Error('The AI wrote no instructions. Try again.');
  return { body };
}

export interface RoleFields {
  name: string;
  description: string;
  instructions: string;
}

/** A role's instructions written (or improved) by the AI from its name and what it is for. Only a draft. */
export async function draftRole(backend: AssistantBackend, fields: RoleFields): Promise<{ instructions: string }> {
  const request = new Prompt()
    .say('Write the role\'s instructions from what is in the blocks below.')
    .data('role-name', fields.name, 200)
    .data('role-purpose', fields.description, 2_000)
    .data('owner-draft', fields.instructions, MAX_ROLE_INSTRUCTIONS)
    .say('Now write the instructions.')
    .build(ROLE_SYSTEM);
  const instructions = readSkillDraft(answerText(await backend.complete({ ...request, effort: 'medium' }), MAX_ROLE_INSTRUCTIONS));
  if (!instructions) throw new Error('The AI wrote no instructions. Try again.');
  return { instructions };
}
