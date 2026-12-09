// Models and efforts: what each AI CLI lists on its devices, what a session runs with, and the
// words for them. Pure.
import type { CliInfo, DeviceView, ModelOption, ProviderName, SessionInfo } from '../../../src/shared/protocol/index.ts';

export const aiNames: Partial<Record<ProviderName, string>> = { claude: 'Claude', codex: 'Codex', grok: 'Grok', hermes: 'Hermes', agy: 'Antigravity' };
export const isAi = (provider: string): boolean => provider in aiNames;

const effortNames: Record<string, string> = {
  none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra',
};
export const effortName = (e: string): string => effortNames[e] ?? e;

/**
 * The model and effort it runs with ("claude-opus-5-5, extra high effort"): what its conversation
 * last noted, else what it was given, else its CLI's own settings on its device.
 */
export function modelText(s: SessionInfo, cli?: CliInfo): string {
  const model = s.ran?.model ?? s.model ?? cli?.defaultModel;
  const effort = s.ran?.effort ?? s.effort ?? cli?.defaultEffort;
  return [model, effort ? `${effortName(effort).toLowerCase()} effort` : ''].filter(Boolean).join(', ');
}

export interface Offer {
  models: ModelOption[];
  efforts: string[];
  defaultModel?: string;
  /** Some device there can choose. */
  can: boolean;
  /** Devices whose app is too old to choose. */
  cannot: DeviceView[];
  /** Devices that have the CLI. */
  devices: DeviceView[];
}

/** What a CLI offers on these devices: each model once, with the efforts it takes on any of them. */
export function offered(devices: readonly DeviceView[], provider: ProviderName): Offer {
  const having = devices.filter(d => d.clis.some(c => c.provider === provider));
  const clis = having.filter(d => d.chooseModel).map(d => d.clis.find(c => c.provider === provider)!);
  const models = new Map<string, ModelOption>();
  for (const c of clis) {
    for (const m of c.models ?? []) {
      const had = models.get(m.id);
      models.set(m.id, !had ? { ...m }
        : { ...had, efforts: had.efforts || m.efforts ? [...new Set([...(had.efforts ?? []), ...(m.efforts ?? [])])] : undefined });
    }
  }
  const defaults = [...new Set(clis.map(c => c.defaultModel).filter((m): m is string => !!m))];
  return {
    models: [...models.values()],
    efforts: [...new Set(clis.flatMap(c => c.efforts ?? []))],
    defaultModel: defaults.length === 1 ? defaults[0] : undefined,
    can: clis.length > 0,
    cannot: having.filter(d => !d.chooseModel),
    devices: having,
  };
}

/** The efforts a model takes (the CLI's for all of them where the model does not say). */
export function effortsFor(offer: Offer, model: string): string[] {
  const m = offer.models.find(x => x.id === (model || offer.defaultModel));
  return m?.efforts ?? offer.efforts;
}

/**
 * Why a device's Claude sessions cannot have Remote Control (its app or its Claude needs an update),
 * or undefined when they can.
 */
export function remoteBlocked(d: DeviceView | undefined): string | undefined {
  if (!d?.clis.some(c => c.provider === 'claude')) return 'Claude is not on that computer.';
  if (!d.remoteControl) return `The app on ${d.name} needs an update before its sessions can have Remote Control.`;
  if (d.clis.find(c => c.provider === 'claude')?.health?.remoteControl === false) return `Claude Code on ${d.name} is too old for Remote Control: update it there.`;
  return undefined;
}
