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

/** What goes before a tool's prompt that a CLI would otherwise take as more than words. */
export const PROMPT_LINE = 'Prompt:';

/**
 * A tool's prompt (anything but the owner typing on the page) as it goes to a CLI: one starting
 * with "!" (a shell command), "#" (Claude Code's memory) or a slash command other than those in
 * TOOL_COMMANDS gets a neutral first line, so the CLI reads it as words.
 */
export function toolPromptText(text: string): string {
  const start = text.trimStart();
  const risky = start.startsWith('!') || start.startsWith('#') || (start.startsWith('/') && !TOOL_COMMANDS.includes(start.split(/\s/, 1)[0]!));
  return risky ? `${PROMPT_LINE}\n${text}` : text;
}
