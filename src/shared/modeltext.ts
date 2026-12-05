// How a session's model and effort are named for people, the same on the server and in pages.
import type { CliInfo, ProviderName, SessionInfo } from './protocol/index.ts';

export const aiNames: Partial<Record<ProviderName, string>> = { claude: 'Claude', codex: 'Codex', grok: 'Grok', hermes: 'Hermes', agy: 'Antigravity' };

const effortNames: Record<string, string> = {
  none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra',
};
export const effortName = (effort: string): string => effortNames[effort] ?? effort;

/**
 * The model and effort it runs with ("claude-opus-5-5, extra high effort"): what its conversation
 * last noted, else what it was given, else its CLI's own settings on its device. What none of them
 * says is left out: "default" tells the owner nothing.
 */
export function modelText(s: Pick<SessionInfo, 'ran' | 'model' | 'effort'>, cli?: Pick<CliInfo, 'defaultModel' | 'defaultEffort'>): string {
  const model = s.ran?.model ?? s.model ?? cli?.defaultModel;
  const effort = s.ran?.effort ?? s.effort ?? cli?.defaultEffort;
  return [model, effort ? `${effortName(effort).toLowerCase()} effort` : ''].filter(Boolean).join(', ');
}
