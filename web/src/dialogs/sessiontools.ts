// A session's session tools: what they are, and what they reach. Opened from its Session tools
// button or the line under its name. Not given yet: choose and give (restarting it, or from its next
// start). Given: change what they reach (takes effect at once; the list of tools it sees updates at
// its next start) or take them back.
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { h } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { sessionName } from '../logic/sessions.ts';
import { adoptSession, deviceOf, sessionById } from '../app/state.ts';
import { hint, lazy, makeDialog } from '../ui/dialog.ts';
import { accessPicker } from '../ui/accesspick.ts';
import { showNotice } from '../ui/composer.ts';

let sessionId = '';

const parts = lazy(() => {
  const intro = hint();
  const note = hint();
  const pick = accessPicker({ computer: () => deviceOf(sessionById(sessionId))?.name });
  const dialog = makeDialog({ id: 'session-tools-dialog', title: 'Session tools', submit: 'Give them', onSubmit: () => { const s = sessionById(sessionId); return send(true, s?.status === 'running' && !s.tools); } },
    intro, pick.element, note);
  const later = h('button', { type: 'button', textContent: 'Give from its next start', title: 'It keeps running as it is, and gets them when it is next restarted or resumed.' });
  const takeBack = h('button', { type: 'button', className: 'danger', textContent: 'Take them back', title: 'Its token for the session tools stops working at once.' });
  later.addEventListener('click', () => void run(() => send(true, false)));
  takeBack.addEventListener('click', () => void run(() => send(false, false)));
  dialog.extra.append(later, takeBack);
  return { dialog, intro, note, pick, later, takeBack };
});

async function run(go: () => Promise<boolean | void>): Promise<void> {
  const p = parts();
  p.dialog.error();
  try {
    if ((await go()) !== false) p.dialog.close();
  } catch (e) {
    p.dialog.error((e as Error).message);
  }
}

async function send(on: boolean, restart: boolean): Promise<boolean | void> {
  const p = parts();
  const s = sessionById(sessionId);
  if (!s) return;
  if (on) {
    const problem = p.pick.problem();
    if (problem) throw new Error(problem);
  }
  const given = !!s.tools;
  const answer = await api<SessionInfo>('PUT', path`/api/sessions/${s.id}/tools`, on ? { on, restart, access: p.pick.get() } : { on });
  adoptSession(on ? { ...answer, tools: true } : answer);
  showNotice(!on ? 'Taken back: its token for the session tools no longer works.'
    : given ? 'Saved: it reaches this at once; the list of tools it sees updates when it is next restarted or resumed.'
      : restart ? 'Given: it was started again with the session tools.' : 'Given: it gets the session tools when it is next restarted or resumed.');
}

export function openSessionTools(s: SessionInfo): void {
  const p = parts();
  sessionId = s.id;
  const running = s.status === 'running';
  p.dialog.heading.textContent = `Session tools of ${sessionName(s)}`;
  p.intro.textContent = 'Session tools let this session use the dashboard\'s own tools: look at your computers and sessions, start and prompt other sessions, and keep tasks, without asking you each time. Choose what it may reach.';
  p.pick.set(s.tools ? s.toolAccess : undefined);
  const given = !!s.tools;
  if (p.dialog.submit) p.dialog.submit.textContent = given ? 'Save' : running ? 'Give and restart it' : 'Give them';
  p.later.hidden = given || !running;
  p.takeBack.hidden = !given;
  p.note.textContent = given ? 'Changes to what it reaches work at once. The list of tools it sees updates the next time it is restarted or resumed.'
    : running ? 'Give and restart it starts its CLI again on the same conversation; what it is doing now is cut off.' : 'It is not running: it gets them when you resume it.';
  p.dialog.open();
}
