// Access: who can get in. The owner's password (the sign-in form asks for it once it is set; the
// dashboard token still works there, for when it is forgotten), the AI apps connected to the session
// tools, each with a token of its own made here, the sessions given the session tools, the browsers
// signed in, and each computer's own worker token. A token is shown once, when it is made, with what
// to paste into each app, and is forgotten when the dialog closes; after that only its name is
// listed, and taking it back shuts that app out at once.
import type { AccessToken } from '../../../src/shared/protocol/index.ts';
import { api, path } from '../lib/api.ts';
import { copyButton } from '../lib/copy.ts';
import { h } from '../lib/dom.ts';
import { ago, sessionName } from '../logic/sessions.ts';
import { app, onChange, sessionById } from '../app/state.ts';
import { pendingRow } from '../ui/pending.ts';
import { field, hint, lazy, makeDialog, sureButton } from '../ui/dialog.ts';
import type { PairingPart } from './pairing.ts';
import { pairingPart } from './pairing.ts';
import { remotePart } from './remote.ts';

/** What GET /api/access answers. */
interface AccessData {
  password: boolean;
  passwordMin: number;
  tokens: AccessToken[];
  /** This browser's sign-in. */
  current?: string;
  /** Each computer's worker token: when it was made and last used, never the token. */
  computers: { deviceId: string; name: string; createdAt: string; lastUsedAt?: string }[];
  /** What AI apps and sessions' tools changed lately, newest first. */
  changes: { at: string; actor: string; method: string; path: string }[];
}

const DEFAULT_REPO = '~/session-manager';
/** How many of the recent changes are listed. */
const CHANGES_SHOWN = 20;

let data: AccessData | null = null;
/** The token just made, while the dialog is open: it is never shown again. */
let made: { token: string; info: AccessToken } | null = null;
let repoPath = DEFAULT_REPO;

const none = (text: string) => h('li', { className: 'hint', textContent: text });

