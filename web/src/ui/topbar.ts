// The top bar: what is running and who needs you, the views, and the buttons. On one line always:
// where its buttons do not all fit, the ones used least go into ⋯ one by one, then the name goes.
// On a phone only Needs you, ⋯ and New session stay; the views are in ⋯ too. How many sessions
// wait for the owner is also on the browser tab's title and the installed app's icon.
import { $, setText, show } from '../lib/dom.ts';
import { foldTopbar } from '../logic/fold.ts';
import { clisButtonTitle, clisNeedingAttention } from '../logic/clis.ts';
import { needsText } from '../logic/sessions.ts';
import { app, narrow, needingYou } from '../app/state.ts';
import type { MenuItem } from './menu.ts';
import { asItem, openMenu } from './menu.ts';
import { overseerDevice } from '../dialogs/overseer.ts';

const bar = $('topbar');
const FOLDABLE = ['overseer-open', 'skills-open', 'models-open', 'clis-open', 'access-open', 'ask-open'];
let badgeShown = -1;
let foldKey = '';

const gapOf = () => parseFloat(getComputedStyle(bar).columnGap) || 0;
const outer = (el: HTMLElement) => (el.hidden ? 0 : el.getBoundingClientRect().width + gapOf());

/** Measured with every button shown, then folded as the room allows. */
export function fitTopbar(): void {
  for (const id of FOLDABLE) $(id).classList.remove('folded');
  bar.classList.remove('no-brand');
  const more = $('more-open');
  if (narrow.matches) {
    for (const id of FOLDABLE) $(id).classList.add('folded');
    show(more, true);
    return;
  }
  show(more, false);
  const style = getComputedStyle(bar);
  const available = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const buttons = FOLDABLE.map(id => $(id)).filter(b => !b.hidden).map(b => ({ id: b.id, width: outer(b), order: Number(b.dataset.fold) || 0 }));
  const fixed = outer($('side-toggle')) + outer($('views')) + outer($('new-session')) + outer($('needs-chip')) + 120 + gapOf();
  show(more, true);
  const moreWidth = outer(more);
  show(more, false);
  const folding = foldTopbar({ available, fixed, brand: outer($('brand')), more: moreWidth, buttons });
  for (const id of folding.folded) $(id).classList.add('folded');
  show(more, folding.folded.length > 0);
  bar.classList.toggle('no-brand', folding.hideBrand);
}

export function renderTopbar(): void {
  const devices = app.state.devices;
  const online = new Set(devices.filter(d => d.connected).map(d => d.id));
  const running = app.state.sessions.filter(s => s.status === 'running' && online.has(s.deviceId)).length;
  const asking = needingYou().length;
  setText($('summary'), !app.connected && app.loaded ? 'Reconnecting to the manager…' : !app.loaded ? 'Connecting…'
    : `${running} running${asking ? ` · ${needsText(asking)}` : ''} · ${online.size} of ${devices.length} devices connected`);
  // On the app's icon, where it is installed as one: how many sessions wait for an answer.
  if (asking !== badgeShown) {
    badgeShown = asking;
    try { void (asking ? navigator.setAppBadge?.(asking) : navigator.clearAppBadge?.())?.catch(() => {}); } catch { /* not offered here */ }
  }
  const chip = $<HTMLAnchorElement>('needs-chip');
  show(chip, asking > 0);
  setText(chip, needsText(asking));
  chip.title = asking === 1 ? 'Open the session that waits for your answer' : 'The sessions that wait for your answer, at the top of the list';
  show($('overseer-open'), !!overseerDevice());
  const clis = clisNeedingAttention(devices, app.state.published);
  show($('clis-count'), clis > 0);
  setText($('clis-count'), String(clis));
  $('clis-open').title = clisButtonTitle(clis);
  show($('more-count'), clis > 0);
  setText($('more-count'), String(clis));
  $<HTMLButtonElement>('ask-open').title = app.state.assistant?.available ? 'Ask a question about your sessions or one of them' : 'Questions about your sessions: the manager has no AI set up';
  const key = [narrow.matches, $('overseer-open').hidden, clis, asking > 0].join('|');
  if (key !== foldKey) {
    foldKey = key;
    fitTopbar();
  }
}

let width = 0;
new ResizeObserver(([entry]) => {
  const now = Math.round(entry?.contentRect.width ?? 0);
  if (now === width) return;
  width = now;
  fitTopbar();
}).observe(bar);
narrow.addEventListener('change', fitTopbar);

/** ⋯: the buttons folded away, and on a phone the views. */
export function moreMenu(goView: (view: string) => void): void {
  const folded = FOLDABLE.map(id => $<HTMLButtonElement>(id)).filter(b => b.classList.contains('folded'));
  const clis = $('clis-count');
  const items: (MenuItem | null)[] = folded.map(b => asItem(b, b.id === 'clis-open'
    ? { label: 'CLIs', hint: clis.hidden ? 'Versions and sign-ins on each computer' : `${clis.textContent} need${clis.textContent === '1' ? 's' : ''} attention` }
    : b.id === 'ask-open' ? { label: 'Ask about the sessions' } : b.id === 'skills-open' ? { hint: 'Coming soon' } : {}));
  if (narrow.matches) {
    for (const [view, label] of [['repos', 'Repos'], ['work', 'Companies'], ['artifacts', 'Artifacts'], ['explorer', 'Explorer']] as const) {
      if (app.view !== view) items.push({ label, act: () => goView(view) });
    }
    if (app.view !== 'sessions') items.unshift({ label: 'Sessions', act: () => goView('sessions') });
  }
  openMenu('More', items);
}
