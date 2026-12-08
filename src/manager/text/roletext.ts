// What a session is told when it is given a role: the owner's instructions for how it works.
import type { Role } from '../../shared/protocol/index.ts';

/** "Your role from now on: <name>" and its instructions; nothing for a role without instructions. */
export function roleText(role: Pick<Role, 'name' | 'instructions'>): string {
  const instructions = role.instructions.trim();
  return instructions ? `Your role from now on: ${role.name}\n\n${instructions}` : '';
}