const parts = lazy(() => {
  const passwordState = hint();
  const currentBox = h('input', { type: 'password', autocomplete: 'current-password' });
  const currentLabel = field('Current password', currentBox);
  const newBox = h('input', { type: 'password', autocomplete: 'new-password' });
  const setButton = h('button', { type: 'button', textContent: 'Set password' });
  const passwordDone = hint();
  passwordDone.hidden = true;
  const nameBox = h('input', { maxLength: 40, autocomplete: 'off', placeholder: 'Its name, e.g. Claude Desktop on laptop', attrs: { 'aria-label': 'Its name' } });
  const createButton = h('button', { type: 'button', textContent: 'Make token' });
  const madeBox = h('div', { className: 'ac-made', hidden: true });
  const ais = h('ul', { className: 'ac-list' });
  const sessions = h('ul', { className: 'ac-list' });
  const browsers = h('ul', { className: 'ac-list' });
  const computers = h('ul', { className: 'ac-list' });
  const pending = h('ul', { className: 'ac-list' });
  const changes = h('ul', { className: 'ac-changes' });
  const changesBox = h('details', { className: 'ac-recent' }, h('summary', { textContent: 'Recent changes by AI apps and session tools' }), changes);
  const signOut = h('button', { type: 'button', textContent: 'Sign out here', hidden: true });
  const pairing = pairingPart(message => dialog.error(message));
  const remote = remotePart(message => dialog.error(message));

  const dialog = makeDialog({ id: 'access-dialog', title: 'Access' },
    h('section', { className: 'ac-part' },
      h('h3', { textContent: 'Password' }), passwordState, currentLabel, field('New password', newBox),
      h('div', { className: 'ac-actions' }, setButton), passwordDone),
    h('section', { className: 'ac-part' },
      h('h3', { textContent: 'AI apps' }),
      hint('A token for the session tools in an AI app that starts them on its computer: Claude Desktop, Claude Code, Codex, Cursor and others. Each app gets its own, which you can take back here. It can do everything the dashboard can, except change your password or these tokens.'),
      h('div', { className: 'ac-make' }, nameBox, createButton), madeBox, ais),
    h('section', { className: 'ac-part' },
      h('h3', { textContent: 'Sessions given the session tools' }),
      h('p', { className: 'hint' }, 'No session the app starts has the session tools unless you give them to it, with ', h('b', { textContent: 'Session tools' }),
        ' on its page (Claude and Codex). With them it can start, prompt and stop sessions on all your computers and keep tasks, as the overseer does. Each has a token of its own, which its computer\'s app keeps for it; taking it back here or on its page stops it at once. A computer whose worker.json has ',
        h('code', { textContent: '"sessionTools": false' }), ' cannot give them to any session.'),
      sessions),
    h('section', { className: 'ac-part' }, h('h3', { textContent: 'Browsers signed in' }), browsers),
    h('section', { className: 'ac-part' },
      h('h3', { textContent: 'Computers' }),
      hint('Each computer\'s app connects with a token of its own, made when it joined. Add one with a pairing code, good once for 15 minutes. Taking a token back cuts that computer off at once: it has to join again.'),
      pairing.element, computers),
    remote.element,
    h('section', { className: 'ac-part' }, changesBox));
  dialog.extra.append(signOut);

  setButton.addEventListener('click', async () => {
    dialog.error();
    passwordDone.hidden = true;
    try {
      await api('PUT', '/api/access/password', { ...(data?.password ? { current: currentBox.value } : {}), password: newBox.value });
      currentBox.value = '';
      newBox.value = '';
      passwordDone.textContent = 'Saved. Sign in with it from now on.';
      passwordDone.hidden = false;
      await load();
    } catch (e) {
      dialog.error((e as Error).message);
    }
  });

  createButton.addEventListener('click', async () => {
    dialog.error();
    try {
      made = await api<{ token: string; info: AccessToken }>('POST', '/api/access/tokens', { name: nameBox.value });
      nameBox.value = '';
      await load();
    } catch (e) {
      dialog.error((e as Error).message);
    }
  });

  // A real form, so the browser follows the manager's answer (which clears the sign-in cookie).
  signOut.addEventListener('click', () => {
    const form = h('form', { method: 'post', action: '/logout', hidden: true });
    document.body.append(form);
    form.submit();
  });

  // Enter in a box does what its button does, rather than close the dialog (the dialog sends 'enter').
  for (const [box, button] of [[currentBox, setButton], [newBox, setButton], [nameBox, createButton]] as const) {
    box.addEventListener('enter', () => button.click());
  }
  // The token goes when the dialog closes.
  dialog.dialog.addEventListener('close', forget);
  dialog.dialog.addEventListener('close', pairing.forget);
  dialog.dialog.addEventListener('close', remote.forget);

  return { dialog, passwordState, currentLabel, setButton, passwordDone, madeBox, ais, sessions, browsers, computers, pending, changes, changesBox, signOut, pairing, remote };
});

/** Drops the token just made: from memory and from the page. */
function forget(): void {
  made = null;
  const { madeBox } = parts();
  madeBox.replaceChildren();
  madeBox.hidden = true;
}

async function load(): Promise<void> {
  const { dialog } = parts();
  try {
    data = await api<AccessData>('GET', '/api/access');
    dialog.error();
    void parts().remote.load(data.tokens);
  } catch (e) {
    dialog.error(`Could not read them: ${(e as Error).message}`);
  }
  render();
}

/** Runs an action of a row's button, showing what went wrong. */
async function act(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (e) {
    parts().dialog.error((e as Error).message);
  }
}

