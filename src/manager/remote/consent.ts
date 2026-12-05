// The page an app opens for the owner while it asks for a connection. It asks nothing: the owner
// approves or denies in the dashboard (Access → Remote AI connections), comparing the matching
// code shown here with the one shown there. The page reloads itself every few seconds (no script)
// and is sent on to the app once the owner has answered.
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export const CONSENT_CSS = `
body { font: 15px/1.5 system-ui, sans-serif; margin: 0; background: #f4f4f5; color: #18181b; }
main { max-width: 34rem; margin: 3rem auto; background: #fff; border: 1px solid #d4d4d8; border-radius: 10px; padding: 1.5rem 2rem; }
h1 { font-size: 1.25rem; margin: 0 0 .25rem; }
.app { font-weight: 600; }
.code { font: 600 2rem/1.2 ui-monospace, monospace; letter-spacing: .2em; text-align: center; margin: 1rem 0; }
.warn { color: #92400e; font-size: .9rem; }
.error { color: #b91c1c; }
@media (prefers-color-scheme: dark) {
  body { background: #18181b; color: #e4e4e7; } main { background: #27272a; border-color: #3f3f46; }
  .warn { color: #fcd34d; }
}
`;

const page = (title: string, body: string, refresh?: number) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ''}
<title>${escapeHtml(title)}</title><link rel="stylesheet" href="/oauth/consent.css"></head><body><main>${body}</main></body></html>`;

/** Seconds between the page's reloads. */
export const POLL_SECONDS = 3;

export function waitingPage(code: string, clientName: string): string {
  return page('Waiting for approval - Session Manager', `<h1>Waiting for approval in your dashboard</h1>
<p><span class="app">${escapeHtml(clientName)}</span> asks for a connection to your session tools.</p>
<p>Open Session Manager's dashboard, Access → Remote AI connections, and approve the request whose code is</p>
<p class="code">${escapeHtml(code)}</p>
<p class="warn">Approve it only if the dashboard shows this same code and you just added this connector yourself.
This page goes on by itself once you answer; the request runs out after ten minutes.</p>`, POLL_SECONDS);
}

/** A request that cannot go back to the app (unknown app, an address it did not register): said here only. */
export const problemPage = (problem: string): string =>
  page('Cannot connect - Session Manager', `<h1>This connection cannot be made</h1><p class="error">${escapeHtml(problem)}</p>`);
