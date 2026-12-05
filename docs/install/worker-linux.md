# A worker on Linux or a Raspberry Pi

The worker runs on each computer whose AI sessions you want in the dashboard. It runs as you, so the
AI CLIs use your logins, and it only connects out to the manager. Have [Tailscale](tailscale.md) on
this computer and the [manager](manager.md) running first.

It needs Node.js 24 or newer, git, and `python3`, `make` and `g++` (the terminal library is built
when it is installed). On a Raspberry Pi use a 64-bit OS; a Pi 4 or 5 is plenty.

```sh
sudo apt-get install -y git python3 make g++
```

## 1. Get a pairing code

1. In the dashboard click **Access**, find **Computers**, type a name for the computer (`pi-kitchen`,
   say) and click **Add a computer**.
2. Open **Linux or Raspberry Pi**. It shows the pairing code and the command to run, with your
   manager's address filled in. Keep this window open.

Or on the manager's computer: `session-manager manager pair --name pi-kitchen`. The code is good
once, for 15 minutes, and joins one computer new to the manager.

![The pairing code and the Linux command in Access](../images/access-add-computer.png)

## 2. The install script

On the computer that is joining, in a terminal:

```sh
curl -fsSLo install-session-manager.sh https://raw.githubusercontent.com/carldavis352/SessionManager/master/deploy/install.sh
less install-session-manager.sh        # read it first
bash install-session-manager.sh worker https://manager.example.ts.net:7443 --name pi-kitchen
```

The command asks for the code when it needs it: it never goes on a command line, where it would be
kept in your shell history and shown to other programs. To pipe it in instead, add `--code-stdin`.

It installs the newest release (`--version v1.2.3` for another; the command the dashboard shows
names the manager's own). A release tarball (`SM_TARBALL`) is checked against the release's
`SHA256SUMS` before it is used, and no package's install script runs except the terminal library's
build.

It checks for Node.js 24. Without it, it says how to get it, and on Debian, Ubuntu or Raspberry Pi
OS offers to download NodeSource's setup script, show it to you, and run it with sudo only if you
agree. Then it puts the app in `~/.session-manager/app`, adds `session-manager` to `~/.local/bin`,
joins with the code, and installs the worker as a service.

The folders sessions may run in default to `~/github` when it exists; otherwise it asks, or give
them: `--roots ~/work,~/projects`.

## From the manager, over ssh

On the manager's computer, for computers you can reach with ssh:

```sh
deploy/install-remote.sh pi-kitchen workstation                 # ssh names or user@host
deploy/install-remote.sh pi-kitchen -- --roots ~/work           # options for worker join
deploy/install-remote.sh --update pi-kitchen                    # update one already installed
```

Each gets a pairing code of its own, sent over the ssh connection's input (never on a command line);
no token is copied anywhere.

## By hand

```sh
git clone https://github.com/carldavis352/SessionManager.git ~/.session-manager/app
cd ~/.session-manager/app
npm ci --omit=dev
node src/cli/main.ts worker join https://manager.example.ts.net:7443 --roots ~/work
node src/cli/main.ts service install --role worker
```

`worker join` keeps this computer's own token in `~/.session-manager/device` (0600) and writes
`worker.json` (0600, no token in it).

`service install` writes a user service (`~/.config/systemd/user/session-manager-worker.service`)
and starts it. Run once, so it keeps running after you log out and starts at boot:

```sh
sudo loginctl enable-linger $USER
```

Run with sudo instead (`sudo node src/cli/main.ts service install --role worker`), it is a system
service that runs as your account (`--user <name>` for another). `--dry-run` prints the unit and
the commands and changes nothing; `deploy/systemd/session-manager-worker.service` is the same unit
to copy by hand. The log: `journalctl --user -u session-manager-worker -f`.
`session-manager doctor` checks everything line by line.

## When its token was lost or taken back

Under **Access → Computers**, **Re-pair** next to it makes a code for that computer only; run the
join command on it again. A plain pairing code never takes over a computer the manager already
knows: one that tries waits under Access for your approval instead.

## Upgrading

`bash install-session-manager.sh update` (or `deploy/install-remote.sh --update pi-kitchen` from
the manager). For a git copy: `git pull --ff-only && npm ci --omit=dev`, then
`session-manager service restart`. Settings stay in `~/.session-manager`.

## Uninstalling

```sh
session-manager service uninstall --role worker
rm -rf ~/.session-manager/app ~/.local/bin/session-manager
rm -rf ~/.session-manager      # only to delete the settings and this computer's token too
```

Then take its token back under **Access → Computers**.

## Beside an existing install

```sh
session-manager worker join http://manager.example.ts.net:7401 --data-dir ~/.session-manager-2 --no-service
session-manager service install --role worker --data-dir ~/.session-manager-2 --name session-manager-worker-2
```