function tokenRow(t: AccessToken, now: number): HTMLLIElement {
  const here = t.id === data?.current;
  const used = t.lastUsedAt ? `last used ${ago(t.lastUsedAt, now)}` : 'not used yet';
  const [label, sure] = t.kind === 'browser' ? ['Sign out', 'Sign it out?'] : ['Take back', 'Take it back?'];
  // A session's: by its name now, with who it acts as.
  const session = t.kind === 'session' ? sessionById(t.sessionId) : undefined;
  const name = session ? `${sessionName(session)} (${t.name})` : t.name;
  const when = t.kind === 'browser' ? `Signed in ${ago(t.createdAt, now)}, ${used}`
    : t.kind === 'session' ? `Given ${ago(t.createdAt, now)}, ${used}` : `Made ${ago(t.createdAt, now)}, ${used}`;
  return h('li', { className: 'ac-row' },
    h('div', { className: 'ac-what' },
      h('span', { className: 'ac-name', textContent: here ? `${name} (this one)` : name }),
      h('span', { className: 'hint', textContent: when })),
    sureButton(label, sure, () => act(async () => {
      await api('DELETE', path`/api/access/tokens/${t.id}`);
      if (here) { location.href = '/'; return; }
      if (made?.info.id === t.id) forget();
      await load();
    })));
}

function computerRow(c: AccessData['computers'][number], now: number, repair: PairingPart['repair']): HTMLLIElement {
  const again = h('button', { type: 'button', className: 'subtle', textContent: 'Re-pair', title: 'A pairing code for this computer only, for when its token was lost or taken back' });
  again.addEventListener('click', () => void repair(c.deviceId, c.name));
  const used = c.lastUsedAt ? `last connected ${ago(c.lastUsedAt, now)}` : 'not connected since';
  return h('li', { className: 'ac-row' },
    h('div', { className: 'ac-what' },
      h('span', { className: 'ac-name', textContent: c.name }),
      h('span', { className: 'hint', textContent: `Joined ${ago(c.createdAt, now)}, ${used}` })),
    again,
    sureButton('Take back', 'Take it back? It has to join again', () => act(async () => {
      await api('DELETE', path`/api/access/computers/${c.deviceId}`);
      await load();
    })));
}

/** The path of the session tools in that computer's copy of this repository. */
function toolsPath(): string {
  const windows = /^[A-Za-z]:|\\/.test(repoPath);
  const root = repoPath.trim().replace(/[\\/]+$/, '') || DEFAULT_REPO;
  return windows ? `${root}\\src\\mcp\\main.ts` : `${root}/src/mcp/main.ts`;
}

/** What to paste into each app, with this manager's address and the token filled in. */
function setups(token: string): [name: string, how: string, text: string][] {
  const url = location.origin;
  const main = toolsPath();
  const arg = /\s/.test(main) ? `"${main}"` : main;
  // A TOML literal string keeps backslashes as they are; one with a quote in it needs the escaped kind.
  const tomlPath = main.includes('\'') ? JSON.stringify(main) : `'${main}'`;
  return [
    ['Claude Desktop', 'Settings > Developer > Edit Config, then add the "sessions" entry under "mcpServers" in claude_desktop_config.json. Quit Claude Desktop from its tray icon and open it again.',
      JSON.stringify({ mcpServers: { sessions: { command: 'node', args: [main], env: { SM_URL: url, SM_TOKEN: token } } } }, null, 2)],
    ['Claude Code', 'Run this in a terminal on that computer. New sessions have the tools (/mcp lists them).',
      `claude mcp add sessions --scope user --env SM_URL=${url} --env SM_TOKEN=${token} -- node ${arg}`],
    ['Codex', 'Add this to ~/.codex/config.toml (on Windows, %USERPROFILE%\\.codex\\config.toml).',
      `[mcp_servers.sessions]\ncommand = "node"\nargs = [${tomlPath}]\nenv = { SM_URL = "${url}", SM_TOKEN = "${token}" }`],
  ];
}

