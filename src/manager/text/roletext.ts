// What a session is told when it is given a role: the owner's instructions for how it works.
import type { Role } from '../../shared/protocol/index.ts';

/** "Your role from now on: <name>" and its instructions; nothing for a role without instructions. */
export function roleText(role: Pick<Role, 'name' | 'instructions'>): string {
  const instructions = role.instructions.trim();
  return instructions ? `Your role from now on: ${role.name}\n\n${instructions}` : '';
}

/** How the manager's AI writes a role's instructions from what the owner says it is for. */
export const ROLE_SYSTEM = `You write roles for AI coding agents (Claude Code, Codex and the like). A role is the standing instructions an agent works by for a whole session: what its job is, how it goes about it, what it hands on and to whom, and what it never does.
Write the role's instructions in Markdown, from its name and what the owner says it is for (and from their draft, when there is one, which you improve and keep the intent of).
- Write to the agent, in the second person ("You lead…"). Start straight with the instructions: no title, no preamble, no closing remarks.
- Say what it is responsible for, how it works step by step, how it checks its work, when it asks the owner, and what is not its job.
- Where the role works with other sessions or tasks (through its session tools), say how: what it starts, what it asks of them, how it reviews what comes back.
- Only what the owner said or what follows clearly from it: do not invent project names, paths or commands. Where something must be filled in, write <like this>.
- Keep it short: what an agent needs, nothing more. At most about 400 words.`;
