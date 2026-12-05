# A worker on Windows

The worker runs on each computer whose AI sessions you want in the dashboard. It runs as you, so the
AI CLIs (Claude Code, Codex, Grok, Antigravity, Hermes) use your logins, and it only connects out to
the manager: it never opens a port. Have [Tailscale](tailscale.md) on this computer and the
[manager](manager.md) running first.

## 1. Get a pairing code

In the dashboard: **Access → Computers → Add a computer** (give it a name such as `workstation` if
you like). Or on the manager's computer: `session-manager manager pair --name workstation`.
The code (like `ABCD-EFGH-JKMN-PQRS`) is good once, for 15 minutes.

## 2. The installer

Run `session-manager-setup-<version>.exe` from the project's Releases page.

1. Choose **Worker** (keep **Session tools for AI apps** to get the `session-manager` command).
2. Leave **Start at boot** on to run it as a small Windows service that starts before anyone signs
   in; turn it off to start it when you sign in instead.
3. Enter the manager's address as the dashboard is opened (`http://manager.example.ts.net:7400`) and
   the code. The folders sessions may run in default to `%USERPROFILE%\github` when it exists.
4. A window shows the computer joining and the service starting. If something fails, it stays open
   to say why.

The installer bundles Node.js 24, so nothing else is needed. The computer appears in the dashboard
within seconds.

## By hand

With Node.js 24 and git installed:

```powershell
git clone https://github.com/carldavis352/SessionManager.git $HOME\.session-manager\app
cd $HOME\.session-manager\app
npm ci --omit=dev
node src\cli\main.ts worker join http://manager.example.ts.net:7400 ABCD-EFGH-JKMN-PQRS --roots C:\work
node src\cli\main.ts service install --role worker
```

`worker join` checks the address, the code and the folders, joins, keeps this computer's own token
in `%USERPROFILE%\.session-manager\device` (readable by your account only), writes `worker.json`
(with no token in it) and checks the connection.

`service install` registers a scheduled task that runs the worker as you from when you sign in, and
starts it again if it stops. `--mode service` adds a small Windows service
(`deploy\windows\session-manager-service.cs`) that starts the task at boot, with no password stored;
installing it asks for administrator approval once. `--dry-run` prints what would be done.
`session-manager service status` and `session-manager doctor` show how it is doing; the log is
`%USERPROFILE%\.session-manager\worker.log`.

## Upgrading

Run the newer installer: it stops the worker, replaces the app, keeps your settings (leave the code
empty) and starts it again. For a git copy: `git pull --ff-only`, `npm ci --omit=dev`, then
`session-manager service restart` (no administrator rights needed).

## Uninstalling

Settings → Apps → **Session Manager** → Uninstall. It stops and removes the service and the app,
and asks whether to delete your settings too (by default they are kept). By hand:
`session-manager service uninstall --role worker`, then delete the app folder.

## Beside an existing install

A second worker on the same computer needs its own data folder and service name:

```powershell
node src\cli\main.ts worker join http://manager.example.ts.net:7401 <code> --data-dir $HOME\.session-manager-2
node src\cli\main.ts service install --role worker --data-dir $HOME\.session-manager-2 --name session-manager-worker-2
```

It only ever stops processes running its own copy's `main.ts`, so the other is left alone.

## The older way: the shared token

A `worker.json` with `"token"` set to the manager's `workerToken` still works: the computer then
waits under **Access** until you approve it. Pairing codes are simpler and need no approval.
