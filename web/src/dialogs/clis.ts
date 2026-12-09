// CLIs: each AI CLI on each computer, its version (and a newer one where there is one) and whether
// it is signed in, as each computer's app last asked it: when it starts, every hour, and on Check
// now. Under them, GitHub: whether git there has a login it can use without asking, and the GitHub
// CLI. To sign in or update, the owner runs what it says on that computer, in a terminal there. On
// Claude's line: whether that computer's Claude sessions start with Remote Control.
import type { CliCheckAnswer, CliInfo, DeviceView } from '../../../src/shared/protocol/index.ts';
import { api, path } from '../lib/api.ts';
import type { Child } from '../lib/dom.ts';
import { h } from '../lib/dom.ts';
import type { GhStatus, GitStatus } from '../logic/clis.ts';
import { CLI_ORDER, SIGN_IN, UPDATE, cliStatus, clisDevices, ghUpdate, githubStatus, lastChecked, notCheckedText } from '../logic/clis.ts';
import { aiNames, remoteBlocked } from '../logic/models.ts';
import { ago } from '../logic/sessions.ts';
import { app, onChange } from '../app/state.ts';
import { hint, lazy, makeDialog } from '../ui/dialog.ts';

let note = '';
let shownKey = '';
let built = false;

const span = (className: string, textContent: string, title = '') => h('span', { className, textContent, title });
const ok = (text: string) => span('cli-ok', text);
const warn = (text: string, title = '') => span('cli-warn', text, title);
const quiet = (text: string) => span('hint', text);

const row = (badge: string, label: string, facts: Child[], needs = false): HTMLLIElement =>
  h('li', { className: `cli-row${needs ? ' needs' : ''}` },
    h('span', { className: `badge ${badge}`, textContent: label }), h('div', { className: 'cli-facts' }, ...facts));

function cliRow(d: DeviceView, c: CliInfo): HTMLLIElement {
  const s = cliStatus(c.provider, c.health, app.state.published);
  const label = aiNames[c.provider] ?? c.provider;
  if (s.unknown) return row(c.provider, label, [quiet('Not checked yet.')]);
  const update = UPDATE[c.provider];
  const signIn = SIGN_IN[c.provider];
  const version = s.version
    ? s.behind
      ? warn(`${s.version} · ${s.latest} is out`, update ? `To update, run ${update} on ${d.name}` : '')
      : span('', s.latest ? `${s.version}, the newest` : s.version, s.latest ? 'No newer version known' : 'Whether a newer one is out is not known for this CLI')
    : quiet(s.error ? `Could not ask it: ${s.error}` : 'Version unknown');
  const until = s.signedInUntil && Date.parse(s.signedInUntil) ? ` until ${new Date(s.signedInUntil).toLocaleDateString()}` : '';
  const signedIn = s.signedIn === true
    // Codex says how it is signed in (with ChatGPT, or an API key); the others, as whom.
    ? ok(`Signed in${s.account ? ` ${c.provider === 'codex' ? 'with' : 'as'} ${s.account}` : ''}${until}`)
    : s.signedIn === false
      ? warn(`Signed out${signIn ? `: run ${signIn} on ${d.name}` : ''}`)
      : quiet(c.provider === 'hermes' ? 'Sign-in: see its own setup' : 'Sign-in unknown');
  return row(c.provider, label, [
    version, signedIn,
    s.behind && update ? quiet(`Update with ${update}.`) : null,
    s.updateNote ? warn(`Its update check: ${s.updateNote}`) : null,
    c.provider === 'claude' ? remoteChoice(d) : null,
  ], s.needs);
}

/** Whether new Claude sessions on this computer start with Remote Control (whoever starts one can say otherwise). */
function remoteChoice(d: DeviceView): HTMLElement {
  const blocked = remoteBlocked(d);
  if (blocked) return quiet(`Remote Control: ${blocked}`);
  const box = h('input', { type: 'checkbox', checked: !!d.remoteByDefault });
  box.addEventListener('change', async () => {
    box.disabled = true;
    try {
      await api('PUT', path`/api/devices/${d.id}/remote-control`, { on: box.checked });
    } catch (e) {
      box.checked = !box.checked;
      note = `Could not change Remote Control on ${d.name}: ${(e as Error).message}`;
      render(true);
    } finally {
      box.disabled = false;
    }
  });
  return h('label', { className: 'check', title: 'Sessions you can also follow and answer at claude.ai/code and in the Claude app, under the name you give them. New session and the session tools can still say otherwise for each one.' },
    box, ' New sessions start with Remote Control');
}

function gitRow(d: DeviceView, git: GitStatus | undefined, gh: GhStatus | undefined): HTMLLIElement {
  if (!git) return row('git', 'Git', [quiet('Git is not installed here.')]);
  const how = git.helper ? quiet(`Its login: ${git.helper}.`) : null;
  const fix = gh?.signedIn ? `Run gh auth setup-git on ${d.name} to give git gh's login.`
    : gh ? `On ${d.name}, run gh auth login, then gh auth setup-git.`
    : `Install the GitHub CLI on ${d.name}, then run gh auth login and gh auth setup-git.`;
  const scopeFix = git.helper === 'gh' ? `run gh auth refresh -s repo,workflow on ${d.name}` : 'sign it in again with those permissions';
  return row('git', 'Git', git.signedIn === true ? [
    ok(`Can pull and push${git.account ? ` as ${git.account}` : ''}`),
    git.privateRepos ? null : warn(`Its login reaches public repositories only: ${scopeFix}.`),
    git.workflows ? null : quiet(`Cannot push changes to GitHub Actions workflows (.github/workflows): ${scopeFix}.`),
    how,
  ] : git.signedIn === false ? [
    warn(`Cannot reach GitHub: ${git.why || 'no login'}`),
    quiet(fix),
  ] : [
    quiet(`Whether it can pull and push is not known: ${git.why || 'not found out'}`),
    how,
  ], git.needs);
}

