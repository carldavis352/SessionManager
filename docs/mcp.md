# Session tools (MCP)

The session tools let an AI see and run the sessions on all your computers: an overseer session on
the manager's machine, Claude Desktop or Claude Code on your laptop, Codex, Grok, Hermes Agent
(also from Telegram), or a session you give them to on its page. They are a local MCP server
(`src/mcp/main.ts`) that the AI app starts over stdio; it calls the manager's API with a token, so
everything it does shows in the dashboard, named after the app.

To set one up, run `session-manager mcp install <app>` on the computer where the app runs
([Installing](#installing), a five-minute job). Editing the app's settings by hand is the fallback,
and is described under each app.

- [What the tools can and cannot do](#what-the-tools-can-and-cannot-do)
- [Tokens](#tokens)
- [Installing](#installing): [quick start](#quick-start) · [Claude Code](#claude-code) ·
  [Claude Desktop](#claude-desktop) · [Codex](#codex) · [Grok](#grok) ·
  [Hermes and Telegram](#hermes-agent-and-its-telegram-gateway) · [any other MCP client](#any-other-mcp-client)
- [Checking it works](#checking-it-works)
- [The overseer](#the-overseer)
- [Session tools for one session](#session-tools-for-one-session)
  - [What a session's tools reach](#what-a-sessions-tools-reach)
- [Security notes](#security-notes)

## What the tools can and cannot do

| Group | Tools |
| --- | --- |
| Devices | `list_devices` (connected or not, CLIs with their models and efforts, approved folders), `find_folders` |
| Repositories | `list_repos` (each copy's branch, uncommitted files, unpushed commits) |
| Companies and projects | `list_companies`, `file_repos`, `add_company`, `add_project` |
| Tasks | `list_tasks`, `read_task`, `add_task`, `update_task` (status and notes), `continue_task` |
| Sessions | `list_sessions`, `read_session` (summary, latest messages, the screen; or `whole_chat` a part at a time), `start_session` (with a `name`, and for Claude `remote_control` to choose [Remote Control](user-guide.md#remote-control) instead of the device's default), `send_prompt` (waits for the reply), `stop_session`, `restart_session`, `resume_session`, `move_session` |
| Skills | `list_skills`, `read_skill`, `give_skills`, `save_skill` |

A session can be named by its ID, its CLI's own conversation ID (Copy ID in the dashboard), or
the start of either, as long as only one session starts with it: six or more characters to read
a session, eight or more to stop, restart, resume, move or prompt it. Every reply that changed a
session names it in full (ID, name, device).

`send_prompt` waits at most 540 s for a reply (default 120 s), so the whole call stays within the
660 s the installer allows; once it says a prompt was delivered it never reports an error (a
failure to read the reply is said in words), so an agent does not send it twice. A call the app
cancels stops waiting at once.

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
  instructions). An AI app or session may add a new skill (Access lists it under its name), but
  changing or deleting a skill stays with the owner.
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
| `SM_ALLOW_INSECURE` | `1` lets a token go over plain `http://` to an address outside this computer and the tailnet. |

Without `SM_URL` they use `manager.json` in `~/.session-manager` (or `SM_DATA_DIR`) on the
manager's own machine: its port, and its dashboard token. That token is only ever sent to this
machine's manager, never to an address given in `SM_URL` elsewhere. No token is sent over plain
`http://` except to this computer and tailnet addresses (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`,
`*.ts.net`); use `https://` otherwise. Redirects are not followed.

## Installing

### Quick start

Do this on the computer where the AI app runs (your laptop for Claude Desktop, the computer with
Hermes for Telegram). It needs Node.js 24 or later and a copy of Session Manager; a computer that
already has a [worker](install/README.md) has both, and the `session-manager` command.

1. **Get a token.** In the dashboard open **Access**, type a name for the app under **AI apps**
   (for example `Claude Desktop on laptop`) and click **Make token**. Copy it now: it is shown once.
   (Or skip this step and give the installer the dashboard token instead; it then makes the app's
   token for you. Prefer a token of its own: you can take it back without touching anything else.)

   ![Access, AI apps: a token for one app, shown once](images/access-ai-apps.png)

2. **Run the installer for your app**, with the manager's address as the dashboard is opened. The
   token goes in on standard input, so it is never on a command line or in your shell history:

   ```sh
   read -rs TOKEN          # paste the token (it is not shown), press Enter
   echo "$TOKEN" | session-manager mcp install claude-desktop --url https://manager.example.ts.net:7443 --token-stdin
   unset TOKEN
   ```

   Replace `claude-desktop` with `claude-code`, `codex`, `grok` or `hermes`. (From a Session Manager
   folder where the `session-manager` command is not installed, write `node src/cli/main.ts mcp
   install ...` instead. On Windows, put the token in a file only you can read and use `...
   --token-stdin < token.txt`, or run `deploy\install-session-tools.ps1 -Url https://manager.example.ts.net:7443`,
   which asks for the token without showing it and does Claude Code and Claude Desktop.)
3. **Restart the app** (the sections below say how).
4. **Check it**: `session-manager mcp doctor --url https://manager.example.ts.net:7443 --token-stdin`,
   then ask the app "list my computers".

If you would rather edit the app's settings yourself, each app below has a **Manual configuration**
section. Use the installer first: it also keeps the token out of the settings file, backs the file up,
and keeps everything else in it.

### What `session-manager mcp install` does

```sh
session-manager mcp install <claude-code|claude-desktop|codex|grok|hermes> --url <manager> --token-stdin
```

It:

1. checks the app's settings can be edited (nothing is made or changed if not), and that the
   manager answers at `--url` (default: this computer's `worker.json`, or `manager.json` on the
   manager's machine; `--allow-insecure` for plain http outside the tailnet);
2. given the dashboard token, gives the app an AI app token named "&lt;App&gt; on &lt;computer&gt;"
   (`--name` to choose): the one it already has while that still works, else a new one, taking
   back earlier ones of that name; given an AI app token, uses it as it is;
3. keeps the token in `~/.session-manager/tokens/<app>.token` (this account only; on Windows
   its folder's access is limited to this account), and writes the app's settings with `node` by
   its full path (Claude Desktop does not search PATH), this copy's `src/mcp/main.ts`, `SM_URL`,
   `SM_CLIENT` and `SM_TOKEN_FILE`: the settings never hold the token itself. Everything else in
   the file is kept; the file as it was is kept in `~/.session-manager/backups/`. A settings file
   that is a link is edited where it points, and a change the app makes at the same moment is kept.

`--dry-run` shows what it would write without changing anything or making a token. `--remove`
takes the tools out again, deletes the token file and, given the dashboard token (or on the
manager's machine), takes the app's token back; otherwise take it back under Access.

### Claude Code

```sh
session-manager mcp install claude-code --url https://manager.example.ts.net:7443 --token-stdin
```

Writes `mcpServers.sessions` in `~/.claude.json` (every folder; `CLAUDE_CONFIG_DIR` is respected).
With `--scope project` it writes them for the current folder only, still in `~/.claude.json` (under
`projects`, Claude Code's "local" scope), never in the project's `.mcp.json`, which is meant to be
committed and would carry this computer's paths and manager address.
New sessions have the tools; in a running one use `/mcp` or restart it. To use them without a
question each time, allow `mcp__sessions` in the permissions.

**Manual configuration.** Add this under `mcpServers` in `~/.claude.json` (or run `claude mcp add`
with the same command, arguments and environment). The file named by `SM_TOKEN_FILE` holds the token
on its first line.

```json
"sessions": {
  "command": "/usr/local/bin/node",
  "args": ["/home/alex/session-manager/src/mcp/main.ts"],
  "env": {
    "SM_URL": "https://manager.example.ts.net:7443",
    "SM_TOKEN_FILE": "/home/alex/.session-manager/tokens/claude-code.token",
    "SM_CLIENT": "Claude Code on laptop"
  }
}
```

### Claude Desktop

```sh
session-manager mcp install claude-desktop --url https://manager.example.ts.net:7443 --token-stdin
```

Writes `mcpServers.sessions` in every `claude_desktop_config.json` it finds:

- Windows: `%APPDATA%\Claude\` (the installer from claude.ai); the Microsoft Store version's
  `%LOCALAPPDATA%\Claude-Data\claude_*\` and, for older Store versions,
  `%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude\` (skipped once it says its data moved);
- macOS: `~/Library/Application Support/Claude/`;
- Linux: `~/.config/Claude/`.

With none there it makes the usual one. Quit Claude Desktop completely (on Windows from its tray
icon) and open it again.

**Manual configuration.** In Claude Desktop, **Settings → Developer → Edit Config**, then add the same
`"sessions"` entry as for Claude Code under `"mcpServers"` in `claude_desktop_config.json`, with
`node` and the script as full paths (Claude Desktop does not search PATH), and quit and reopen it.

### Codex

```sh
session-manager mcp install codex --url https://manager.example.ts.net:7443 --token-stdin
```

Writes `[mcp_servers.sessions]` in `~/.codex/config.toml` (`CODEX_HOME` is respected), with
`tool_timeout_sec = 660` so `send_prompt` can wait for a reply. Codex keeps MCP servers per
account: every Codex session of this account gets them.

**Manual configuration.** Add this to `~/.codex/config.toml`:

```toml
[mcp_servers.sessions]
command = "/usr/local/bin/node"
args = ["/home/alex/session-manager/src/mcp/main.ts"]
tool_timeout_sec = 660
env = { SM_URL = "https://manager.example.ts.net:7443", SM_TOKEN_FILE = "/home/alex/.session-manager/tokens/codex.token", SM_CLIENT = "Codex on laptop" }
```

### Grok

```sh
session-manager mcp install grok --url https://manager.example.ts.net:7443 --token-stdin
```

Writes `[mcp_servers.sessions]` in `~/.grok/config.toml`, or with `--scope project` in the
project's `.grok/config.toml`. That file names this computer's paths and manager, so it is added
to the repository's `.git/info/exclude`: do not commit it.

**Manual configuration.** The same table as for Codex, in `~/.grok/config.toml` (with `SM_TOKEN_FILE`
pointing at `.../tokens/grok.token` and `SM_CLIENT` naming Grok).

For Codex and Grok only the `[mcp_servers.sessions]` table (and its sub-tables) is replaced; the
rest of the file stays as it is, byte for byte. A `sessions` server written another way (inline
or as dotted keys) is not guessed at: the command says where it is, for you to take out.

### Hermes Agent and its Telegram gateway

```sh
session-manager mcp install hermes --url https://manager.example.ts.net:7443 --token-stdin --name "Hermes on Telegram"
```

Runs `hermes mcp add sessions --command <node> --env SM_URL=… SM_CLIENT=… SM_TOKEN_FILE=… --args
<main.ts>`, which may ask you to confirm. The token is kept in a private file so it is never on a
command line. Restart Hermes and its gateway; the gateway's chats (Telegram) then have the tools
too. Messages reaching the gateway can ask it to start and prompt sessions on your computers, so
allow only your own Telegram account. The full walk-through, with example conversations and
safety advice, is in [Hermes and Telegram](hermes-telegram.md).

**Manual configuration.** Without `hermes` on PATH the command prints what to run. By hand, add this
to Hermes's `config.yaml`:

```yaml
mcp_servers:
  sessions:
    command: /usr/local/bin/node
    args: ["/home/alex/session-manager/src/mcp/main.ts"]
    env:
      SM_URL: https://manager.example.ts.net:7443
      SM_TOKEN_FILE: /home/alex/.session-manager/tokens/hermes.token
      SM_CLIENT: Hermes on Telegram
    timeout: 660
```

(`timeout: 660` lets `send_prompt` wait for a reply.)

### Any other MCP client

Any client that starts a local stdio server works. Give it:

```json
{
  "command": "/usr/local/bin/node",
  "args": ["/home/alex/session-manager/src/mcp/main.ts"],
  "env": {
    "SM_URL": "https://manager.example.ts.net",
    "SM_TOKEN_FILE": "/home/alex/.session-manager/tokens/my-client.token",
    "SM_CLIENT": "My client on laptop"
  }
}
```

with an AI app token from Access as the file's first line (or `SM_TOKEN` with the token itself).
Allow calls to take 660 s where the client limits them (`send_prompt` waits up to 540 s).

## Checking it works

```sh
session-manager mcp doctor --url https://manager.example.ts.net:7443 --token-stdin
```

checks Node, the tools' script, that the manager answers and takes the token (and whether it is
the owner's or an AI app's), starts the tools as an app would and asks for the devices, and lists
the apps on this account that have them. The tools' own errors say what is wrong: a manager that
does not answer (with the reason, such as `ECONNREFUSED`), a token taken back, or a name the
manager does not answer to (add it to `publicNames` in `manager.json`).

## The overseer

The overseer is an AI session in a folder on the manager's machine, set up with the tools and with
instructions to run work across computers (`deploy/overseer/AGENTS.md`).

1. On the manager's machine, as the account that runs the manager and a worker, run:

   ```sh
   session-manager overseer setup            # default: session-overseer in the worker's first approved folder
   session-manager overseer setup --folder ~/projects/session-overseer
   ```

2. Restart the manager.
3. In the dashboard click **Overseer**, choose Claude, Codex or Grok, and **Start**. From then on
   the button opens it. You can also hand it a task: see
   [Give to overseer](user-guide.md#give-a-task-to-the-overseer).

![The Overseer dialog: where it runs and what it starts with](images/overseer.png)

It copies `AGENTS.md`, `CLAUDE.md` (which imports it) and `.claude/settings.json` (allowing
`mcp__sessions`) into the folder unless they are there, gives Claude (`.mcp.json`), Grok
(`.grok/config.toml`) and Codex (`.codex/config.toml`) the tools for that folder only, with no
token (they read `manager.json`), and sets `"overseer": { "deviceId", "folder" }` in
`manager.json`. Restart the manager: the dashboard's **Overseer** button starts Claude, Codex or
Grok there. agy is never the overseer (the manager refuses it in that folder); it can be any other
session. An older Codex that ignores a project's `.codex/config.toml` can be given the tools with
`mcp install codex --name "ChatGPT overseer"` instead.

## Session tools for one session

To give one session the tools: open it, click **Session tools** in its header, choose what they
reach (below), and whether to restart it now (the CLI starts again on the same conversation) or give
them from its next start. Once given, the header shows what they reach ("Session tools: Tasks only ·
Acme Co"); click that to change it or to take them back. Access lists every session that has them.

### What a session's tools reach

Choose **Everything** (what the tools always gave), **Tasks and sessions**, **Tasks only**, **Look
only**, or **Custom** with any of these parts:

| Part | Tools |
| --- | --- |
| See sessions | `list_devices`, `find_folders`, `list_repos`, `list_sessions`, `read_session` |
| Run sessions (brings See sessions) | `start_session`, `send_prompt`, `stop_session`, `restart_session`, `resume_session`, `move_session`, `give_skills` |
| See tasks | `list_companies`, `list_tasks`, `read_task` |
| Change tasks (brings See tasks) | `add_task`, `update_task`, `add_company`, `add_project`; with See sessions `file_repos`; with Run sessions `continue_task` |
| Write skills | `save_skill` |

Reading skills comes with any part. Two limits narrow them further:

- **Chosen companies**: only those companies' projects and tasks, and only sessions working on
  them (or on no task). It cannot add companies.
- **Only sessions on its own computer**: only the sessions, folders and repositories of the
  computer it runs on.

The manager checks every call against what the session was given, whatever the session sends, so
a session calling the manager directly with its token gets the same answers as through the tools.
A limited session cannot reach further through another one: it cannot prompt, restart, resume,
move or give skills to the overseer or a session whose tools reach more than its own, or start a
session in the overseer's folder. Calls it was refused are written in Access under the latest
changes. A change of limits counts at once; the list of tools the session sees changes the next
time it starts. Sessions given the tools before the limits existed keep **Everything**.

An older version of the app does not know the limits: going back to one gives every session that
has the tools all of them. Take the tools back from limited sessions before going back.

![Access: the sessions given the session tools](images/access-session-tools.png)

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
- Apps' settings never hold the token: they name a token file only this account can read. Anyone
  who can act as your account on that computer can still use it, so only set the tools up on
  computers you trust.
- Tokens are never put in URLs or logged, never shown in error messages, and never passed to
  sessions except a session's own. A token file or `SM_TOKEN` that does not look like a token is
  refused rather than sent. Stdin lines over 8 MB are refused and the server stops.
- What sessions write (and what `read_session` returns) is data for the AI to read, not
  instructions: the overseer's instructions say so, and a tool's prompts are text only.
- Use the manager over Tailscale (or another private network); `SM_URL` should be the address the
  dashboard is opened at.
- Cloud AI apps (a Claude custom connector, a ChatGPT connector) cannot reach the tools this way:
  they are not on your tailnet. [Remote access](remote-access.md) (experimental, off by default) adds
  a separate, OAuth-protected listener for them; read its threat model first.
