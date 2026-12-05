// Skills on a running session (its ⋯ menu): one added is told to it now, in a prompt of its own, and
// it carries on with what it was doing; one taken off is told to it too. Each change is sent as it
// is made.
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { h } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { sessionName } from '../logic/sessions.ts';
import { adoptSession, sessionById } from '../app/state.ts';
import { hint, lazy, makeDialog } from '../ui/dialog.ts';
import type { SkillPick } from '../ui/skillpick.ts';
import { skillPicker } from '../ui/skillpick.ts';
import { openSkills } from './skills.ts';

let sessionId = '';

const parts = lazy(() => {
  const what = hint();
  let pick: SkillPick | null = null;
  const dialog = makeDialog({ id: 'session-skills-dialog', title: 'Skills' }, what);
  pick = skillPicker(next => void change(next), { cli: () => sessionById(sessionId)?.provider, label: 'Give it a skill' });
  dialog.body.append(pick.element);
  const library = h('button', { type: 'button', className: 'subtle', textContent: 'Skills…', title: 'Write and change skills' });
  library.addEventListener('click', () => { dialog.close(); void openSkills(); });
  dialog.extra.append(library);
  return { dialog, what, pick };
});

async function change(next: string[]): Promise<void> {
  const p = parts();
  const s = sessionById(sessionId);
  if (!s) return;
  const had = s.skills ?? [];
  const add = next.filter(id => !had.includes(id));
  const remove = had.filter(id => !next.includes(id));
  p.dialog.error();
  try {
    const now = await api<SessionInfo>('POST', path`/api/sessions/${s.id}/skills`, { add, remove });
    adoptSession(now);
    p.pick.set(now.skills ?? []);
  } catch (e) {
    p.dialog.error((e as Error).message);
    p.pick.set(had);
  }
}

export function openSessionSkills(s: SessionInfo): void {
  const p = parts();
  sessionId = s.id;
  p.dialog.heading.textContent = `Skills of ${sessionName(s)}`;
  p.what.textContent = 'A skill added here is sent to it now, in a prompt of its own, and it carries on with what it was doing. ' +
    (s.status === 'running' ? '' : 'It is not running: it is resumed to be told. ') + 'One taken off is told to it the same way.';
  p.pick.set(s.skills ?? []);
  p.dialog.open();
}
