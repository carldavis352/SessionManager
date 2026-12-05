// A model list and an effort list for an AI CLI, from what it offers on its devices: the first of
// each is the CLI's own default; the efforts follow the model chosen.
import type { ModelChoice } from '../../../src/shared/protocol/index.ts';
import { h } from '../lib/dom.ts';
import type { Offer } from '../logic/models.ts';
import { effortName, effortsFor } from '../logic/models.ts';

export interface ModelPick {
  get(): ModelChoice;
}

const option = (value: string, text: string) => h('option', { value, textContent: text });

/** Fills the two lists, set to `chosen` where it is offered. `usual` names the first choice instead. */
export function fillChoice(models: HTMLSelectElement, efforts: HTMLSelectElement, offer: Offer, chosen: ModelChoice = {}, usual?: string): ModelPick {
  const first = (own: string) => option('', usual ?? (offer.can ? own : 'Its default (the app there needs an update to choose)'));
  models.replaceChildren(first(offer.defaultModel ? `Its default (${offer.defaultModel})` : 'Its default'),
    ...offer.models.map(m => option(m.id, m.name ?? m.id)));
  models.value = offer.models.some(m => m.id === chosen.model) ? chosen.model! : '';
  models.disabled = !offer.can || !offer.models.length;
  const fillEfforts = (wanted: string | undefined) => {
    const list = effortsFor(offer, models.value);
    efforts.replaceChildren(first('Its default'), ...list.map(e => option(e, effortName(e))));
    efforts.value = wanted && list.includes(wanted) ? wanted : '';
    efforts.disabled = !offer.can || !list.length;
  };
  fillEfforts(chosen.effort);
  // Another model may not take the effort chosen; it stays where it does.
  models.onchange = () => fillEfforts(efforts.value);
  return { get: () => ({ model: models.value, effort: efforts.value }) };
}

/** The two lists side by side, labelled. */
export function modelRow(): { row: HTMLDivElement; models: HTMLSelectElement; efforts: HTMLSelectElement } {
  const models = h('select', { attrs: { 'aria-label': 'Model' } });
  const efforts = h('select', { attrs: { 'aria-label': 'Effort' } });
  const row = h('div', { className: 'model-row' }, h('label', {}, 'Model', models), h('label', {}, 'Effort', efforts));
  return { row, models, efforts };
}
