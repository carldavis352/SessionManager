# Installing Session Manager

This is the whole setup, in order. Each step links to a guide with every command.

You will end with a **manager** (the dashboard and its database) on one computer that is always on,
and a **worker** on each computer where you want AI sessions. Everything talks over a private
[Tailscale](https://tailscale.com) network, so nothing is opened to the internet.

```
 browser / phone ──┐
                   ├──► manager  ◄── worker (workstation)
 AI apps (MCP) ────┘        ▲   ◄── worker (laptop)
                            └────◄── worker (pi-kitchen)
```

## Before you start

You need:

- A computer that is **always on** for the manager. Any of these work:
  - a small cloud VM (the project was designed for one: Oracle Cloud's free tier is enough),
  - a home server or a mini PC,
  - a Raspberry Pi 4 or 5 (64-bit OS).
  It needs [Node.js](https://nodejs.org) 24 or newer (the Windows installer brings its own) and about
  200 MB of disk, more as your conversations are kept.
- The **computers whose AI sessions you want to see**: Windows, Linux (including a Raspberry Pi) or
  macOS. They do not need to be always on; sessions there resume when they come back.
- A free **Tailscale account**, and the AI programs you use (Claude Code, Codex and so on) already
  installed and signed in on those computers. Session Manager runs them; it does not install them.

## The steps

1. **Put every computer on one Tailscale network.** Install Tailscale on the manager's computer and on
   each computer that will run a worker, signed in to the same account.
   → [Tailscale](tailscale.md)
2. **Install the manager** on the always-on computer, and make it reachable on the tailnet.
   → [The manager](manager.md)
3. **Open the dashboard and sign in** with the dashboard token the installer showed you, then set a
   password under **Access**.
   → [The user guide, signing in](../user-guide.md#signing-in)
4. **Add each computer.** In the dashboard, **Access → Computers → Add a computer** gives you a
   one-time pairing code and the exact command to run on that computer.
   → [Windows](worker-windows.md) · [Linux and Raspberry Pi](worker-linux.md) · [macOS](worker-macos.md)
5. **Check it worked.** Each computer shows in the dashboard's session list within seconds. If one
   does not, run `session-manager doctor` on it.

![The dashboard with the computers that joined](../images/sessions-devices.png)

## Afterwards, when you want them

- **Use it from your phone**, and install it as an app: [the user guide](../user-guide.md#on-a-phone).
- **Let an AI app drive your sessions** (Claude Code, Claude Desktop, Codex, Grok, Hermes):
  [Session tools](../mcp.md).
- **Run your sessions from Telegram** with Hermes Agent: [Hermes and Telegram](../hermes-telegram.md).
- **Let a cloud AI app such as a Claude connector reach the tools** (experimental, off by default):
  [Remote access](../remote-access.md).

## Keeping it up to date, and removing it

Each guide ends with **Upgrading** and **Uninstalling** sections: the install script's `update`
command, running the newer Windows installer, or `git pull` for a copy installed by hand. Your
settings and data stay in `~/.session-manager` throughout (`%USERPROFILE%\.session-manager` on
Windows). `session-manager update` says what to run for the copy you have.

## Pausing it for maintenance

To take the manager or a worker down for a while, for example to run it by hand and watch its
output, pause its service rather than uninstalling it:

```sh
session-manager service stop          # stops it, and nothing starts it again (not even a reboot)
session-manager worker run            # optional: run it in this window; Ctrl+C stops it
session-manager service start         # turns it back on and starts it
```

Add `--role manager` or `--role worker` when a computer has both. On Linux a system service needs
`sudo`, as when it was installed. `stop` makes sure the part's own process is gone, not just the
service around it. On Windows that means the scheduled task is turned off and the service, if there
is one, is stopped; neither needs administrator rights. `manager run` does the same for the manager.

While a worker is stopped, the sessions it was running end with it. The dashboard shows them as
**Interrupted**, and they resume when the worker is back, as after any restart. Prompts sent to them
meanwhile wait. `session-manager service status` and `session-manager doctor` say that it was stopped
on purpose, so it doesn't look like a crash, and `service restart` refuses until `service start`.

## If something does not work

Start with `session-manager doctor` on the computer that has the problem. It checks Node.js, the
settings, whether the manager answers, Tailscale, the AI programs and the service, line by line. The
[user guide's troubleshooting section](../user-guide.md#troubleshooting) lists the usual causes.
