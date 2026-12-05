// The consent page: where the owner, signed in with the dashboard's password (or the dashboard
// token, or a sign-in this browser already has), approves or denies an app's request for a remote
// connection. It shows the name the app gave itself (unchecked), the host it will send the owner
// back to, and what it asks to do, each of which the owner can untick. Plain HTML, no script.
import type { RemoteScope } from '../../shared/protocol/index.ts';
import { REMOTE_SCOPE_WORDS } from '../../shared/protocol/index.ts';
import type { Pending } from './oauth.ts';

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export const CONSENT_CSS = `
body { font: 15px/1.5 system-ui, sans-serif; margin: 0; background: #f4f4f5; color: #18181b; }
main { max-width: 34rem; margin: 3rem auto; background: #fff; border: 1px solid #d4d4d8; border-radius: 10px; padding: 1.5rem 2rem; }
h1 { font-size: 1.25rem; margin: 0 0 .25rem; }
.app { font-weight: 600; }
.host { font-family: ui-monospace, monospace; background: #fef3c7; padding: 0 .3rem; border-radius: 4px; }
.warn { color: #92400e; font-size: .9rem; }
fieldset { border: 1px solid #e4e4e7; border-radius: 8px; margin: 1rem 0; }
label { display: block; margin: .4rem 0; }
input[type=password] { width: 100%; box-sizing: border-box; padding: .5rem; font-size: 1rem; }
.error { color: #b91c1c; }
.buttons { display: flex; gap: .75rem; margin-top: 1rem; }
button { padding: .55rem 1.2rem; font-size: 1rem; border-radius: 6px; border: 1px solid #a1a1aa; background: #fff; cursor: pointer; }
button.approve { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }
@media (prefers-color-scheme: dark) {
  body { background: #18181b; color: #e4e4e7; } main { background: #27272a; border-color: #3f3f46; }
  .host { background: #78350f; } .warn { color: #fcd34d; } button { background: #3f3f46; color: #e4e4e7; }
}
`;

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><link rel="stylesheet" href="/oauth/consent.css"></head><body><main>${body}</main></body></html>`;

/** The host the browser goes back to, as the owner should read it. */
export const redirectHost = (uri: string): string => { try { return new URL(uri).host; } catch { return uri; } };

export function consentPage(p: Pending, options: { signedIn: boolean; password: boolean; problem?: string; ticked?: RemoteScope[] }): string {
  const ticked = options.ticked ?? p.ticked;
  const scopes = p.offered.map(s => `<label><input type="checkbox" name="scope" value="${escapeHtml(s)}"${ticked.includes(s) ? ' checked' : ''}> ` +
    `<b>${escapeHtml(s)}</b>: ${escapeHtml(REMOTE_SCOPE_WORDS[s])}</label>`).join('\n');
  const signIn = options.signedIn ? '<p>You are signed in to the dashboard in this browser.</p>'
    : `<label for="password">${options.password ? 'Your dashboard password' : 'The dashboard token'} (to show it is you)</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>`;
  return page('Allow remote access? - Session Manager', `<h1>Allow remote access to your sessions?</h1>
<p><span class="app">${escapeHtml(p.clientName)}</span> asks to use your session tools from the internet.
It will send you back to <span class="host">${escapeHtml(redirectHost(p.redirectUri))}</span>.</p>
<p class="warn">The name is what the app calls itself; nobody checked it. Allow it only if you just added this connector yourself,
and the host above is that app's.</p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="request" value="${escapeHtml(p.id)}">
<fieldset><legend>It may</legend>
${scopes}
</fieldset>
<p class="warn">It can never reach your terminals, type keys, change your password or tokens, or delete anything.
You can take it back any time under Access → Remote AI connections.</p>
${signIn}
${options.problem ? `<p class="error">${escapeHtml(options.problem)}</p>` : ''}
<div class="buttons"><button class="approve" type="submit" name="decision" value="approve">Allow</button>
<button type="submit" name="decision" value="deny" formnovalidate>Deny</button></div>
</form>`);
}

/** A request that cannot go back to the app (unknown app, an address it did not register): said here only. */
export const problemPage = (problem: string): string =>
  page('Cannot connect - Session Manager', `<h1>This connection cannot be made</h1><p class="error">${escapeHtml(problem)}</p>`);
