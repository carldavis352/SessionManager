// Role on a session (its Role button): give it one of the owner's roles, which tells it the role's
// instructions now, gives it the role's skills, and gives it the role's session tools. Or forget
// the role it has (what it was given stays).
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { accessSummary, sentence } from '../logic/access.ts';
import { sessionName } from '../logic/sessions.ts';
import { adoptSession, sessionById } from '../app/state.ts';
import { loadRoles, roleName } from '../app/roles.ts';
import { work } from '../app/work.ts';
import { skillName } from '../ui/skillpick.ts';
import { check, field, hint, lazy, makeDialog } from '../ui/dialog.ts';
import { showNotice } from '../ui/composer.ts';
import { openRoles } from './roles.ts';

let sessionId = '';
let roles: Awaited<ReturnType<typeof loadRoles>> = [];

const companyName = (id: string) => work.now.companies.find(c => c.id === id)?.name ?? 'a deleted company';

const parts = lazy(() => {
  const about = hint();
  const select = h('select', { attrs: { 'aria-label': 'Role' } });
  const what = hint();
  const restart = check('Restart it now so it has the session tools at once');
  const forget = h('button', { type: 'button', className: 'danger', textContent: 'Forget the role' });
  const library = h('button', { type: 'button', className: 'subtle', textContent: 'Roles…', title: 'Write and change roles' });
  const dialog = makeDialog({ id: 'session-role-dialog', title: 'Role', submit: 'Give the role', onSubmit: () => send(select.value || null) },
    about, field('Role', select), what, restart.label);
  dialog.extra.append(library, forget);
  select.addEventListener('change', render);
  forget.addEventListener('click', async () => {
    dialog.error();
    try { await send(null); dialog.close(); } catch (e) { dialog.error((e as Error).message); }
  });
  library.addEventListener('click', () => { dialog.close(); void openRoles(); });
  return { dialog, about, select, what, restart, forget };
});

function render(): void {
  const p = parts();
  const s = sessionById(sessionId);
  const role = roles.find(r => r.id === p.select.value);
  p.what.textContent = !role ? 'Choose a role to give.' : [
    sentence(role.description),
    role.skills.length ? `Skills: ${role.skills.map(skillName).join(', ')}.` : '',
    role.tools ? `Session tools: ${accessSummary(role.tools, companyName)}.` : 'No session tools.',
  ].filter(Boolean).join(' ');
  show(p.restart.label, !!role?.tools && s?.status === 'running');
  if (p.dialog.submit) p.dialog.submit.disabled = !role;
}

async function send(roleId: string | null): Promise<void> {
  const p = parts();
  const s = sessionById(sessionId);
  if (!s) return;
  const role = roles.find(r => r.id === roleId);
  const restart = !!role?.tools && s.status === 'running' && p.restart.box.checked;
  adoptSession(await api<SessionInfo>('PUT', path`/api/sessions/${s.id}/role`, { roleId, restart }));
  showNotice(role ? `Given the role ${role.name}${role.tools ? (restart ? ', with the session tools: it was started again.' : ': it gets the session tools when it is next restarted or resumed.') : '.'}`
    : 'The role is forgotten. What it was given (its skills and session tools) stays; take the tools back under Session tools.');
}

export async function openSessionRole(s: SessionInfo): Promise<void> {
  const p = parts();
  sessionId = s.id;
  p.dialog.heading.textContent = `Role of ${sessionName(s)}`;
  p.about.textContent = 'A role is told to the session now, in a prompt of its own, and it carries on with what it was doing. ' +
    (s.status === 'running' ? '' : 'It is not running: it is resumed to be told. ');
  p.forget.hidden = !s.role;
  p.dialog.open();
  try {
    roles = await loadRoles(true);
  } catch (e) {
    p.dialog.error((e as Error).message);
    roles = [];
  }
  p.select.replaceChildren(h('option', { value: '', textContent: roles.length ? 'Choose a role…' : 'No roles yet (write them under Roles)' }),
    ...roles.map(r => h('option', { value: r.id, textContent: r.name, title: r.description })));
  p.select.value = s.role && roles.some(r => r.id === s.role) ? s.role : '';
  p.restart.box.checked = true;
  if (s.role) p.about.textContent += `It has the role ${roleName(s.role)}.`;
  render();
}
