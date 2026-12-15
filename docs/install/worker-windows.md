# A worker on Windows

The worker runs on each computer whose AI sessions you want in the dashboard. It runs as you, so the
AI CLIs (Claude Code, Codex, Grok, Antigravity, Hermes) use your logins, and it only connects out to
the manager: it never opens a port. Have [Tailscale](tailscale.md) on this computer and the
[manager](manager.md) running first.

## 1. Get a pairing code

1. In the dashboard click **Access**, find **Computers**, type a name for the computer
   (`workstation`, say) and click **Add a computer**.
2. Open **Windows**. It shows the pairing code and the address to give the installer. Keep this
   window open.

Or on the manager's computer: `session-manager manager pair --name workstation`.
The code (like `ABCD-EFGH-JKMN-PQRS`) is good once, for 15 minutes, and joins one computer new to
the manager.

![The pairing code and the Windows instructions in Access](../images/access-add-computer.png)

## 2. The installer

Run `session-manager-setup-<version>.exe` from the project's Releases page.

1. Choose **Worker** (keep **Session tools for AI apps** to get the `session-manager` command).
2. Leave **Start at boot** on to run it as a small Windows service that starts before anyone signs
   in; turn it off to start it when you sign in instead. If Windows will not run it for your
   account before sign-in, the installer says so and starts it when you sign in instead.
3. Enter the manager's address as the dashboard is opened (`https://manager.example.ts.net:7443`).
   The folders sessions may run in default to `%USERPROFILE%\github` when it exists.
4. A window asks for the pairing code (so it is never on a command line or in the setup log), then
   shows the computer joining and the service starting. If something fails, it stays open to say
   why.

It always installs into Program Files, which only administrators can change: the folder is on the
machine's PATH and run by a service.

### Checking the download

The installer is not code-signed yet, so Windows SmartScreen may warn about it. Check it came from
this project's build before running it: its SHA-256 is in `SHA256SUMS` next to it, and GitHub keeps
a build provenance attestation for it.

```powershell
(Get-FileHash .\session-manager-setup-1.2.3.exe -Algorithm SHA256).Hash   # compare with SHA256SUMS
gh attestation verify .\session-manager-setup-1.2.3.exe --repo carldavis352/SessionManager
```

The installer bundles Node.js 26, so nothing else is needed. The computer appears in the dashboard
within seconds: look for it in the session list, and under **Access → Computers**.

![The computers that joined, listed under Access](../images/access-computers.png)

## By hand

With Node.js 24 or newer (26 recommended) and git installed:

```powershell
git clone https://github.com/carldavis352/SessionManager.git $HOME\.session-manager\app
cd $HOME\.session-manager\app
npm ci --omit=dev
node src\cli\main.ts worker join https://manager.example.ts.net:7443 --roots C:\work
node src\cli\main.ts service install --role worker
```

`worker join` asks for the code (or takes `--code-stdin` or `--code-file <file>`), checks the address,
the code and the folders, joins, keeps this computer's own token
in `%USERPROFILE%\.session-manager\device` (readable by your account only), writes `worker.json`
(with no token in it) and checks the connection.

`service install` registers a scheduled task that runs the worker as you from when you sign in, and
starts it again if it stops. `--mode service` adds a small Windows service
(`deploy\windows\session-manager-service.cs`) that starts the task at boot, with no password stored;
installing it asks for administrator approval once. `--dry-run` prints what would be done.
`session-manager service status` and `session-manager doctor` show how it is doing; the log is
`%USERPROFILE%\.session-manager\worker.log`.

## Upgrading

Run the newer installer. It sees that the computer is joined, so it skips the manager's address
and the pairing code, replaces the app, keeps your settings, and starts the worker again the way
it started before (at boot or at sign-in, even if you changed that with `service install --mode`).
Change **Start at boot** on the tasks page only to switch.

It can run unattended too:

```powershell
# An upgrade: nothing else is needed.
session-manager-setup-<version>.exe /VERYSILENT /SUPPRESSMSGBOXES
# Switch how it starts while upgrading: /MERGETASKS="atboot" (at boot) or /MERGETASKS="!atboot" (at sign-in).
# A first install: the address and folders as parameters; a window still asks for the pairing code.
session-manager-setup-<version>.exe /SILENT /TYPE=worker /URL=https://manager.example.ts.net:7443 /ROOTS=C:\src
```

For a git copy: `git pull --ff-only`, `npm ci --omit=dev`, then
`session-manager service restart` (no administrator rights needed).

## Uninstalling

Settings → Apps → **Session Manager** → Uninstall. It stops and removes the service and the app,
and asks whether to delete your settings and this computer's token too (by default they are kept).
Then take its token back under **Access → Computers** in the dashboard. By hand:
`session-manager service uninstall --role worker`, then delete the app folder.

## When its token was lost or taken back

Under **Access → Computers**, **Re-pair** next to it makes a code for that computer only; run the
join command on it again. A plain pairing code never takes over a computer the manager already
knows: one that tries waits under Access for your approval instead.

## Beside an existing install

A second worker on the same computer needs its own data folder and service name:

```powershell
node src\cli\main.ts worker join http://manager.example.ts.net:7401 --data-dir $HOME\.session-manager-2
node src\cli\main.ts service install --role worker --data-dir $HOME\.session-manager-2 --name session-manager-worker-2
```

It only ever stops processes running its own copy's `main.ts`, so the other is left alone.

## The older way: the shared token

A `worker.json` with `"token"` set to the manager's `workerToken` still works: the computer then
waits under **Access** until you approve it. Pairing codes are simpler and need no approval.

![A computer waiting to be approved: Approve or Turn away](../images/computer-waiting.png)
