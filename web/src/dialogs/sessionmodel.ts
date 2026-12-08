// Model on a session (its Model button): the model and effort it goes on with. A running session is
// started again on its own conversation with them; a stopped one is resumed with them. Without a
// choice here it goes on with what it last ran with (/model or /effort in its terminal count too).
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { h } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { modelText, offered } from '../logic/models.ts';
import { sessionName } from '../logic/sessions.ts';
import { adoptSession, deviceOf, sessionById } from '../app/state.ts';
import type { ModelPick } from '../ui/modelpick.ts';
import { fillChoice, modelRow } from '../ui/modelpick.ts';
import { hint, lazy, makeDialog } from '../ui/dialog.ts';

let sessionId = '';
let pick: ModelPick | undefined;

const parts = lazy(() => {
  const about = hint();
  const { row, models, efforts } = modelRow();
  const note = hint();
  const dialog = makeDialog({ id: 'session-model-dialog', title: 'Model', submit: 'Restart with it', onSubmit: send }, about, row, note);
  return { dialog, about, models, efforts, note };
});

async function send(): Promise<void> {
  const s = sessionById(sessionId);
  if (!s || !pick) return;
  const choice = pick.get();
  const running = s.status === 'running';
  const now = await api<SessionInfo | undefined>('POST', path`/api/sessions/${s.id}/${running ? 'restart' : 'resume'}`, { model: choice.model ?? '', effort: choice.effort ?? '' });
  if (now) adoptSession(now);
}

/** Opens it for a session: its device's models for its CLI, set to what it runs with now. */
export function openSessionModel(s: SessionInfo): void {
  sessionId = s.id;
  const p = parts();
  const device = deviceOf(s);
  const offer = offered(device ? [device] : [], s.provider);
  const now = { model: s.ran?.model ?? s.model, effort: s.ran?.effort ?? s.effort };
  pick = fillChoice(p.models, p.efforts, offer, now);
  // What it runs with now, when its device's list does not name it: kept as it is unless changed here.
  const keep = (select: HTMLSelectElement, value: string | undefined) => {
    if (!value || select.value === value) return;
    if (![...select.options].some(o => o.value === value)) select.append(h('option', { value, textContent: `${value} (now)` }));
    select.value = value;
  };
  keep(p.models, now.model);
  p.models.onchange?.(new Event('change'));
  keep(p.efforts, now.effort);
  const cli = device?.clis.find(c => c.provider === s.provider);
  p.about.textContent = `${sessionName(s)} runs with ${modelText(s, cli) || 'its CLI\'s own default'}. Changing it in its terminal (/model, /effort) is noticed too.`;
  const running = s.status === 'running';
  p.note.textContent = running
    ? 'Its CLI starts again on the same conversation with these: what it is doing now is cut off.'
    : 'It is resumed on the same conversation with these.';
  if (p.dialog.submit) p.dialog.submit.textContent = running ? 'Restart with it' : 'Resume with it';
  p.dialog.error();
  p.dialog.open();
}
