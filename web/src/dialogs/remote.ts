// Access → Remote AI connections (experimental): whether remote access is on and its address, the
// approval window (only while it is open may an app ask for a connection), the requests waiting for
// approval (each with the code its page shows), the connections cloud AI apps were given (each can be taken back at once), the apps registered, which
// AI app tokens may also be used remotely (for apps that cannot sign in with OAuth) and with what,
// adding an app by hand (when apps may not register themselves), and the log of remote calls.
import type { AccessToken, RemoteRequestInfo, RemoteScope, RemoteView } from '../../../src/shared/protocol/index.ts';
import { REMOTE_SCOPE_WORDS } from '../../../src/shared/protocol/index.ts';
import { api, path } from '../lib/api.ts';
import { copyButton } from '../lib/copy.ts';
import { h } from '../lib/dom.ts';
import { ago } from '../logic/sessions.ts';
import { check, field, hint, sureButton } from '../ui/dialog.ts';

/** What an AI app token may do remotely, from least to most. */
const LEVELS: [label: string, scopes: RemoteScope[]][] = [
  ['Not remotely', []],
  ['Remotely: read', ['sessions:read']],
  ['Remotely: read and control sessions', ['sessions:read', 'sessions:control']],
  ['Remotely: read, control sessions and write tasks', ['sessions:read', 'sessions:control', 'tasks:write']],
];
const CALLS_SHOWN = 30;
/** How often it reads again while a window is open or a request waits. */
const POLL_MS = 3_000;

export interface RemotePart {
  element: HTMLElement;
  /** Reads it again; `tokens`: the AI app tokens Access lists. */
  load(tokens: AccessToken[]): Promise<void>;
  /** Drops a secret just shown. */
  forget(): void;
}

const none = (text: string) => h('li', { className: 'hint', textContent: text });
const sameScopes = (a: RemoteScope[], b: RemoteScope[]) => a.length === b.length && a.every(s => b.includes(s));

