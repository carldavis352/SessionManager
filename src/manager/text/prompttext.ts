// What a prompt may hold, checked by the manager before it goes to a worker (the worker checks the
// same again: src/worker/sessions/prompt.ts). Text only: a prompt can never act as keys.

/**
 * A prompt as it may be typed: line breaks become \n, tabs stay; every other control character
 * (Enter's \r, ESC and so every escape sequence, the end of a bracketed paste, DEL, C1) is taken out.
 */
export function promptText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/** The slash commands a tool may send: ones that only tidy, show or switch, never run anything. */
export const TOOL_COMMANDS: readonly string[] = ['/compact', '/clear', '/cost', '/status', '/context', '/model'];

/**
 * Why a tool (anything but the owner typing on the page) may not send this, or undefined: it may not
 * start with "!" (a shell command), "#" (Claude Code's memory) or a slash command not in TOOL_COMMANDS.
 */
export function toolPromptProblem(text: string): string | undefined {
  const start = text.trimStart();
  if (start.startsWith('!')) return 'A prompt from a tool cannot start with "!": the CLI would run it as a command.';
  if (start.startsWith('#')) return 'A prompt from a tool cannot start with "#": Claude Code would keep it in its memory.';
  if (start.startsWith('/') && !TOOL_COMMANDS.includes(start.split(/\s/, 1)[0]!)) {
    return `A prompt from a tool may only use these commands: ${TOOL_COMMANDS.join(' ')}.`;
  }
  return undefined;
}
