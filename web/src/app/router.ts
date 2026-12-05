// Addresses: every place in the app has one, so it survives a reload and can be kept or opened in
// another tab.
//   /sessions/<session>[/chat|/summary|/docs|/terminal]   /artifacts[?session=…]   /explorer[?device=…&path=…]
//   /companies[/<company>[/<project>]][?task=…]   /repos[?device=…&repo=…]
//   /access   /clis   (those dialogs, over the sessions)
import type { Tab, View } from './state.ts';
import { app } from './state.ts';

export interface Place {
  view: View;
  session?: string;
  tab?: Tab;
  params: URLSearchParams;
  dialog?: 'access' | 'clis';
}

/** Where an address leads. */
export function parsePlace(pathname: string, search: string): Place {
  let parts: string[] = [];
  try { parts = pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { /* not an address of ours */ }
  const [name, ...rest] = parts;
  const params = new URLSearchParams(search);
  switch (name) {
    case 'repos': return { view: 'repos', params };
    case 'companies': case 'work': {
      // The company and project are parts of the path; the view reads them with the rest.
      if (rest[0]) params.set('company', rest[0]);
      if (rest[1]) params.set('project', rest[1]);
      return { view: 'work', params };
    }
    case 'artifacts': return { view: 'artifacts', params };
    case 'explorer': return { view: 'explorer', params };
    case 'access': return { view: 'sessions', params, dialog: 'access' };
    case 'clis': return { view: 'sessions', params, dialog: 'clis' };
    default: {
      const tab = rest[1] === 'chat' || rest[1] === 'terminal' || rest[1] === 'summary' || rest[1] === 'docs' ? rest[1] : undefined;
      return { view: 'sessions', session: rest[0], tab, params };
    }
  }
}

/** The address of the Sessions view as it is now; the tab a session opens on anyway goes unsaid. */
export function sessionsAddress(defaultTab: Tab): string {
  if (!app.selected) return '/sessions';
  return `/sessions/${encodeURIComponent(app.selected)}${app.tab === defaultTab ? '' : `/${app.tab}`}`;
}

let shownAt = location.pathname + location.search;
let pending = false;
let pushNext = false;

/** Puts `address()` in the address bar (a new step in the history with `step`), and the title on the tab. */
export function updateAddress(address: () => string, title: () => string, step: boolean): void {
  pushNext ||= step;
  if (pending) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    const next = address();
    if (next !== shownAt) {
      shownAt = next;
      if (pushNext) history.pushState(null, '', next);
      else history.replaceState(null, '', next);
    }
    pushNext = false;
    document.title = title();
  });
}

/** The browser went Back or Forward: the address now shown is the one in the bar. */
export const arrived = (): void => { shownAt = location.pathname + location.search; };
