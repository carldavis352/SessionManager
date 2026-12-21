# User guide

How to use the Session Manager dashboard, step by step. If you have not installed it yet, start with
the [installation overview](install/README.md).

Every picture shows invented data: computers called `workstation`, `laptop` and `pi-kitchen`, a
company called Acme Co, and a user called `alex`.

- [The words used here](#the-words-used-here)
- [Signing in](#signing-in)
- [The session list](#the-session-list)
- [Starting a session](#starting-a-session)
- [Terminal or chat](#terminal-or-chat)
- [Prompts and attachments](#prompts-and-attachments)
- [Voice](#voice)
- [Needs you](#needs-you)
- [Held prompts](#held-prompts)
- [Stopping, restarting, resuming, moving and forking](#stopping-restarting-resuming-moving-and-forking)
- [Names, pins and groups](#names-pins-and-groups)
- [Summaries and Ask](#summaries-and-ask)
- [Documents a session wrote](#documents-a-session-wrote)
- [Repos](#repos)
- [Companies, projects and tasks](#companies-projects-and-tasks)
- [Give a task to the overseer](#give-a-task-to-the-overseer)
- [Skills](#skills)
- [Roles](#roles)
- [Models](#models) and [CLIs](#clis)
- [Explorer and Artifacts](#explorer-and-artifacts)
- [Access](#access): [password](#password) · [AI apps](#ai-apps) · [sessions given the tools](#sessions-given-the-session-tools) · [browsers](#browsers-signed-in) · [computers](#computers-and-pairing) · [remote AI](#remote-ai-connections)
- [On a phone](#on-a-phone)
- [Troubleshooting](#troubleshooting)

## The words used here

| Word | Meaning |
| --- | --- |
| **Manager** | The program that serves this dashboard and keeps the database. It runs on one computer that is always on. |
| **Computer**, **device** | Any computer with a **worker** on it. The worker starts the AI programs there and reports what they do. |
| **CLI** | An AI program that runs in a terminal: Claude Code, Codex, Grok, Antigravity (`agy`) or Hermes Agent. |
| **Session** | One run of a CLI on a computer, in a folder. It has a terminal, a conversation (the **chat**) and a status. |
| **Terminal** | A plain command line on a computer (tmux on Linux and macOS, PowerShell on Windows), for you only. |
| **Overseer** | An AI session on the manager's computer that can start and follow other sessions for you. |
| **Skill** | Instructions you keep, to give to sessions ("how we deploy"). |
| **Token** | A secret that lets one program in: one per computer, per AI app, per browser and per session. |

## Signing in

1. Open the dashboard's address in a browser, for example `https://manager.example.ts.net:7443`
   (your own address is in the [installation guide](install/manager.md)). You must be on your
   Tailscale network: from anywhere else the address does not answer, by design.
2. Type your **password** and press Enter. Until you set one, the page asks for the **dashboard
   token** the installer showed you. (Set a password first thing: see [Password](#password).)

![The sign-in page](images/sign-in.png)

On a phone it looks like this:

<p><img src="images/phone-sign-in.png" alt="The sign-in page on a phone" width="220"></p>

The browser then stays signed in for 90 days of use. **Access** lists every browser that is signed
in, and lets you sign any of them out.

## The session list

The left side lists your sessions. Three buttons choose how:

- **Devices**: each computer with its sessions underneath. A green dot means it is online.
- **Groups**: your own groups first (see [Names, pins and groups](#names-pins-and-groups)), then the
  computers, with the sessions that are in no group.
- **Recent**: every session in one list, the latest active first.

![The session list, by device](images/sessions-devices.png)

Above the list:

- **Search** finds a session by part of its ID, its name or its folder. Enter opens the first match;
  Esc clears it.
- **Hide stopped sessions** tucks away the ones that ended.
- **Order** puts running sessions first, or the most recently active first.
- **Select** lets you tick several sessions to move them into a group or remove them together.

A session that waits for you is also listed at the very top, under **Needs you**, and the top bar
counts them ("1 needs you"). Sessions you pinned are under **Pinned**.

![The list by your own groups](images/sessions-groups.png)

![All sessions in one list, the latest first](images/sessions-recent.png)

What the coloured word beside a session means:

| Word | Meaning |
| --- | --- |
| **Working** | It produced output a moment ago. |
| **Idle** | It is running and waiting for your next prompt. |
| **Needs you** | Its terminal waits for a key (an approval, a yes or no). See [Needs you](#needs-you). |
| **Device offline** | Its computer is not connected right now. Prompts you send wait until it is back. |
| **Interrupted**, **Resumes when device is back** | The computer or its worker went down while it ran. It resumes by itself when the computer is back. |
| **Exited**, **Stopped** | It ended on its own, or you stopped it. You can resume it. |
| **view only** (a tag) | It was started outside the app, so you can watch it but not type into it. **Take over** reopens it here. |

## Starting a session

1. Click **New session** (top right).
2. Choose the **Device** (computer) and the **CLI** (the AI). Only the AIs installed on that computer
   are offered. Choose **Terminal** instead for a plain command line.
3. Choose the **Model** and **Effort**, or leave them: they start as set under [Models](#models).
4. Choose the **Folder** the session works in. It has to be inside a folder that computer approved
   (shown under the box). **Browse** lets you pick one. **+ Another folder** lets a session work in
   several repositories at once.
5. Optionally give it a **Name**, add **Skills**, and type a **First prompt**.
6. For Claude, tick **Remote Control** to also follow and answer it at claude.ai/code and in the
   Claude app (see [Remote Control](#remote-control)). It starts ticked on a computer where you
   chose that under [CLIs](#clis).
7. Click **Start**. The session opens, with its terminal.

![The New session dialog](images/new-session.png)

Other places that start a session: **New session here** on a repository (in [Repos](#repos)), **Run**
on a task ([Companies](#companies-projects-and-tasks)), and the **Overseer** button.

## Terminal or chat

A session has two views of the same thing, in tabs above it.

**Terminal.** The live terminal of the AI program, exactly as it looks on its computer. Click in it
and type. The row of keys under it (arrows, Enter, Esc, Tab, Ctrl+C) is for a phone's keyboard.
**Copy text** opens the screen as plain text you can select.

![The terminal of a session that asks for approval](images/session-terminal.png)

**Chat.** The conversation as clean text: your prompts, the AI's answers (with code blocks, lists and
links), and, between them, a folded line for the steps it took ("Read 2 files, ran a command").
Click a line to open it: each step shows what it ran and what came back, and edits show the lines
added and removed.

![A session's chat, with the steps it took opened](images/session-chat-steps.png)

Above the chat: **Only code blocks** shows just the code the AI wrote, **Copy chat** copies the whole
conversation as Markdown, and **Download** saves it as a file. Point at one of the AI's replies and
choose **Fork from here** to start a new session that continues from that point.

The chat is read from the AI program's own record of the conversation, so it appears for CLIs the
app understands, and a session started outside the app has no chat until you take it over.

## Prompts and attachments

The prompt box is under every session. Type a prompt and press **Ctrl+Enter** (or click **Send**).

- **Attach** (the paperclip) adds a picture or file. You can also paste a picture, or drop files on
  the box. The file is saved on the session's computer and its path goes into your prompt, so the AI
  can read it. Where they are saved is shown under the box (**Change** picks another folder).
- If the computer is offline, the prompt is kept ("1 queued") and delivered when it returns. A
  queued prompt can be cancelled.
- The prompt goes into the AI program's input as if you had typed it, then Enter.

![A prompt with a picture attached](images/prompt-attachment.png)

## Voice

You can speak to a session instead of typing, and hear its replies. This works for a session on any
computer: the browser you are using does the listening and the speaking, and the session gets your
words as an ordinary typed prompt.

1. Open the session and press the **microphone** next to **Attach**. The first time, the browser asks
   whether the page may use the microphone.
2. Speak. Your words appear in the prompt box as you go, so you can see what will be sent.
3. Say **"send it"** at the end. The phrase is not sent, only what came before it. A pause never
   sends anything in this mode, so you can stop to think in the middle of a prompt.
4. With **talk mode** on (the default), it waits while the session works. When the turn ends it reads
   the reply aloud, then listens for your next prompt. Code, tables and web addresses are named, not
   read out, and a long reply stops after a while and says the rest is in Chat.

If the session asks a question (it **needs you**), the question and its choices are read aloud. Say
the number ("one", "option two") or the choice's words, or "yes" or "no".

Things you can say at any time:

| Say | What happens |
|---|---|
| "send it" | Sends what you said (the phrase can be changed under **Options**). |
| "scratch that" | Clears what you said for this prompt. |
| "read that again" | Reads the last reply again. |
| "stop listening" | Turns voice off. |

The line under the prompt box shows what voice is doing, with **Options** and **Stop**. Press the
microphone while a reply is being read to stop reading and talk at once.

**Options** (kept by this browser only):

- **Send what I said:** on the send phrase, when you stop talking for a number of seconds (a
  countdown shows, and **Wait** holds it this once), or whichever comes first.
- **Read each reply aloud** (talk mode). Turn this off to use voice only to type.
- **Voice** and **Speed** for reading aloud, with **Try the voice**.

What it needs:

- **The dashboard opened over HTTPS**, such as your `tailscale serve` address
  (`https://manager.example.ts.net`). Browsers only allow the microphone on secure pages, so a plain
  `http://` address cannot use it.
- **Chrome, Edge or Safari**, on a computer or a phone. Firefox cannot turn speech into text.
- **The page kept open.** A phone's screen is kept on while voice is on; if the page is put in the
  background, listening stops until you come back.

Your speech is turned into text by the browser's own service: Google's for Chrome, Apple's for
Safari, Microsoft's for Edge. It does not go through the manager. Replies are read aloud by the
voices on your device.

## Needs you

AI programs stop and ask before they run a command or change a file. When a session's terminal waits
for a key press, the dashboard notices: its status turns **Needs you**, it moves to the top of the
list, the browser's tab title shows a count ("(1) …"), and on a phone a **needs you** button appears
at the top.

To answer, open the session and choose the **Chat** tab. Under the conversation is the question as
the terminal shows it, with a button for each answer:

1. Read the question: here it is a command the AI wants to run.
2. Click the answer: **1. Yes**, **2. Yes, and don't ask again…** or **3. No…**. The arrow, **Enter**
   and **Esc** buttons are there for menus that need them.
3. The status goes back to Working. If it does not clear, open the **Terminal** tab and answer there.

![The question, with an answer button for each choice](images/session-needs-you.png)

## Held prompts

Typing a prompt into a terminal that waits for a key would answer the question with it. So when a
session needs you, a prompt sent to it (by you, an AI app or the overseer) is **held**, not typed.
The held prompt is shown under the terminal, with who sent it, and a **Cancel** button. As soon as
you answer the question it is sent.

## Stopping, restarting, resuming, moving and forking

The buttons in a session's header, left to right:

| Button | What it does |
| --- | --- |
| **Resume** | Starts a stopped or exited session again, on the same conversation. |
| **Stop** | Ends it (after asking). What it was doing is cut off. |
| **Restart** | Stops it and starts it again on the same conversation (for a new CLI version, or new tools). |
| **Model** | Chooses the model and effort it goes on with, and restarts (or resumes) it on the same conversation with them. See below. |
| **Remote Control** | Claude only: turns [Remote Control](#remote-control) on or off, and restarts (or resumes) it on the same conversation. |
| **Move** | Continues its work on another computer, or with another CLI (Claude to Codex or Grok). See below. |
| **Session tools** | Gives this one session the [session tools](mcp.md#session-tools-for-one-session). |
| **Skills** | Gives it [skills](#skills). |
| **Role** | Gives it a [role](#roles), or forgets the one it has. |
| **Rename**, **Copy ID** | Your own name for it; its ID, to give to an AI app or the overseer. |
| **Groups**, **Files** | Put it in groups; show the files it changed where it works. |
| **Remove** | Deletes it from the list (only a session that is not running). |

![A session's header buttons](images/session-actions.png)

**Its model and effort**: the header shows what it runs with, as its conversation last says; changing
it in its terminal (`/model`, `/effort` in Claude Code) shows there too, and a restart or resume
goes on with that rather than what it was started with. To choose others, click **Model**, pick the
**Model** and **Effort**, and **Restart with it** (or **Resume with it** for a stopped session).

**Move a session to another computer, or to another CLI**:

1. Open the session and click **Move**.
2. Choose the **Device** (its own, to stay on this computer) and the **CLI** (Codex or Grok to
   switch from Claude), and a **Folder** there (leave it empty for the same folder).
3. Optionally write a **note for the new session**, and leave **Stop it on …** ticked to end the old
   one.
4. Click **Move**. A new session starts there, given the last messages of the old one, its role and
   skills, and a copy of the documents it wrote (in its own **Docs**); the conversation itself stays
   where it was.

![Moving a session to another device](images/move-session.png)

### Remote Control

Claude Code's Remote Control lets you follow a session and answer it at claude.ai/code and in the
Claude app on your phone, as well as here. A session started with it:

- is listed there under the **Name** you gave it here (or a name Claude picks when it has none);
  after **Rename**, the new name shows there from its next restart or resume;
- gets it again on every restart and resume, including the ones after its computer restarts;
- shows **Remote Control: open in Claude** under its name while it runs, a link to it there.

Whether a computer's Claude sessions start with it is set on Claude's line under [CLIs](#clis)
(**New sessions start with Remote Control**). Whoever starts a session can still choose: the
**Remote Control** box in New session, `remote_control` in the session tools' `start_session`, or
your choice passed to the overseer. A moved or forked session keeps it where the new one can have
it.

It needs Claude Code signed in with a claude.ai plan. Where the app on that computer is too old, the
box is not offered and the Remote Control button says why. A Claude Code too old for it starts
without it and says so in its terminal; it gets it again once Claude Code is updated.

Turning it on or off for a session that already exists is yours alone: AI apps and sessions with the
session tools can choose it when they start a session, but not change it afterwards.

**Take over** (for a session you started outside the app, in its own window): click **Take over** to
close it there and reopen the same conversation here, where you can type into it.

## Names, pins and groups

- **Rename** gives a session your own name, shown in place of its title (double-click the title does
  the same). Leave it empty to go back to the title.
- The **pin** beside the title keeps a session at the top of the list, under **Pinned**.
- **Groups** puts a session in groups of your own, from any computers: click **Groups**, tick or add
  groups, **Save**. Groups can sit inside other groups. Use **New group** above the list to make one,
  and drag a session onto a group to add it.

![The Groups dialog](images/session-groups.png)

## Summaries and Ask

The **Summary** tab shows a short running summary of what the session is doing and what is next, so
you can pick it up later, perhaps on another computer. Click **Update summary** to refresh it.
Under it, **Ask about this session** answers a question from the summary and the latest messages.

![A session's summary and the box to ask about it](images/session-summary.png)

**Ask** (top right) asks about all your sessions at once: "Is anything waiting on me?" Untick **Only
the session that is open** to ask about everything.

![Asking about all sessions](images/ask.png)

Summaries and answers are written by an AI program on the manager's computer (shown at the top of the
Ask box: Claude Code signed in there). Conversations are sent to it with secrets taken out. If no AI
is set up there, these buttons say so. Under **Models** you can turn on summaries made on their
own once a session has gone quiet.

## Documents a session wrote

A session can write documents for you (a report, notes, a plan) in a folder of its own. They appear
in its **Docs** tab, which you can read, copy or download.

![The Docs tab of a session](images/session-docs.png)

## Repos

**Repos** lists every git repository in the folders your computers approved, grouped by company and
project. A repository on several computers is shown once, with a line for each copy: which computer,
which branch, how many files changed, whether commits are waiting to be pushed ("↑1") or to be
pulled ("↓2").

![Repositories on every computer](images/repos-list.png)

1. Click a copy to open it. The top shows where it is, its branch, and **Fetch**, **Pull**, **Push**
   and **New session here** (which starts an AI in that folder).
2. **Changes** lists the files with uncommitted changes. Click one to see its lines: green added,
   red removed. Click or drag over the **line numbers** to leave lines out of the commit; the box on
   each block takes or leaves the whole block.

   ![A change, with one line left out of the commit](images/repos-diff.png)

3. To commit, tick the files, type a **Summary** (and a Description), and click **Commit**. **Write
   with AI** drafts the message from what you chose. Only what you chose goes in.

   ![Changes, with the commit box](images/repos-changes.png)

4. **Files** (and **Go to file…**, Ctrl+P) opens any file in an editor. Edit and **Save** (Ctrl+S);
   a save is refused if the file changed on the computer meanwhile.

   ![The file editor](images/repos-editor.png)

5. The **Branch** button opens the branches: switch to one, or make a new one. If files have
   changes, you choose to leave them on the branch you are on or bring them along.

   ![Switching branches](images/repos-branches.png)

6. **Compare** shows what one branch has that another does not, as a pull request would.

   ![Comparing two branches](images/repos-compare.png)

7. **History** lists the commits, the ones not pushed yet marked.

   ![The history of a branch](images/repos-history.png)

The layout button (three lines) switches between all sections on one page and one at a time.
Repositories are put into companies under [Companies](#companies-projects-and-tasks).

## Companies, projects and tasks

**Companies** is a board of work.

1. Click **New company** and name it. Add its **repositories** (the list at the bottom of its page,
   or from a repository in Repos), and **New project** for each thing it is working on.
2. Click **New task**: a title, what needs doing, its project, status and repositories.
3. Tasks sit in columns: **To do**, **In progress**, **In review**, **Done**. Drag a card between them.
4. Click **Run** on a card (or in the task) to start an AI session for it, in the task's repositories.
   The session is noted on the task and the task moves to **In progress**. The task's text, your
   **task instructions** and a report form are added to the prompt, and the session's **report**
   lands on the task as a note. A finished task moves to **In review**.

![The board of Acme Co](images/companies-board.png)

Click a task to open it:

![A task, with its session and its report](images/task-dialog.png)

In the open task, each session working on it has buttons: **Open**, **Continue** (send it more to
do), **Ask for report**, **Summary**, **Move** and **Take off**. **Review with AI** has another AI
check the work. **Keep it working until it is finished** tells a session that stops before it reports
to carry on. **Skills every session for it gets** adds [skills](#skills). Notes can be marked as
context, which is given to every session for the task.

**Sort them with AI…** suggests which company and project repositories in none belong to; nothing is
filed until you accept. **Task instructions…** is the text every task session is told.

The boards can wear a theme of your own (colors, shapes, column names, a logo), set under
**Appearance** on a company's page: see [Board themes](board-themes.md).

## Give a task to the overseer

The overseer is an AI session on the manager's computer that can see every computer and session,
start sessions where they fit, follow them up, and tell you what happened. Set it up once
([the overseer](mcp.md#the-overseer)); then:

1. Open a task in To do and click **Run**.
2. Choose **Give to overseer** at the top of the dialog.
3. Pick a computer, AI, model and effort, or leave them as **Let the overseer choose**. Add to the
   task text if you like.
4. Click **Give to overseer**. It starts the session, follows it until it reports, answers what it
   can, and moves the work to another computer if one goes down.

![Giving a task to the overseer](images/give-to-overseer.png)

The **Overseer** button in the top bar opens the overseer itself, or starts it where you chose.

![The Overseer dialog](images/overseer.png)

## Skills

A skill is instructions you keep for a kind of work, given to a session in its prompt.

1. Click **Skills** (top bar), then **New skill**.
2. Give it a **Name**, **What it is for**, and the **instructions**. **Write with AI** drafts or
   improves them; **Import…** fills them from a SKILL.md file, or from a skill folder as a zip (see
   below).
3. If you like, choose a version just for one CLI in the list above the box (**Claude (its own)**,
   Codex and so on); a session gets the version for its CLI, else the general one.
4. **Save**.

![The skills editor](images/skills.png)

Give skills to a session when you start it, with **Skills** in its header, on a task (every session
for it gets them), or to the overseer ("Skills it always has"). Skills an AI app wrote through the
tools are marked with its name; only you can change or delete a skill.

### Skills with files

A skill folder (as Claude Code writes them: `SKILL.md` beside scripts, references or templates) can
be imported whole as a zip, with **Import…**. Its `SKILL.md` fills the name, what it is for and the
instructions, and the other files are kept with the skill; the editor lists them, and **Remove the
files** takes them off.

When a session is given the skill, its worker puts the files in a hidden `.skills` folder inside
that session's own documents folder (one the CLI already works in), before the session is told
where they are. They do not show in its Docs tab, and they are removed with the session. This works
for every CLI, on computers whose app is up to date; a session on an older one is told the files are
missing.

- A zip may hold up to 200 files and 8 MB (unpacked). Its `SKILL.md` must be at its top, or in the
  one folder everything is in.
- Only plain files are taken: no links, nothing encrypted, no paths leading outside the skill's
  folder or that a system cannot use.
- Only you can add files to a skill: they are things a session may open and run, so look at a
  zip's scripts before you import it.

## Roles

A role is how a session works: your standing instructions ("you lead the project: plan, split the
work into tasks, hand them to other sessions, review what comes back"), with the skills and the
[session tools](mcp.md#what-a-sessions-tools-reach) that work needs.

1. Click **Roles** (top bar, or **⋯** on a phone), then **New role**.
2. Give it a **Name**, **What it is for** and the **Instructions**, and choose the **Skills it
   gives**. **Write with AI** drafts or improves the instructions from the name and what it is for;
   **Import…** fills them from a Markdown file (an agent's `.md`, as Claude Code writes them, fills
   the name and what it is for from its header too).
3. Tick **Give it the session tools** to choose what they reach, or leave it unticked for
   instructions only.
4. **Add role**.

Give a role when you start a session (**Role** in New session: its instructions go first in the
first prompt, and the session starts with its tools), or to a running one with **Role** in its
header: the instructions are sent in a prompt of their own, its skills and tools are given, and the
session carries on with what it was doing. A role that gives the tools works only for Claude and
Codex sessions. Moving a session takes its role along. Only you, signed in on the dashboard, can
write roles or give them.

## Models

**Models** sets the model and effort each CLI starts with. A computer whose CLI lacks the model
uses the CLI's own. A session can still choose its own in **New session**. At the bottom you can
turn on summaries made on their own and replacing old messages by the summary.

![Default models for each CLI](images/models.png)

## CLIs

**CLIs** lists, for each computer, every AI program: its version, whether a newer one is out, and
whether it is signed in (and as whom). Under them, whether git can reach GitHub with a login, and
the GitHub CLI. A red count on the button means something needs attention (a CLI signed out, or an
update waiting). The workers check at start and every hour; **Check now** asks again. To sign in or
update, run what it says on that computer, in a terminal. On Claude's line, **New sessions start
with Remote Control** sets whether that computer's Claude sessions start with
[Remote Control](#remote-control).

![The AI programs on each computer](images/clis.png)

## Explorer and Artifacts

**Explorer** looks at the folders and files on a computer you approved (and the folder where your
attachments are saved): open folders, find files by name, **Copy path**, or **Put in prompt** to
give a path to the open session. It only shows what is inside the approved folders.

![The Explorer](images/explorer.png)

**Artifacts** lists the pages Claude published on claude.ai that your sessions mentioned, each with
the session that made it. A link opens it on claude.ai in a new tab, where you must be signed in.

![Artifacts mentioned by sessions](images/artifacts.png)

## Access

**Access** (top bar) is where you control who and what can use the dashboard. It is one page with
several parts.

### Password

1. Click **Access**, find **Password**, type a new password (at least 8 characters), **Save**.
2. Sign in with it from now on. Setting it signs out the other browsers. The dashboard token keeps
   working, for when you forget it, so keep that private.

![Access: the password](images/access-password.png)

### AI apps

An AI app (Claude Desktop, Claude Code, Codex, Hermes) gets its own token to use the
[session tools](mcp.md).

1. Under **AI apps**, type a name ("Claude Desktop on laptop") and click **Make token**.
2. Copy the token now; it is shown once. The app's settings (shown below it) use it.
3. To cut an app off, find it in the list and click **Take back**.

![Access: AI apps](images/access-ai-apps.png)

### Sessions given the session tools

Lists the sessions you gave the tools to (**Session tools** in a session's header), each with its own
token. Take one back here or on its page.

![Access: sessions with tools](images/access-session-tools.png)

### Browsers signed in

Each browser that signed in, with when it expires. Sign any out. A browser you sign out has to
sign in again.

![Access: browsers](images/access-browsers.png)

### Computers and pairing

Each computer's worker has a token of its own, made when it joined. A computer waiting to join shows
as a bar across the top with **Approve** and **Turn away** (this happens with the older shared-token
way of joining; with a pairing code it joins at once).

![A computer waiting to join](images/computer-waiting.png)

To add a computer:

1. Under **Computers**, type its name (`pi-kitchen`) and click **Add a computer**.
2. A pairing code appears, with the command for **Windows**, **Linux or Raspberry Pi** and
   **macOS**. The code works once, for 15 minutes, and only for a computer new to the manager.
3. Run the command on the computer. It asks for the code. See the guides for
   [Windows](install/worker-windows.md), [Linux and Raspberry Pi](install/worker-linux.md) and
   [macOS](install/worker-macos.md).

![Adding a computer with a pairing code](images/access-add-computer.png)

Under the code are the computers that joined. **Re-pair** makes a code for one that lost its token;
**Take back** cuts a computer off at once (it has to join again).

![The computers that joined](images/access-computers.png)

### Remote AI connections

Experimental, off unless you turn it on: lets cloud AI apps (a Claude connector) reach the session
tools over the internet, with each connection approved here by you. Read [Remote
access](remote-access.md) first.

![Access: remote AI connections](images/access-remote.png)

## On a phone

Open the same address on your phone. The layout becomes one thing at a time: the list, then a session
with **‹** to go back. The top bar shrinks to a **needs you** button, **New session**, and **⋯**,
which holds Skills, Models, CLIs, Access, Ask and the views.

<p>
  <img src="images/phone-sessions.png" alt="The session list on a phone" width="220">
  <img src="images/phone-chat.png" alt="A chat on a phone" width="220">
  <img src="images/phone-needs-you.png" alt="A question to answer on a phone" width="220">
  <img src="images/phone-menu.png" alt="A session's menu on a phone" width="220">
</p>

- The **⋯** beside a session's title opens its menu: Stop, Restart, Move, Skills, Rename, Groups,
  Files, Copy chat and the rest of the header buttons.
- Answer **Needs you** questions from the Chat tab with the buttons; the terminal tab has a key row.
- Attach a picture with the paperclip (it opens your photos and camera).

**Install it as an app** so it opens full screen like any other app:

1. Open the dashboard at its **https** address (`https://manager.example.ts.net:7443`, set up with
   `tailscale serve --https`; see [Tailscale](install/tailscale.md)). A phone only installs a page
   served over https. Open it by its full name.
2. On Android (Chrome): menu ⋮ → **Install app** (or **Add to Home screen**). On an iPhone
   (Safari): the share button → **Add to Home Screen**.
3. Open it from the new icon. It is called "Sessions".


## Troubleshooting

**Run `session-manager doctor` first** on the computer with the problem. It checks Node.js, the
settings, whether the manager answers, Tailscale, the AI programs and the service, line by line.

| Problem | What to try |
| --- | --- |
| The dashboard does not open. | Is Tailscale connected on this computer? Is `tailscale serve status` on the manager listing the port? Use the address as the installer printed it. A name the manager does not know is refused: add it to `publicNames` in `manager.json`. |
| Signing in says `{"error":"Not from this page"}`. | The dashboard is behind an HTTPS reverse proxy on another computer: list its address in `trustedProxies` in `manager.json` (see [Behind a reverse proxy on another computer](install/manager.md#behind-a-reverse-proxy-on-another-computer)). |
| The password is refused. | Passwords are case sensitive. After a few wrong tries it makes you wait; the dashboard token (in `manager.json` on the manager) always works, and you can set a new password under **Access**. |
| A computer does not appear. | Run `session-manager doctor` there. Is the worker's service running (`session-manager service status`)? Is it on the same tailnet? A pairing code works once, for 15 minutes: make a new one under **Access → Computers**. |
| A computer shows "waiting to join". | Click **Approve** if it is yours. A computer the manager already knows that brings a plain code waits for approval too. |
| A computer's token was lost or taken back. | **Access → Computers → Re-pair**, and run the join command there again. |
| "Device offline". | The computer is off, asleep, or lost Tailscale. Prompts you send are kept and delivered when it returns; sessions that were running resume by themselves. |
| A Claude session asks "Adding a new directory … Is this a directory you created or one you trust?" for a folder in `.session-manager/docs`. | That is its Docs folder. The worker marks the folder holding them as trusted in Claude Code's settings (`~/.claude.json`) before each start, so this should not show; it can when that file could not be read or was being written just then. Choose **Yes, add it**; the next start finds it trusted. Update the worker if it keeps asking. |
| A session says Needs you but I answered. | Open its Terminal tab, check the question is gone, and press a key if not. It clears when the screen no longer asks. |
| A prompt is "held". | The session waits for a key: answer it ([Needs you](#needs-you)) and the prompt goes. **Cancel** drops it. |
| The terminal is blank or garbled. | Click in it; resize the window; or **Restart** the session. The chat tab shows the conversation either way. |
| The chat is empty. | The chat is read from the AI program's own record: it is empty for a session not started by the app until you **Take over**, and for a CLI whose record the app cannot read. The terminal still works. |
| A CLI is "not signed in" or out of date. | See [CLIs](#clis); sign in or update in a terminal on that computer. |
| Summaries and Ask say there is no AI. | They need an AI program signed in on the manager's computer (Claude Code). Sign it in there. |
| A phone will not install the app. | It needs the https address, opened by its full name. See [On a phone](#on-a-phone). |
| I forgot the dashboard token. | It is `dashboardToken` in `manager.json` in `~/.session-manager` on the manager's computer. |

To update or remove Session Manager, see the **Upgrading** and **Uninstalling** parts of each
[installation guide](install/README.md). To report a problem with the app itself, see
[SECURITY.md](../SECURITY.md) for security matters, or open an issue on the project's page.
