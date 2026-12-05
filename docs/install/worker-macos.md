# A worker on macOS

The worker runs as you, so the AI CLIs use your logins and keychain, and it only connects out to the
manager. Have [Tailscale](tailscale.md) on this Mac and the [manager](manager.md) running first.

It needs Node.js 24 or newer (`brew install node@24`, or `nvm install 24`) and git (comes with the
Xcode command line tools: `xcode-select --install`). The terminal library ships ready-built for
macOS.

## 1. Get a pairing code

1. In the dashboard click **Access**, find **Computers**, type a name for the Mac (`laptop`, say) and
   click **Add a computer**.
2. Open **macOS**. It shows the pairing code and the command to run. Keep this window open.

Or on the manager's computer: `session-manager manager pair --name laptop`. The code is good once,
for 15 minutes, and joins one computer new to the manager.

![The pairing code in Access](../images/access-add-computer.png)

## 2. The install script

On the Mac, in Terminal:

```sh
curl -fsSLo install-session-manager.sh https://raw.githubusercontent.com/carldavis352/SessionManager/master/deploy/install.sh
less install-session-manager.sh        # read it first
bash install-session-manager.sh worker https://manager.example.ts.net:7443 --name laptop
```

The command asks for the code when it needs it: it never goes on a command line, where it would be
kept in your shell history and shown to other programs. To pipe it in instead, add `--code-stdin`.

It installs the newest release (`--version v1.2.3` for another; the command the dashboard shows
names the manager's own). A release tarball (`SM_TARBALL`) is checked against the release's
`SHA256SUMS` before it is used, and no package's install script runs except the terminal library's
build.

It puts the app in `~/.session-manager/app`, adds `session-manager` to `~/.local/bin`, joins with
the code and installs the worker as a LaunchAgent. The folders sessions may run in default to
`~/github` when it exists; otherwise it asks, or give `--roots ~/work,~/projects`.

## By hand

```sh
git clone https://github.com/carldavis352/SessionManager.git ~/.session-manager/app
cd ~/.session-manager/app
npm ci --omit=dev
node src/cli/main.ts worker join https://manager.example.ts.net:7443 --roots ~/work
node src/cli/main.ts service install --role worker
```

`service install` writes `~/Library/LaunchAgents/session-manager-worker.plist` and loads it with
`launchctl bootstrap`: the worker starts when you sign in and again if it stops. `--dry-run` prints
the file and the commands first; `deploy/launchd/session-manager-worker.plist` is the same file to
copy by hand. The log is `~/.session-manager/worker.log`; `session-manager doctor` checks
everything.

macOS may ask once whether Node.js may reach computers on your local network, or read a folder
you approved: allow it, or sessions there cannot run.

## When its token was lost or taken back

Under **Access → Computers**, **Re-pair** next to it makes a code for that computer only; run the
join command on it again. A plain pairing code never takes over a computer the manager already
knows: one that tries waits under Access for your approval instead.

## Upgrading

`bash install-session-manager.sh update`, or for a git copy `git pull --ff-only && npm ci
--omit=dev` and `session-manager service restart`.

## Uninstalling

```sh
session-manager service uninstall --role worker
rm -rf ~/.session-manager/app ~/.local/bin/session-manager
rm -rf ~/.session-manager      # only to delete the settings and this computer's token too
```

Then take its token back under **Access → Computers**.

## Beside an existing install

Give the second one its own data folder and name: `--data-dir ~/.session-manager-2` on `worker
join`, and `--data-dir ~/.session-manager-2 --name session-manager-worker-2` on `service install`.
