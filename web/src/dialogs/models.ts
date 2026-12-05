// Models: the model and effort each AI CLI starts with. Each CLI lists the models it has on its
// device (the worker reads the CLI's own list); the owner chooses one per CLI here, which every
// session the app starts gets unless it is given others (New session and Overseer can choose for
// the one session).
import type { AssistantInfo, ModelChoice, ProviderName } from '../../../src/shared/protocol/index.ts';
import { api } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { aiNames, offered } from '../logic/models.ts';
import { assistantText } from '../logic/ask.ts';
import { readerText } from '../logic/readers.ts';
import { app, pageChanged } from '../app/state.ts';
import type { ModelPick } from '../ui/modelpick.ts';
import { fillChoice, modelRow } from '../ui/modelpick.ts';
import { check, hint, lazy, makeDialog } from '../ui/dialog.ts';

/** The CLI each list is for, and how to read what was chosen. */
let rows: { provider: ProviderName; choice: ModelPick }[] = [];

const parts = lazy(() => {
  const list = h('div', { className: 'model-list' });
  const ai = hint();
  const auto = check('Summarize sessions on their own, once they have gone quiet', false);
  const prune = check('Replace the messages a summary covers by the summary (saves space; the full conversation stays on the computer)', false);
  const dialog = makeDialog({
    id: 'models-dialog', title: 'Models', submit: 'Save',
    onSubmit: async () => {
      const body = Object.fromEntries(rows.map(r => [r.provider, r.choice.get()]));
      app.state.models = await api<Partial<Record<ProviderName, ModelChoice>>>('PUT', '/api/models', body);
      pageChanged('models');
    },
  },
  hint('The model and effort each AI starts with, unless you choose others when you start a session. Sessions the overseer starts get them too. A computer whose CLI does not have the model chosen starts it as that CLI is set there.'),
  list,
  h('div', { className: 'model-cli' }, h('span', { className: 'field-name', textContent: "The manager's own AI" }), ai, auto.label, prune.label));
  // Each choice is saved as soon as it is made. Both start off: nothing is sent to a model behind the owner's back.
  for (const [pick, key] of [[auto, 'autoSummaries'], [prune, 'pruneSummarized']] as const) {
    pick.box.addEventListener('change', async () => {
      try {
        app.state.assistant = await api<AssistantInfo>('PUT', '/api/assistant', { [key]: pick.box.checked });
        pageChanged('assistant');
        dialog.error();
      } catch (e) {
        pick.box.checked = !pick.box.checked;
        dialog.error((e as Error).message);
      }
    });
  }
  return { dialog, list, ai, auto, prune };
});

const names = (list: readonly { name: string }[]): string => list.map(d => d.name).join(', ');

/** What to say under a CLI's lists: where it is, and why a choice might not be there. */
function whereText(provider: ProviderName): string {
  const offer = offered(app.state.devices, provider);
  const saved = app.state.models?.[provider];
  const one = offer.cannot.length === 1;
  return [
    `On ${names(offer.devices)}.`,
    !offer.can ? 'The app on those computers needs an update before a model can be chosen.'
      : offer.cannot.length ? `${names(offer.cannot)} need${one ? 's' : ''} an update of the app first, and start${one ? 's' : ''} it as it is set there.`
      : !offer.models.length ? 'It lists no models here, so only its effort can be chosen.' : '',
    provider === 'agy' && !saved?.model && offer.models.some(m => m.id === 'gemini-4-argon') ? 'With no model chosen it starts with Gemini 4 Argon.' : '',
    provider === 'agy' ? readerText(app.state.readers?.agy) : '',
  ].filter(Boolean).join(' ');
}

/** Opens Models with the owner's choice for each AI CLI that some device has. */
export function openModels(): void {
  const { dialog, list, ai, auto, prune } = parts();
  const a = app.state.assistant;
  auto.box.checked = !!a?.autoSummaries;
  prune.box.checked = !!a?.pruneSummarized;
  auto.box.disabled = prune.box.disabled = !a?.available;
  // Summaries, questions and drafts: which AI is behind them (chosen in manager.json, not here).
  ai.textContent = `${app.state.assistant?.available ? 'Used for summaries, questions and drafts: ' : 'Summaries, questions and drafts are off. '}${assistantText(app.state.assistant)}.`;
  const devices = app.state.devices;
  const saved = app.state.models ?? {};
  const providers = (Object.keys(aiNames) as ProviderName[]).filter(p => devices.some(d => d.clis.some(c => c.provider === p)));
  const shown: HTMLElement[] = [];
  rows = providers.map(provider => {
    const name = aiNames[provider] ?? provider;
    const { row, models, efforts } = modelRow();
    models.setAttribute('aria-label', `${name} model`);
    efforts.setAttribute('aria-label', `${name} effort`);
    const choice = fillChoice(models, efforts, offered(devices, provider), saved[provider]);
    shown.push(h('div', { className: 'model-cli' },
      h('span', { className: 'field-name', textContent: name }),
      row,
      hint(whereText(provider))));
    return { provider, choice };
  });
  list.replaceChildren(...(shown.length ? shown : [hint('No computer with an AI CLI has connected yet.')]));
  if (dialog.submit) dialog.submit.disabled = !rows.length;
  dialog.open();
}
