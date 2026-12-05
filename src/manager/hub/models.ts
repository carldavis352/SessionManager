// The model and effort each AI CLI starts with (the owner's choice under Models), and the ones a
// session gets: as asked, else the owner's choice where its device's CLI offers it.
import type { DeviceInfo, ModelChoice, ProviderName, StartRequest } from '../../shared/protocol/index.ts';
import { effortPattern, isTerminal, modelPattern, providerNames } from '../../shared/protocol/index.ts';
import type { HubContext } from './context.ts';
import { HubError } from './errors.ts';
import type { StateParts } from './state.ts';

/** A model and an effort as asked (empty for the CLI's own), each a word a CLI is given as it is. */
export function modelWords(value: unknown): ModelChoice {
  if (!value || typeof value !== 'object') throw new HubError('A model and effort are given as { model, effort }');
  const word = (v: unknown, pattern: RegExp, what: string) => {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v !== 'string' || !pattern.test(v)) throw new HubError(`"${String(v).slice(0, 40)}" is not ${what}`);
    return v;
  };
  const { model, effort } = value as Record<string, unknown>;
  const m = word(model, modelPattern, 'a model name');
  const e = word(effort, effortPattern, 'an effort level');
  return { ...(m ? { model: m } : {}), ...(e ? { effort: e } : {}) };
}

export class Models {
  private ctx: HubContext;
  private parts: StateParts;

  constructor(ctx: HubContext, parts: StateParts) {
    this.ctx = ctx;
    this.parts = parts;
  }

  defaults(): Partial<Record<ProviderName, ModelChoice>> {
    return this.parts.modelDefaults();
  }

  /** `{ claude: { model, effort }, … }`: the CLIs named get these (empty or null: the CLI's own); the others keep theirs. */
  setDefaults(body: unknown): Partial<Record<ProviderName, ModelChoice>> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HubError('Give a model and effort for each CLI');
    const next = this.defaults();
    for (const [provider, value] of Object.entries(body)) {
      if (!providerNames.includes(provider as ProviderName) || isTerminal(provider as ProviderName)) throw new HubError(`${provider.slice(0, 40)} is not an AI CLI`);
      const choice = value === null ? {} : modelWords(value);
      if (choice.model || choice.effort) next[provider as ProviderName] = choice;
      else delete next[provider as ProviderName];
    }
    this.ctx.store.settings.set('models', Object.keys(next).length ? JSON.stringify(next) : undefined);
    this.ctx.changes.part('models');
    return next;
  }

  /**
   * The model and effort a session starts with: each as asked when asked for ('' asks for the CLI's
   * own); otherwise the owner's choice for its CLI, where this device's CLI has it (another computer
   * can have an older CLI that does not).
   */
  for(request: StartRequest, device: DeviceInfo | undefined): ModelChoice {
    const asked = modelWords({ model: request.model, effort: request.effort });
    if (isTerminal(request.provider)) {
      if (asked.model || asked.effort) throw new HubError('A terminal has no model or effort.');
      return {};
    }
    if (!device?.chooseModel) {
      if (asked.model || asked.effort) {
        throw new HubError(`The app on ${device?.name ?? 'that device'} is too old to choose a model or effort. Update it there, or leave them as the CLI's own.`, 409);
      }
      return {};
    }
    const cli = device.clis.find(c => c.provider === request.provider);
    const own = this.defaults()[request.provider] ?? {};
    const given = (v: unknown) => v !== undefined && v !== null;
    const model = given(request.model) ? asked.model : own.model && cli?.models?.some(m => m.id === own.model) ? own.model : undefined;
    const efforts = cli?.models?.find(m => m.id === (model ?? cli.defaultModel))?.efforts ?? cli?.efforts ?? [];
    const effort = given(request.effort) ? asked.effort : own.effort && efforts.includes(own.effort) ? own.effort : undefined;
    return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  }
}
