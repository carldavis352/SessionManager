// The overseer: an AI session on the manager's own machine, in a folder set up with the session
// tools, that can see every device and session, start and prompt sessions and move work. Shown
// where the manager has one set up. Those already going are opened rather than started again.
import type { ProviderName, SessionInfo } from '../../../src/shared/protocol/index.ts';
import { h, show } from '../lib/dom.ts';
import { api } from '../lib/api.ts';
import { offered } from '../logic/models.ts';
import { sessionName } from '../logic/sessions.ts';
import { adoptSession, app, deviceById, status } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { field, hint, lazy, makeDialog } from '../ui/dialog.ts';
import type { ModelPick } from '../ui/modelpick.ts';
import { fillChoice, modelRow } from '../ui/modelpick.ts';
import { proposedSize } from '../ui/terminal.ts';
import { skillPicker } from '../ui/skillpick.ts';
import { work } from '../app/work.ts';

const brainNames: Partial<Record<ProviderName, string>> = { claude: 'Claude', codex: 'ChatGPT (Codex)', grok: 'Grok' };
const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, '').replace(/\\/g, '/') === b.replace(/[\\/]+$/, '').replace(/\\/g, '/');
let choice: ModelPick | null = null;

export const overseerDevice = () => (app.state.overseer ? deviceById(app.state.overseer.deviceId) : undefined);

const parts = lazy(() => {
  const what = hint();
  const running = h('ul', { className: 'overseers' });
  const brain = h('select', { required: true });
  const models = modelRow();
  const name = h('input', { maxLength: 100, autocomplete: 'off', placeholder: 'Otherwise it is named after what it is asked first' });
  const prompt = h('textarea', { rows: 4, placeholder: 'e.g. What is each computer working on? Run the tests for example-project on the laptop and tell me the result.' });
  const dialog = makeDialog({
    id: 'overseer-dialog', title: 'Overseer', submit: 'Start',
    onSubmit: async () => {
      const overseer = app.state.overseer;
      if (!overseer) return;
      const session = await api<SessionInfo>('POST', '/api/sessions', {
        deviceId: overseer.deviceId, provider: brain.value, cwd: overseer.folder,
        prompt: prompt.value.trim() || undefined, name: name.value.trim() || undefined, ...(choice?.get() ?? {}), ...proposedSize(),
      });
      adoptSession(session);
      nav.openSession(session.id);
    },
  }, what, running, field('Brain', brain), models.row, field('Name (optional)', name), field('What should it do? (optional)', prompt));
  // The skills it always has: given whenever it starts, and one added now is told to it where it runs.
  const skillsHint = hint('Skills it always has: given whenever it starts; one added is told to it now if it is running.');
  const skills = skillPicker(async next => {
    dialog.error();
    try {
      await api('PUT', '/api/overseer/skills', { skills: next });
    } catch (e) {
      dialog.error((e as Error).message);
      skills.set(work.now.overseerSkills);
    }
  }, { label: 'Give the overseer a skill' });
  dialog.body.append(h('div', { className: 'skills-row' }, h('span', { className: 'field-name', textContent: 'Skills it always has' }), skills.element, skillsHint));
  brain.addEventListener('change', fillModels);
  return { dialog, what, running, brain, models, name, prompt, skills };
});

function fillModels(): void {
  const p = parts();
  const device = overseerDevice();
  const provider = p.brain.value as ProviderName;
  choice = null;
  show(p.models.row, !!device && !!provider);
  if (device && provider) choice = fillChoice(p.models.models, p.models.efforts, offered([device], provider), app.state.models?.[provider] ?? {});
}

export function openOverseer(): void {
  const device = overseerDevice();
  const overseer = app.state.overseer;
  if (!device || !overseer) return;
  const p = parts();
  p.what.textContent = `An AI session on ${device.name} that can see every device and session here, start and prompt sessions, and move work ` +
    `between devices. It works from the instructions in ${overseer.folder}. You can watch and stop it like any session.`;
  const going = app.state.sessions.filter(s => s.deviceId === device.id && !s.external && samePath(s.cwd, overseer.folder));
  p.running.replaceChildren(...going.map(s => h('li', {},
    h('span', { textContent: `${brainNames[s.provider] ?? s.provider}: ${sessionName(s)} (${status(s)[1].toLowerCase()})` }),
    h('button', { type: 'button', textContent: 'Open', on: { click: () => { p.dialog.close(); nav.openSession(s.id); } } }))));
  p.brain.replaceChildren(...device.clis.filter(c => brainNames[c.provider]).map(c => h('option', { value: c.provider, textContent: brainNames[c.provider]! })));
  fillModels();
  p.name.value = '';
  p.prompt.value = '';
  p.skills.set(work.now.overseerSkills);
  p.dialog.open();
  if (p.dialog.submit) p.dialog.submit.disabled = !device.connected || !p.brain.options.length;
  if (!device.connected) p.dialog.error(`${device.name} is offline.`);
}