function madePanel(m: { token: string; info: AccessToken }): HTMLElement[] {
  const repo = h('input', { value: repoPath, autocomplete: 'off', spellcheck: false });
  const guides = h('div', { className: 'ac-setups' });
  const showSetups = () => guides.replaceChildren(...setups(m.token).map(([name, how, text], i) =>
    h('details', { open: i === 0 },
      h('summary', { textContent: name }),
      hint(how),
      h('div', { className: 'ac-copyable' }, h('pre', { className: 'ac-code', textContent: text }), copyButton(() => text, 'Copy', undefined, '')))));
  repo.addEventListener('input', () => { repoPath = repo.value; showSetups(); });
  showSetups();
  const done = h('button', { type: 'button', textContent: 'Done' });
  done.addEventListener('click', forget);
  return [
    hint(`Copy it now: it is not shown again. ${m.info.name} can use it until you take it back.`, 'hint attention'),
    h('div', { className: 'ac-copyable' }, h('code', { className: 'ac-code', textContent: m.token }), copyButton(() => m.token, 'Copy', undefined, '')),
    field('Where this repository is on that computer: its full path (it needs Node.js 24; Claude Desktop and Codex do not expand ~)', repo),
    guides,
    h('div', { className: 'ac-actions' }, done),
  ];
}

function render(): void {
  if (!data) return;
  const p = parts();
  const now = Date.now();
  p.passwordState.textContent = data.password
    ? 'Set. The sign-in page asks for it. The dashboard token (in manager.json on the manager\'s machine) still signs in too, for when the password is forgotten.'
    : `Not set: the sign-in page asks for the dashboard token. Set a password (at least ${data.passwordMin} characters) to sign in with that instead.`;
  p.currentLabel.hidden = !data.password;
  p.setButton.textContent = data.password ? 'Change password' : 'Set password';
  // The panel is built once per token, so the repository path being typed is not lost on a reload.
  if (made && p.madeBox.dataset.token !== made.info.id) {
    p.madeBox.dataset.token = made.info.id;
    p.madeBox.replaceChildren(...madePanel(made));
  }
  if (!made) { p.madeBox.replaceChildren(); delete p.madeBox.dataset.token; }
  p.madeBox.hidden = !made;
  const ais = data.tokens.filter(t => t.kind === 'ai');
  const browsers = data.tokens.filter(t => t.kind === 'browser');
  const sessions = data.tokens.filter(t => t.kind === 'session').sort((a, b) => a.name.localeCompare(b.name));
  p.ais.replaceChildren(...(ais.length ? ais.map(t => tokenRow(t, now)) : [none('None yet.')]));
  p.sessions.replaceChildren(...(sessions.length ? sessions.map(t => tokenRow(t, now)) : [none('None.')]));
  p.browsers.replaceChildren(...(browsers.length ? browsers.map(t => tokenRow(t, now)) : [none('None.')]));
  p.computers.replaceChildren(...(data.computers.length ? data.computers.map(c => computerRow(c, now, p.pairing.repair)) : [none('None has joined yet.')]));
  const changes = data.changes.slice(0, CHANGES_SHOWN);
  p.changes.replaceChildren(...(changes.length ? changes.map(c => h('li', {},
    h('span', { className: 'ac-when', textContent: ago(c.at, now), title: new Date(c.at).toLocaleString() }), ' ',
    h('span', { className: 'ac-actor', textContent: c.actor }), ' ',
    h('code', { className: 'ac-call', textContent: `${c.method} ${c.path}` })))
    : [none('None lately.')]));
  p.signOut.hidden = !data.current;
  renderPending();
}

/** The computers waiting to join, as the manager says now (they come and go while it is open). */
function renderPending(): void {
  const p = parts();
  p.pending.replaceChildren(...(app.state.pendingDevices ?? []).map(d => pendingRow(d, error => {
    p.dialog.error(error);
    if (!error) void load();
  })));
}

onChange(changed => {
  if (!data || !parts().dialog.dialog.open || !(changed.all || changed.parts.has('pendingDevices') || changed.parts.has('devices'))) return;
  renderPending();
});

/** Opens Access and reads what is there now. */
export function openAccess(): void {
  const p = parts();
  forget();
  p.passwordDone.hidden = true;
  p.dialog.open();
  render();
  void load();
}