export function remotePart(error: (message?: string) => void): RemotePart {
  const status = hint();
  const appBox = h('input', { maxLength: 60, autocomplete: 'off', placeholder: 'The app you are adding (optional), e.g. Claude', attrs: { 'aria-label': 'App expected' } });
  const callbackBox = h('input', { autocomplete: 'off', spellcheck: false, placeholder: 'Its exact callback address, only for an app not listed above', attrs: { 'aria-label': 'Callback address' } });
  const openButton = h('button', { type: 'button', textContent: 'Allow a new connection for 10 minutes' });
  const closeButton = h('button', { type: 'button', className: 'subtle', textContent: 'Close the window' });
  const windowState = hint();
  const opener = h('div', { className: 'ac-part' }, field('App', appBox), field('Callback address', callbackBox), h('div', { className: 'ac-actions' }, openButton));
  const requests = h('ul', { className: 'ac-list' });
  const callbacks = hint();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const address = h('div', { className: 'ac-copyable', hidden: true });
  const grants = h('ul', { className: 'ac-list' });
  const clients = h('ul', { className: 'ac-list' });
  const tokens = h('ul', { className: 'ac-list' });
  const calls = h('ul', { className: 'ac-changes' });
  const nameBox = h('input', { maxLength: 60, autocomplete: 'off', placeholder: 'Its name, e.g. ChatGPT', attrs: { 'aria-label': 'App name' } });
  const redirectBox = h('input', { autocomplete: 'off', spellcheck: false, placeholder: 'Its redirect URI, e.g. https://chatgpt.com/connector_platform_oauth_redirect', attrs: { 'aria-label': 'Redirect URI' } });
  const secretCheck = check('It keeps a client secret');
  const addButton = h('button', { type: 'button', textContent: 'Add app' });
  const added = h('div', { className: 'ac-made', hidden: true });
  const addBox = h('details', { className: 'ac-recent' }, h('summary', { textContent: 'Add an app by hand' }),
    hint('For an app that cannot register itself, or when self-registration is off. Give its client ID (and secret) to the app.'),
    field('Name', nameBox), field('Redirect URI', redirectBox), secretCheck.label, h('div', { className: 'ac-actions' }, addButton));
  let aiTokens: AccessToken[] = [];

  const element = h('section', { className: 'ac-part' },
    h('h3', { textContent: 'Remote AI connections (experimental)' }),
    hint('Cloud AI apps (a Claude custom connector, a ChatGPT connector) reaching the session tools over the internet. Off unless you turn it on on the manager with session-manager remote enable; see docs/remote-access.md. It never reaches terminals, keys, the password or tokens.'),
    status, address, callbacks,
    h('h3', { textContent: 'Allow a new connection' }),
    hint('An app can register and ask for a connection only while you allow one here. Then add the connector in the app: its page shows a code; approve the request below with the same code.'),
    opener, windowState, h('div', { className: 'ac-actions' }, closeButton), requests,
    h('h3', { textContent: 'Connections' }), grants,
    h('h3', { textContent: 'Apps registered' }), clients, addBox, added,
    h('h3', { textContent: 'AI app tokens allowed remotely' }),
    hint('For apps that cannot sign in with OAuth: an AI app token made above, sent as a bearer token. Off unless you choose here.'), tokens,
    h('details', { className: 'ac-recent' }, h('summary', { textContent: 'Recent remote calls' }), calls));

  const act = async (action: () => Promise<unknown>) => {
    try {
      await action();
      await load(aiTokens);
    } catch (e) {
      error((e as Error).message);
    }
  };

  openButton.addEventListener('click', () => void act(() => api('POST', '/api/remote/window', { app: appBox.value, redirectUri: callbackBox.value })));
  closeButton.addEventListener('click', () => void act(() => api('DELETE', '/api/remote/window')));

  addButton.addEventListener('click', () => void act(async () => {
    const made = await api<{ client: { id: string; name: string }; secret?: string }>('POST', '/api/remote/clients',
      { name: nameBox.value, redirectUri: redirectBox.value, confidential: secretCheck.box.checked });
    nameBox.value = '';
    redirectBox.value = '';
    const rows: [string, string][] = [['Client ID', made.client.id], ...(made.secret ? [['Client secret', made.secret] as [string, string]] : [])];
    added.replaceChildren(
      hint(`${made.client.name} is added. Copy these into the app now: the secret is not shown again.`, 'hint attention'),
      ...rows.map(([label, value]) => h('div', { className: 'ac-copyable' }, h('span', { textContent: label }), h('code', { className: 'ac-code', textContent: value }), copyButton(() => value, 'Copy', undefined, ''))));
    added.hidden = false;
  }));

  /** A request waiting: what it asks, the code to compare, and the owner's answer. */
  function requestRow(r: RemoteRequestInfo, now: number): HTMLLIElement {
    const boxes = r.offered.map(s => check(`${s}: ${REMOTE_SCOPE_WORDS[s]}`, r.ticked.includes(s)));
    const approve = h('button', { type: 'button', textContent: 'Approve' });
    approve.addEventListener('click', () => void act(() => api('POST', path`/api/remote/requests/${r.id}/approve`, { scopes: r.offered.filter((_, i) => boxes[i]!.box.checked) })));
    const deny = h('button', { type: 'button', className: 'subtle', textContent: 'Deny' });
    deny.addEventListener('click', () => void act(() => api('POST', path`/api/remote/requests/${r.id}/deny`, {})));
    return h('li', { className: 'ac-row pending' },
      h('div', { className: 'ac-what' },
        h('span', { className: 'ac-name', textContent: `${r.clientName}: code ${r.code}` }),
        h('span', { className: 'hint', textContent: `Sends you back to ${r.redirectUri}; asked from ${r.address} ${ago(r.createdAt, now)}. Approve only if its page shows the code ${r.code}.` }),
        ...boxes.map(b => b.label)),
      approve, deny);
  }

  function render(view: RemoteView): void {
    const now = Date.now();
    status.textContent = view.problem ? `On in manager.json, but not running: ${view.problem}`
      : view.enabled ? `On. Apps ${view.registration ? 'may register themselves while you allow a connection' : 'are added by you'}.`
        : 'Off. Connections below stay listed and can be taken back; none works until it is on.';
    callbacks.textContent = `Apps may be sent back only to: ${view.allowedRedirectUris.join(', ') || 'none'}.`;
    opener.hidden = !!view.window || !view.enabled || !!view.problem;
    closeButton.hidden = !view.window;
    windowState.textContent = view.window ? `Open until ${new Date(view.window.expiresAt).toLocaleTimeString()}${view.window.app ? `, for ${view.window.app}` : ''}${view.window.redirectUri ? `, also allowing ${view.window.redirectUri}` : ''}.` : '';
    windowState.hidden = !view.window;
    requests.replaceChildren(...view.requests.map(r => requestRow(r, now)));
    clearTimeout(timer);
    if (view.window || view.requests.length) {
      timer = setTimeout(() => { if (element.closest('dialog')?.open) void load(aiTokens); }, POLL_MS);
    }
    address.hidden = !view.mcpUrl;
    if (view.mcpUrl) address.replaceChildren(h('code', { className: 'ac-code', textContent: view.mcpUrl }), copyButton(() => view.mcpUrl!, 'Copy', undefined, ''));
    grants.replaceChildren(...(view.grants.length ? view.grants.map(g => h('li', { className: 'ac-row' },
      h('div', { className: 'ac-what' },
        h('span', { className: 'ac-name', textContent: `${g.clientName} → ${g.redirectHost}` }),
        h('span', { className: 'hint', textContent: `${g.scopes.join(', ')}; approved ${ago(g.createdAt, now)}, ${g.lastUsedAt ? `last used ${ago(g.lastUsedAt, now)}` : 'not used yet'}` })),
      sureButton('Take back', 'Take it back? It stops at once', () => act(() => api('DELETE', path`/api/remote/grants/${g.id}`)))))
      : [none('None.')]));
    clients.replaceChildren(...(view.clients.length ? view.clients.map(c => h('li', { className: 'ac-row' },
      h('div', { className: 'ac-what' },
        h('span', { className: 'ac-name', textContent: c.name }),
        h('span', { className: 'hint', textContent: `${c.registeredBy === 'owner' ? 'Added by you' : 'Registered itself'} ${ago(c.createdAt, now)}; goes back to ${c.redirectHosts.join(', ')}` })),
      sureButton('Remove', 'Remove it and its connections?', () => act(() => api('DELETE', path`/api/remote/clients/${c.id}`)))))
      : [none('None.')]));
    const allowed = new Map(view.tokens.map(t => [t.tokenId, t.scopes]));
    tokens.replaceChildren(...(aiTokens.length ? aiTokens.map(t => {
      const scopes = allowed.get(t.id) ?? [];
      const select = h('select', { attrs: { 'aria-label': `What ${t.name} may do remotely` } },
        ...LEVELS.map(([label, s], i) => h('option', { value: String(i), textContent: label, selected: sameScopes(s, scopes) })));
      select.addEventListener('change', () => void act(() => api('PUT', path`/api/remote/tokens/${t.id}`, { scopes: LEVELS[Number(select.value)]![1] })));
      return h('li', { className: 'ac-row' }, h('div', { className: 'ac-what' }, h('span', { className: 'ac-name', textContent: t.name })), select);
    }) : [none('No AI app tokens.')]));
    const recent = view.calls.slice(0, CALLS_SHOWN);
    calls.replaceChildren(...(recent.length ? recent.map(c => h('li', {},
      h('span', { className: 'ac-when', textContent: ago(c.at, now), title: new Date(c.at).toLocaleString() }), ' ',
      h('span', { className: 'ac-actor', textContent: c.who }), ' ',
      h('code', { className: 'ac-call', textContent: `${c.call}: ${c.outcome} (${c.address})` })))
      : [none('None lately.')]));
  }

  async function load(given: AccessToken[]): Promise<void> {
    aiTokens = given.filter(t => t.kind === 'ai');
    try {
      render(await api<RemoteView>('GET', '/api/remote'));
    } catch (e) {
      error(`Could not read remote access: ${(e as Error).message}`);
    }
  }

  return { element, load, forget: () => { added.replaceChildren(); added.hidden = true; } };
}
