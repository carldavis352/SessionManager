# Session Manager

One dashboard for the AI coding sessions on all your computers: Claude Code, Codex, Grok,
Antigravity (`agy`) and Hermes Agent. Start sessions on any machine, type prompts into them, watch
them as a live terminal or a clean chat, see which ones are waiting for you, and keep the work moving
when a computer drops off. Use it from a laptop, or from your phone.

![A session waiting for an answer, with its question and answer buttons](docs/images/session-needs-you.png)

*Every picture in these docs shows invented data (devices called `workstation`, `laptop` and
`pi-kitchen`, a company called Acme Co, a user called `alex`).*

## What it is

- A **manager** runs on one computer that is always on. It serves the dashboard (a web page) and keeps
  the database.
- A small **worker** runs on every computer where you want AI sessions. It starts the AI programs
  (the "CLIs") in terminals, as you, and sends what they do to the manager. It only ever dials out: it
  opens no port.
- You open the dashboard in any browser, on a computer or a phone, over your private network.

It was designed to run its manager on an always-on cloud VM (such as Oracle Cloud's free tier), with
every computer joined over [Tailscale](https://tailscale.com), but any always-on machine works: a home
server, a mini PC, a Raspberry Pi.

```
 browser / phone ──┐
 AI apps (MCP) ────┼──► manager  (dashboard, API, database)
                   │       ▲          ▲          ▲
                   │    worker     worker     worker      each computer dials out and
                   │   desktop     laptop    raspberry pi  runs the AI CLIs in terminals
```

## A tour

**Sessions.** Every session on every computer, by device, by your own groups, or newest first. Each
shows what it is doing: working, idle, or **Needs you** when it waits for an approval.

![The sessions list, by device](docs/images/sessions-devices.png)

**Chat or terminal.** Watch a session as the live terminal, or as a clean chat with the steps it took
(commands run, files read and edited) folded away until you open them. Answer its questions with
buttons, even from a phone.

![A session's chat with the steps it took opened](docs/images/session-chat-steps.png)

**Repos.** Every git repository on every computer: what changed, the history, an editor, commits of
just the lines you pick, branches and compare.

![A change in a repository, with lines chosen for the commit](docs/images/repos-diff.png)

**Companies, projects and tasks.** A board of work. Hand a task to an AI session, or to an
**overseer** that picks the computer and follows it up, and its report comes back to the task.

![The board of a company, with its tasks](docs/images/companies-board.png)

**Skills, models and tokens.** Reusable instructions to give to sessions, a default model per CLI, and
a separate token for each app, computer and session, each one revocable.

**On your phone.** The same dashboard, laid out for a small screen; install it as an app.

**By voice.** Speak a prompt, say "send it", and hear the reply read aloud when the session
finishes, from any browser that can listen (Chrome, Edge or Safari).

<p>
  <img src="docs/images/phone-sessions.png" alt="The session list on a phone" width="240">
  <img src="docs/images/phone-needs-you.png" alt="A question to answer on a phone" width="240">
</p>

**AI apps can drive it too** through the [session tools](docs/mcp.md) (an MCP server): Claude Code,
Claude Desktop, Codex, Grok, or Hermes Agent talking to you on Telegram can list, start, prompt and
stop your sessions. See [Hermes and Telegram](docs/hermes-telegram.md).

## Quick start

Set aside about 30 minutes. You need: an always-on computer for the manager, each computer you want
sessions on, and a free [Tailscale](https://tailscale.com) account.

1. **Join every computer to one Tailscale network** ([guide](docs/install/tailscale.md)).
2. **Install the manager** on the always-on computer ([guide](docs/install/manager.md)). Pick one:
   - **Linux, Raspberry Pi or macOS: the install script.** Download it, read it, run it:

     ```sh
     curl -fsSLo install-session-manager.sh https://raw.githubusercontent.com/carldavis352/SessionManager/master/deploy/install.sh
     less install-session-manager.sh        # read it first
     bash install-session-manager.sh manager
     ```

   - **Windows: the installer.** Run `session-manager-setup-<version>.exe` from
     [Releases](../../releases) and choose **Manager**.
   - **By hand**, with Node.js 24 and git: see "By hand" in the [manager guide](docs/install/manager.md).

   Then make it reachable on your Tailscale network with the two `tailscale serve` lines it prints,
   open `http://manager.example.ts.net:7400`, and sign in with the dashboard token it showed.
3. **Add each computer.** In the dashboard open **Access**, then **Computers**, then **Add a
   computer**. It shows a one-time pairing code and the command that joins a computer with it:

   ```sh
   bash install-session-manager.sh worker https://manager.example.ts.net:7443
   ```

   Each computer has its own guide: [Windows](docs/install/worker-windows.md),
   [Linux and Raspberry Pi](docs/install/worker-linux.md), [macOS](docs/install/worker-macos.md).
4. **Start a session.** Click **New session**, choose a computer and an AI, and type a prompt. The
   [user guide](docs/user-guide.md) goes through everything else, step by step.

`session-manager doctor` checks a computer; `session-manager help` lists every command.

## The documentation

| Read this | To |
| --- | --- |
| [User guide](docs/user-guide.md) | Use the dashboard: sessions, repos, tasks, skills, access, phone. |
| [Installing](docs/install/README.md) | Set up the manager, Tailscale, and a worker on [Windows](docs/install/worker-windows.md), [Linux and Raspberry Pi](docs/install/worker-linux.md) or [macOS](docs/install/worker-macos.md); upgrade and uninstall. |
| [Session tools (MCP)](docs/mcp.md) | Let Claude Code, Claude Desktop, Codex, Grok or Hermes list, start and prompt your sessions. |
| [Hermes and Telegram](docs/hermes-telegram.md) | Run your sessions from a chat app. |
| [Remote access](docs/remote-access.md) (experimental) | Let a cloud AI app such as a Claude connector reach the session tools. Off by default. |
| [Security](SECURITY.md) | What the app protects, and how to report a problem. |
| [Contributing](CONTRIBUTING.md), [AGENTS.md](AGENTS.md) | Work on the code. |

A single PDF of all of this (`session-manager-guide.pdf`) is attached to each release.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Security issues:
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
