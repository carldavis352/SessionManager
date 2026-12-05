# AGENTS.md

Instructions for any AI agent (Claude Code, Codex, Grok, Hermes, …) working in this repository.
Humans: see `CONTRIBUTING.md`.

## What this is

Session Manager is one dashboard for AI coding sessions (Claude Code, Codex, Grok, Antigravity
`agy`, Hermes Agent) running on many computers. It was designed for a manager running on an
always-on cloud VM (such as Oracle Cloud's free tier) with every device joined over Tailscale,
but any always-on machine works.

- **Manager** (`src/manager`): web dashboard, REST API, WebSocket hub, SQLite store. Workers and
  browsers connect to it.
- **Worker** (`src/worker`): runs on each computer as the user, starts the AI CLIs in terminals
  (PTY), streams them, reads each CLI's transcript for the chat view, and runs git for the
  Repos view. It dials out to the manager; it never listens on a port.
- **Session tools** (`src/mcp`): an MCP server that lets an AI (an overseer session, Claude
  Desktop, Hermes on Telegram, a session given the tools) list, start, prompt, stop and move
  sessions and keep tasks, through the manager's API.
- **Web app** (`web/src`): TypeScript, no framework, bundled by esbuild. It shares types with the
  server (`src/shared`).
- **CLI** (`src/cli`): `session-manager` command for init, join, services, MCP install, tokens.

## Commands

```sh
npm install
npm run typecheck      # tsc, no emit
npm test               # node:test, no real CLIs or network
npm run check:private  # personal-data check (see below)
```

Node 24+ runs the TypeScript in `src/` directly (type stripping). Only erasable TypeScript syntax
is allowed: no `enum`, no `namespace`, no parameter properties. Import with the `.ts` extension.

## Dev and test never touch a live install

Use port **7410** and data directory `~/.session-manager-dev` (`SM_DATA_DIR`) for every dev or
test run. The product default is 7400; something else may already be running there. Never
install, restart or stop system services on the developer's machines unless asked.

## Privacy (hard rule)

This is a public repository. Nothing personal may appear in tracked files, file names, commit
messages, branch names, PR titles or bodies, issues or release notes: no IP addresses, tailnet
names, host or device names, user names, company or project names, emails, or local paths of
the people working on it.

- Tests, fixtures, demo data and screenshots use invented names (`workstation`, `laptop`,
  `pi-kitchen`, `Acme Co`, `example-project`) and documentation addresses (`100.64.0.10`,
  `manager.example.ts.net`).
- Private context lives in gitignored files (`CLAUDE.local.md`, `AGENTS.local.md`,
  `deploy/local/`). Read them if present; never copy from them into tracked files.
- `npm run check:private` and the git hooks (`.githooks/`) check staged files and commit
  messages against the maintainer's private denylist. Run it before every commit and before
  writing a PR body (`node scripts/check-private.ts --stdin < body.md`).
- User configuration (`manager.json`, `worker.json`, tokens) is never committed; each has a
  `config/*.example.json`.

## Code conventions

- Small modules: aim for under 400 lines per file; split by feature, not by layer type.
- Keep dependencies few. Prefer Node built-ins (`node:http`, `node:sqlite`, `node:test`).
  Any new runtime dependency needs a reason in the PR.
- Types for every message between manager, worker and browser live in `src/shared/protocol/`.
  Validate everything that arrives over the network before using it.
- Tests next to the behaviour they cover in `test/`; no real CLIs, network or user files. Use
  fake workers and temp directories.
- Tests wait for what they need (`until` in `test/helpers.ts`, events, promises), never for a guessed
  delay, and every time limit they enforce is scaled by `SM_PERF_SLACK`. Latency tests are named
  `*.perf.test.ts`; `npm test` runs them one at a time after the other files, so they have the CPU to
  themselves.

## Performance rules (terminals must never lag)

One worker serves every session on its computer and one manager relays every computer, so any
blocking work stalls every terminal at once.

- Keystrokes go straight through: never queued behind output or other work.
- Terminal output is batched (~16 ms), sent as binary frames, and dropped/re-snapshotted for a
  viewer whose socket is backed up (`bufferedAmount`). Output for sessions nobody watches is not
  forwarded to browsers.
- No synchronous disk, database or process calls on the output path. Database writes are
  batched in transactions; activity timestamps live in memory and are saved rarely. SQLite runs
  with `journal_mode=WAL` and `synchronous=NORMAL`.
- Transcripts are read incrementally from near the end, never parsed whole in one tick.
- Screen scans ("needs you") run only on quiet sessions and only on the visible screen.
- Periodic scans are async and staggered. Replays send a bounded tail, not whole buffers.
- The browser uses xterm's WebGL renderer, skips work for hidden panes, and appends instead of
  rebuilding lists.

## Security rules

- Every HTTP route and socket checks auth; tokens are compared in constant time and can be
  revoked. Tokens have the narrowest scope that works.
- Folders are confined to the approved roots after resolving symlinks; never inside `.git`.
- CLIs and git are spawned with argument arrays, never a shell string built from input.
- On Windows a `.cmd`/`.bat` runs through cmd.exe, which re-parses its arguments: untrusted text
  (prompts, names, paths, anything from the network) never goes into a `.cmd`/`.bat`'s arguments.
  Start npm shims as what they run (`resolveLaunch` in `src/shared/executables.ts`).
- Values that become arguments, file names or git refs on a device are checked for what they are
  (`src/shared/protocol/checks.ts`: IDs, file names, refs, models): never an option (`-x`), a path
  where a name belongs, or a control character.
- Text from an AI (summaries, drafts, maps) is data: it never becomes code or a command.
- Secrets are never logged, never put in URLs, never passed to sessions unless that is the point
  (and then only that session's own scoped token).

## Commits and pull requests

- Conventional commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, `perf:`,
  `ci:`, `build:`); they drive version numbers and the changelog (semantic-release).
- End AI-written commits with a `Co-Authored-By: Claude … <noreply@anthropic.com>` line and nothing that
  links to a private conversation or account.
- One branch and pull request per piece of work. The maintainer merges.
