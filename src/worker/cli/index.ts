// Every CLI the worker can run, by name.
import type { ProviderName } from '../../shared/protocol/index.ts';
import { agy } from './agy.ts';
import { claude } from './claude.ts';
import { codex } from './codex.ts';
import { grok } from './grok.ts';
import { hermes } from './hermes.ts';
import { powershell, tmux } from './terminals.ts';
import type { Provider } from './types.ts';

export const providers: Record<ProviderName, Provider> = { claude, codex, grok, hermes, agy, tmux, powershell };
export type { Provider } from './types.ts';
