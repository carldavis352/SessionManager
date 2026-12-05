# Session Manager

One dashboard for the AI coding sessions on all your computers: Claude Code, Codex, Grok,
Antigravity (`agy`) and Hermes Agent. Start sessions on any machine, type prompts into them,
watch them as a live terminal or a clean chat, see which ones need you, and keep the work
moving when a computer drops off.

It was designed to run its manager on an always-on cloud VM (such as Oracle Cloud's free tier),
with every computer joined over [Tailscale](https://tailscale.com), but any always-on machine
works.

```
 browser / phone ──┐
 AI apps (MCP) ────┼──► manager  (dashboard, API, database)
                   │       ▲          ▲          ▲
                   │    worker     worker     worker      each computer dials out and
                   │   desktop     laptop    raspberry pi  runs the AI CLIs in terminals
```

> **Status: under construction.** The app is being built in stages; this README grows with it.
> The user guide (with screenshots) and the first release will follow.

## What it will do

- **Sessions**: start, prompt, stop, resume, restart, fork and move AI sessions on any computer;
  live terminal and chat views; prompts wait if a computer is offline; "Needs you" when a
  session waits for an answer.
- **Repos**: every git repository on every computer, with changes, history, an editor,
  line-by-line commits, branches and compare.
- **Companies, projects and tasks**: a task board whose tasks can be handed to AI sessions,
  with their reports landing back on the task.
- **Skills and models**: reusable instructions for sessions, and the default model and effort
  per CLI.
- **Session tools (MCP)**: let an AI (an overseer session, Claude Code or Claude Desktop,
  Hermes on Telegram) see and run your sessions.
- **Secure by default**: reachable only on your private network; password sign-in; a separate
  token per app, per computer and per session, each revocable.

## Quick start

1. **Tailscale** on every computer, signed in to one account ([guide](docs/install/tailscale.md)).
2. **The manager**, on a computer that is always on ([guide](docs/install/manager.md)). On Linux,
   a Raspberry Pi or macOS, download the install script, read it, and run it:

   ```sh
   curl -fsSLo install-session-manager.sh https://raw.githubusercontent.com/carldavis352/SessionManager/master/deploy/install.sh
   bash install-session-manager.sh manager
   ```

   On Windows, run the installer from Releases and choose **Manager**. Then make it reachable on
   the tailnet with the two `tailscale serve` lines it prints, open
   `http://manager.example.ts.net:7400`, and sign in with the dashboard token it showed.
3. **Each computer**: in the dashboard, **Access → Computers → Add a computer** gives a one-time
   pairing code and the command that joins with it:

   ```sh
   bash install-session-manager.sh worker https://manager.example.ts.net:7443
   ```

   It asks for the code. On Windows, run the installer, choose **Worker**, and enter the address; a
   window asks for the code. Guides:
   [Windows](docs/install/worker-windows.md), [Linux and Raspberry Pi](docs/install/worker-linux.md),
   [macOS](docs/install/worker-macos.md).

`session-manager doctor` checks a computer; `session-manager help` lists every command.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Security issues:
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
