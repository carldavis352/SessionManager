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
> Installation guides, the user guide (with screenshots) and the first release will follow.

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

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Security issues:
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
