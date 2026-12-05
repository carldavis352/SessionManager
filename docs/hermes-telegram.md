# Hermes Agent and Telegram

Run your AI sessions from a chat app. Hermes Agent can talk
to you on Telegram (and on other chat apps it supports). Give it the Session Manager
[session tools](mcp.md) and you can message it from your phone to:

- see which computers and sessions you have, and what each is doing,
- start a session on a computer,
- send a prompt to a session and read the reply,
- stop a session.

Everything it does shows in the dashboard, named "Hermes on Telegram", so you can always see what it
did and take its access back.

## What you need

- Session Manager running, with at least one computer joined ([installing](install/README.md)).
- Hermes Agent installed on a computer that is on your Tailscale
  network, and working (`hermes` runs there). The session tools run on that same computer, so it also
  needs Node.js 24 and a copy of Session Manager: a computer that already has a worker has both.
- A Telegram account on your phone.

## Set it up

### 1. Make a Telegram bot

1. In Telegram, search for **@BotFather** (the official bot for making bots) and open it.
2. Send `/newbot`.
3. Give the bot a name (shown in chats, e.g. `Sessions`) and then a username that ends in `bot`
   (for example `alex_sessions_bot`; it has to be unique).
4. BotFather replies with a **token**, a long line like `123456789:AA...`. Copy it. Anyone with this
   token can control the bot, so keep it private, like a password.

### 2. Find your own Telegram user ID

The bot must answer only you. Telegram identifies you by a number. Message **@userinfobot** (or any
"what is my ID" bot) and it replies with your numeric ID, for example `123456789`. Note it down.

### 3. Connect Hermes to the bot

On the computer where Hermes runs:

```sh
hermes gateway setup
```

The setup asks which chat app to use. Choose **Telegram**, paste the bot token, and, when it asks who
may talk to the bot, give your own numeric user ID and nobody else's. (The questions can differ a
little between Hermes versions; the idea is always the same: the token, and the people allowed.)

Then start the gateway as Hermes tells you, and send your bot a message such as "hello" to check
that it answers.

### 4. Give Hermes the session tools

On the same computer, from the Session Manager folder (or wherever `session-manager` is installed):

```sh
read -rs TOKEN          # paste the token (it is not shown) and press Enter
echo "$TOKEN" | session-manager mcp install hermes --url https://manager.example.ts.net:7443 --token-stdin --name "Hermes on Telegram"
unset TOKEN
```

The token goes in on standard input, so it never appears on a command line or in your shell history
(see below for which token). On Windows, save the token in a file only you can read and use
`... --token-stdin < token.txt`, then delete the file.

This does three things for you: it checks that the manager answers at that address, it gives Hermes an
**AI app token** of its own named "Hermes on Telegram" (stored in a private file, never on a command
line), and it runs Hermes's own `hermes mcp add sessions ...` to register the tools. If `hermes` is not
on the PATH, the command prints the line to run and the `config.yaml` entry to add by hand. The
details are in [Hermes in the tools guide](mcp.md#hermes-agent-and-its-telegram-gateway).

**Which token to paste.** The easiest is the **dashboard token**: the command then makes the AI app
token for you. Or make the token yourself: in the dashboard open **Access**, type the name `Hermes on
Telegram` under **AI apps**, click **Make token**, and paste that.

![Access, AI apps: a token for one app, shown once](images/access-ai-apps.png)

### 5. Restart Hermes and try it

Restart Hermes and its gateway so they pick up the tools. Then check from the computer:

```sh
session-manager mcp doctor --url https://manager.example.ts.net:7443 --token-stdin
```

and from Telegram, message your bot: `list my computers`.

## Example conversations

These are made up, with invented computers.

**What is going on?**

> **You:** what is running?
>
> **Hermes:** 4 sessions are running.
> - Checkout validation (Claude on laptop): waiting for you to approve a command
> - Release notes v2.3 (Codex on laptop): working
> - Dark mode toggle (Claude on workstation): working
> - Overseer (Claude on cloud-vm): idle
>
> mini-pc is offline; its nightly update will resume when it is back.

**Start work somewhere.**

> **You:** on pi-kitchen, start a Claude session in kitchen-display and ask it to add a night mode to the weather widget
>
> **Hermes:** Started "Night mode for the weather widget" (Claude on pi-kitchen). I will tell you what it says.
>
> **Hermes:** It replied: "Done. The widget now switches to a dim palette between 22:00 and 06:00." Two files changed.

**Prompt, and a session that is waiting for you.**

> **You:** tell Checkout validation to also check the messages on a small screen
>
> **Hermes:** That session is waiting for an approval in its terminal, so typing there would answer
> it. I held your message instead; it is sent as soon as you answer. You can see and cancel it in
> the dashboard.

That last one is deliberate: a session that asks "Do you want to proceed?" is answered by whatever key
arrives next, so tools never type into one. You answer it yourself, in the dashboard or from your
phone ([Needs you](user-guide.md#needs-you)), and the held message goes through.

![The checkout session waiting, with a held message from Hermes on Telegram](images/session-terminal.png)

**Stop something.**

> **You:** stop the dark mode session
>
> **Hermes:** Stopped "Dark mode toggle" on workstation.

## What it can and cannot do

It can use any of the [session tools](mcp.md#what-the-tools-can-and-cannot-do): list computers,
repositories, companies, tasks and sessions; read a session's summary and latest messages; start,
prompt, stop, restart, resume and move sessions; add tasks. It cannot:

- open or type into your terminals (tmux, PowerShell), or press keys,
- delete sessions, tasks or companies,
- touch your password, your tokens or the dashboard's settings,
- start anything outside the folders each computer approves.

## Keep it safe

A chat message becomes a prompt to an AI that can run commands on your computers, so treat the bot
like a key.

- **Allow only yourself.** In `hermes gateway setup`, list only your own numeric Telegram ID. If the
  bot answers a stranger, they can start and prompt sessions on your computers. Do not add the bot to
  group chats.
- **Keep the bot token private.** If it leaks, make a new one with @BotFather (`/revoke`, then
  `/token`) and run `hermes gateway setup` again.
- **Its access is one token, and you can take it back.** Under **Access → AI apps**,
  "Hermes on Telegram" is listed with when it was last used. **Take back** cuts it off at once. Make
  the token for this one purpose; do not reuse another app's.
- **It has its own name in the dashboard.** What Hermes did is listed under Access as changes made
  by "Hermes on Telegram", and its sessions show who started them.
- **Give it the narrowest reach that works.** The AI app token can do what the dashboard can except
  change your password or tokens. If you only want to read, tell Hermes so in its own instructions,
  or leave the tools off the bot.
- **Run Hermes only on a computer you trust.** The token's file is readable by that computer's user.
- **The manager stays private.** Hermes reaches the manager over your Tailscale network; the manager
  is not opened to the internet for this. (Cloud AI apps that are not on your network need
  [remote access](remote-access.md), which is experimental and off by default. Hermes does not.)

## Other chat apps

Hermes Agent's gateway supports other chat apps besides Telegram (`hermes gateway setup` lists the
ones your version has). The session tools are the same whichever you pick: install them once with
`session-manager mcp install hermes`, and every chat the gateway serves can use them. The same
safety rules apply to each: allow only your own account, keep the app's token private, and watch
under **Access** what the tools did.
