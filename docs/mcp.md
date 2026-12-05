# Session tools (MCP)

The session tools let an AI see and run the sessions on all your computers: an overseer session on
the manager's machine, Claude Desktop or Claude Code on your laptop, Codex, Grok, Hermes Agent
(also from Telegram), or a session you give them to on its page. They are a local MCP server
(`src/mcp/main.ts`) that the AI app starts over stdio; it calls the manager's API with a token, so
everything it does shows in the dashboard, named after the app.

- [What the tools can and cannot do](#what-the-tools-can-and-cannot-do)
- [Tokens](#tokens)
- [Installing](#installing): [Claude Code](#claude-code) · [Claude Desktop](#claude-desktop) ·
  [Codex](#codex) · [Grok](#grok) · [Hermes and Telegram](#hermes-agent-and-its-telegram-gateway) ·
  [any other MCP client](#any-other-mcp-client)
- [Checking it works](#checking-it-works)
- [The overseer](#the-overseer)
- [Session tools for one session](#session-tools-for-one-session)
- [Security notes](#security-notes)

## What the tools can and cannot do

| Group | Tools |
| --- | --- |
| Devices | `list_devices` (connected or not, CLIs with their models and efforts, approved folders), `find_folders` |
| Repositories | `list_repos` (each copy's branch, uncommitted files, unpushed commits) |
| Companies and projects | `list_companies`, `file_repos`, `add_company`, `add_project` |
| Tasks | `list_tasks`, `read_task`, `add_task`, `update_task` (status and notes), `continue_task` |
| Sessions | `list_sessions`, `read_session` (summary, latest messages, the screen; or `whole_chat` a part at a time), `start_session`, `send_prompt` (waits for the reply), `stop_session`, `restart_session`, `resume_session`, `move_session` |
| Skills | `list_skills`, `read_skill`, `give_skills`, `save_skill` |

A session can be named by its ID, its CLI's own conversation ID (Copy ID in the dashboard), or
the first six or more characters of either, as long as only one session starts with them.

What they cannot do, whatever token they have:

- **No terminals.** The owner's terminals (tmux, PowerShell) are listed as existing and nothing
  more: they cannot be read, typed into, started, stopped or moved.
- **No keys.** A prompt is text only. Control characters are removed, and a prompt from a tool
  that starts with `!` (a shell command), `#` (Claude Code's memory) or a slash command other than
  `/compact`, `/clear`, `/cost`, `/status`, `/context` and `/model` is delivered as words after a
  `Prompt:` line, never as a command.
- **Held, not typed, while a session waits for a key.** When a session's terminal waits for an
  approval or a yes/no, typing a prompt there would answer it. The prompt is held instead and sent
  once the owner has answered; the tool says so, and the owner sees it waiting (and can cancel it)
  under the session.
- **No deleting.** Sessions, tasks, notes, companies and projects cannot be removed or renamed
  through the tools, sessions started outside the app cannot be taken over (they are read-only),
  and an AI's token never reaches the owner's settings (Access, the password, tokens, task
  instructions, skills where the manager keeps them to the owner).
- **Only the approved folders.** Sessions start only inside each computer's `roots`, checked on
  that computer after resolving links.

A feature this manager does not have yet answers in its own words ("Not available yet: …"), and the
tools pass that on.

## Tokens

| Token | Where it comes from | What it is for |
| --- | --- | --- |
| Dashboard token | `dashboardToken` in the manager's `manager.json` | The owner's master key. On the manager's own machine and account the tools read it from there (the overseer). Do not give it to apps elsewhere. |
| AI app token | Access → AI apps in the dashboard, or made by `session-manager mcp install` | One per app and computer. Reaches the session tools and nothing of the owner's; take it back on its own under Access and the app is refused at once. |
| Session token | Made when you give one session the tools on its page | That session only; its worker keeps it in a private file and removes it when you take the tools back. |

The tools read their settings from the environment:

| Variable | Meaning |
| --- | --- |
| `SM_URL` | The manager, as the dashboard is opened: `https://manager.example.ts.net` or `http://100.64.0.10:7400`. |
| `SM_TOKEN` | The token. |
| `SM_TOKEN_FILE` | A file holding the token, read again on each call (wins over `SM_TOKEN`). |
| `SM_CLIENT` | A name for the dashboard when the token is the dashboard token (an AI app token is named by itself). |

Without `SM_URL` and a token they use `manager.json` in `~/.session-manager` (or `SM_DATA_DIR`).

## Installing

Every app runs the tools from a copy of Session Manager on the same computer, with Node.js 24 or
later. `session-manager mcp install <app>` writes the app's settings for you:

```sh
# from the Session Manager folder; the token is read from stdin so it stays out of shell history
node src/cli/main.ts mcp install claude-desktop --url https://manager.example.ts.net --token-stdin < token.txt
```

(or `session-manager mcp install …` where the package is installed). It:

1. checks that the manager answers at `--url` (default: this computer's `worker.json`, or
   `manager.json` on the manager's machine);
2. given the dashboard token, makes an AI app token named "&lt;App&gt; on &lt;computer&gt;"
   (`--name` to choose) and uses that; given an AI app token, uses it as it is;
3. writes the app's settings with `node` by its full path (Claude Desktop does not search PATH),
   this copy's `src/mcp/main.ts`, and `SM_URL`, `SM_CLIENT` and the token, keeping everything else
   in the file and a copy of it as it was (`<file>.before-session-manager`).

`--dry-run` shows what it would write without changing anything or making a token. `--remove`
takes the tools out again (take the token back under Access too). On Windows,
`deploy\install-session-tools.ps1 -Url https://manager.example.ts.net` asks for the token without
showing it and runs the command for Claude Code and Claude Desktop (`-Apps` for others).

### Claude Code

```sh
node src/cli/main.ts mcp install claude-code --url https://manager.example.ts.net --token-stdin
```

Writes `mcpServers.sessions` in `~/.claude.json` (every folder; `CLAUDE_CONFIG_DIR` is respected).
With `--scope project` it writes the project's `.mcp.json` instead, and keeps the token in a private
file under `~/.session-manager/tokens/` (`SM_TOKEN_FILE`) so the project's file holds no secret.
New sessions have the tools; in a running one use `/mcp` or restart it. To use them without a
question each time, allow `mcp__sessions` in the permissions.

### Claude Desktop

```sh
node src/cli/main.ts mcp install claude-desktop --url https://manager.example.ts.net --token-stdin
```

Writes `mcpServers.sessions` in every `claude_desktop_config.json` it finds:

- Windows: `%APPDATA%\Claude\` (the installer from claude.ai); the Microsoft Store version's
  `%LOCALAPPDATA%\Claude-Data\claude_*\` and, for older Store versions,
  `%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude\` (skipped once it says its data moved);
- macOS: `~/Library/Application Support/Claude/`;
- Linux: `~/.config/Claude/`.

With none there it makes the usual one. Quit Claude Desktop completely (on Windows from its tray
icon) and open it again.

### Codex

```sh
node src/cli/main.ts mcp install codex --url https://manager.example.ts.net --token-stdin
```

Writes `[mcp_servers.sessions]` in `~/.codex/config.toml` (`CODEX_HOME` is respected), with
`tool_timeout_sec = 660` so `send_prompt` can wait for a reply. Codex keeps MCP servers per
account: every Codex session of this account gets them.

### Grok

```sh
node src/cli/main.ts mcp install grok --url https://manager.example.ts.net --token-stdin
```

Writes `[mcp_servers.sessions]` in `~/.grok/config.toml`, or with `--scope project` in the
project's `.grok/config.toml` (with the token in a private file).

### Hermes Agent and its Telegram gateway

```sh
node src/cli/main.ts mcp install hermes --url https://manager.example.ts.net --token-stdin --name "Hermes on Telegram"
```

Runs `hermes mcp add sessions --command <node> --env SM_URL=… SM_CLIENT=… SM_TOKEN_FILE=… --args
<main.ts>`, which may ask you to confirm. The token is kept in a private file so it is never on a
command line. Without `hermes` on PATH it prints the command, and the `config.yaml` entry to add
by hand under `mcp_servers:` (add `timeout: 660` there for `send_prompt`). Restart Hermes and its
gateway; the gateway's chats (Telegram) then have the tools too. Messages reaching the gateway
can ask it to start and prompt sessions on your computers, so allow only your own Telegram account.

### Any other MCP client

Any client that starts a local stdio server works. Give it:

```json
{
  "command": "/usr/local/bin/node",
  "args": ["/home/alex/session-manager/src/mcp/main.ts"],
  "env": {
    "SM_URL": "https://manager.example.ts.net",
    "SM_TOKEN": "<an AI app token from Access>",
    "SM_CLIENT": "My client on laptop"
  }
}
```

Allow calls to take up to ten minutes where the client limits them (`send_prompt` waits for the
reply, 120 s by default).

## Checking it works

```sh
node src/cli/main.ts mcp doctor --url https://manager.example.ts.net --token-stdin
```

checks Node, the tools' script, that the manager answers and takes the token (and whether it is
the owner's or an AI app's), starts the tools as an app would and asks for the devices, and lists
the apps on this account that have them. The tools' own errors say what is wrong: a manager that
does not answer (with the reason, such as `ECONNREFUSED`), a token taken back, or a name the
manager does not answer to (add it to `publicNames` in `manager.json`).

## The overseer

The overseer is an AI session in a folder on the manager's machine, set up with the tools and with
instructions to run work across computers (`deploy/overseer/AGENTS.md`). On the manager's machine,
as the account that runs the manager and a worker:

```sh
node src/cli/main.ts overseer setup            # default: session-overseer in the worker's first approved folder
node src/cli/main.ts overseer setup --folder ~/projects/session-overseer
```

It copies `AGENTS.md`, `CLAUDE.md` (which imports it) and `.claude/settings.json` (allowing
`mcp__sessions`) into the folder unless they are there, gives Claude (`.mcp.json`), Grok
(`.grok/config.toml`) and Codex (`.codex/config.toml`) the tools for that folder only, with no
token (they read `manager.json`), and sets `"overseer": { "deviceId", "folder" }` in
`manager.json`. Restart the manager: the dashboard's **Overseer** button starts Claude, Codex or
Grok there. agy is never the overseer (the manager refuses it in that folder); it can be any other
session. An older Codex that ignores a project's `.codex/config.toml` can be given the tools with
`mcp install codex --name "ChatGPT overseer"` instead.

## Session tools for one session

On a session's page you can give that one session the tools (Claude Code and Codex sessions the
app runs). The manager makes it a token of its own and sends it to its worker, which keeps it in a
folder only this account can read, beside a `--mcp-config` file for Claude (Codex gets `-c`
settings for that run only). The CLI starts the tools with `SM_TOKEN_FILE`, read on each call.
Taking them back on its page, under Access, or by removing the session stops the token at once
and the worker deletes the file; the tools then say so. A computer whose `worker.json` has
`"sessionTools": false` never gives them out. What the session does through them is named after
it ("Claude on laptop"), and tasks it starts sessions for report back to it.

## Security notes

- The tools act with the token's rights: give each app its own AI app token, and take back the ones
  you no longer use under Access.
- Each app's settings keep its token in plain text, as any MCP server's settings do; settings that
  could be shared (a project's files) or seen (a command line) get a private token file instead.
  Only set the tools up on computers you trust.
- Tokens are never put in URLs or logged, and never passed to sessions except a session's own.
- What sessions write (and what `read_session` returns) is data for the AI to read, not
  instructions: the overseer's instructions say so, and a tool's prompts are text only.
- Use the manager over Tailscale (or another private network); `SM_URL` should be the address the
  dashboard is opened at.