function ghRow(d: DeviceView, gh: GhStatus | undefined): HTMLLIElement {
  if (!gh) return row('gh', 'GitHub CLI', [quiet('Not installed. Sessions use it for pull requests and issues.')]);
  const update = ghUpdate(d.platform);
  const version = gh.version
    ? gh.behind ? warn(`${gh.version} · ${gh.latest} is out`, `To update, run ${update} on ${d.name}`)
      : span('', gh.latest ? `${gh.version}, the newest` : gh.version)
    : quiet('Version unknown');
  return row('gh', 'GitHub CLI', [
    version,
    gh.signedIn === true ? ok(`Signed in${gh.account ? ` as ${gh.account}` : ''}`)
      : gh.signedIn === false ? warn(`Signed out${gh.why && gh.why !== 'Not signed in' ? ` (${gh.why})` : ''}: run gh auth login on ${d.name}`)
      : quiet(`Sign-in unknown${gh.why ? `: ${gh.why}` : ''}`),
    gh.behind ? quiet(`Update with ${update}.`) : null,
  ], gh.needs);
}

/** git's GitHub login (can it pull and push?) and the GitHub CLI, on one computer. */
function githubRows(d: DeviceView): HTMLLIElement[] {
  if (!d.githubHealth) return d.connected ? [row('git', 'GitHub', [quiet('Its app needs an update to say whether git here can reach GitHub.')])] : [];
  const s = githubStatus(d.github, app.state.published);
  if (s.unknown) return [row('git', 'GitHub', [quiet('Not checked yet.')])];
  return [gitRow(d, s.git, s.gh), ghRow(d, s.gh)];
}

function deviceCard(d: DeviceView, now: number): HTMLElement {
  const ais = CLI_ORDER.flatMap(p => d.clis.filter(c => c.provider === p));
  const checked = lastChecked(d);
  const where = !d.connected ? `offline${checked ? `, as last checked ${ago(checked, now)}` : ''}`
    : !d.cliHealth ? 'its app needs an update to say this'
    : checked ? `checked ${ago(checked, now)}` : 'checking…';
  return h('section', { className: 'cli-device' },
    h('h3', {}, h('span', { textContent: d.name }), quiet(where)),
    h('ul', {}, ...ais.map(c => cliRow(d, c)), ...githubRows(d)));
}

const parts = lazy(() => {
  const list = h('div', { className: 'cli-list' });
  const noteLine = hint();
  noteLine.hidden = true;
  const checkButton = h('button', { type: 'button', textContent: 'Check now' });
  const dialog = makeDialog({ id: 'clis-dialog', title: 'CLIs' },
    hint('Each AI CLI on your computers: its version, whether a newer one is out, and whether it is signed in. Under them, GitHub: whether git there has a GitHub login it can use without asking, so sessions can pull and push, and the GitHub CLI. Each computer\'s app asks them when it starts and every hour. To sign in or update, run what it says on that computer, in a terminal there.'),
    list, noteLine);
  dialog.extra.append(checkButton);
  checkButton.addEventListener('click', async () => {
    checkButton.disabled = true;
    checkButton.textContent = 'Checking…';
    note = '';
    render(true);
    try {
      const { notChecked } = await api<CliCheckAnswer>('POST', '/api/clis/check', {});
      note = notCheckedText(notChecked);
    } catch (e) {
      note = `Could not check: ${(e as Error).message}`;
    } finally {
      checkButton.disabled = false;
      checkButton.textContent = 'Check now';
      render(true);
    }
  });
  return { dialog, list, noteLine };
});

function render(force = false): void {
  const { list, noteLine } = parts();
  const now = Date.now();
  const devices = clisDevices(app.state.devices);
  const key = JSON.stringify([devices.map(d => [d.name, d.connected, d.cliHealth, d.githubHealth, d.github, d.remoteControl, d.remoteByDefault, d.clis.map(c => [c.provider, c.health])]),
    app.state.published, note, devices.map(d => { const t = lastChecked(d); return t ? ago(t, now) : ''; })]);
  if (key === shownKey && !force) return;
  shownKey = key;
  list.replaceChildren(...(devices.length ? devices.map(d => deviceCard(d, now)) : [hint('No computer with an AI CLI has connected yet.')]));
  noteLine.textContent = note;
  noteLine.hidden = !note;
}

/** Opens CLIs; it follows the devices while it is open. */
export function openClis(): void {
  note = '';
  built = true;
  const { dialog } = parts();
  dialog.open();
  render(true);
}

onChange(changed => {
  // Not built until first opened: nothing to redraw before then.
  if (!built || !parts().dialog.dialog.open) return;
  if (changed.all || changed.parts.has('devices') || changed.parts.has('published')) render();
});
