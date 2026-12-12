# Jiandu (claude-custom)

A Windows desktop cockpit for Claude Code. It runs the real `claude` command-line program inside a terminal window and puts panels around it: who's working, what changed, what the machine is doing, what your quota looks like, what's in the repo.

The app is called **Jiandu** on screen (the window, the tray icon, Jiandu Home) and the repository is `jiandu`. The package, the command and the installed program are still called `claude-custom`.

The founding bet is that it wraps the CLI and never reimplements it. The window is Electron with xterm.js and node-pty, and `claude` runs in a pty exactly as it would in any terminal. Only the display changes. Anything that belongs to the `claude` process (Remote Control, MCP servers, hooks, `--resume`, skills, plugins, background tasks) keeps working, because nothing in between has replaced it.

![The terminal with the Agents roster docked beside it](docs/screenshots/terminal-roster.png)

## Quick start

You need Windows 10 or 11, [Git](https://git-scm.com), [Node.js](https://nodejs.org) 22.13 or newer, and Claude Code installed and signed in (`npm install -g @anthropic-ai/claude-code`, then run `claude` once in a terminal and log in).

```
git clone https://github.com/ricardopujol/jiandu.git
cd jiandu
npm ci
node bin/claude-custom.js C:\path\to\your\project
```

That opens a Jiandu window with `claude` running in your project. Name no folder and it opens the one you're standing in.

**What works straight away.** The terminal and everything the CLI does in it, Jiandu Home, the tray, the chat view, and the panels that read your files, your git history and your machine: Files, Changes, Git, Projects, Resources, Schedules, Preview, Style, Vault, Wand, Games, Ask and Models.

**What needs the hook helper.** The panels that follow Claude's own events: the Agents roster (who's working, and on what), the agents on the Map, and Claude's panel. The helper is a small native program that Claude Code's hooks call. It isn't in the repo, so the first window shows one line at the top of the terminal: "Hooks are off". To build it you need the [.NET 10 SDK](https://dotnet.microsoft.com/download) and the Visual Studio C++ build tools (the "Desktop development with C++" workload), because it's compiled ahead of time to a native executable:

```
npm run build:helper
```

It lands in `.harness\hook-helper.exe`. Close the window and open it again, and the roster comes alive. If you'd rather not install the build tools, build the installer on a machine that has them (below) and copy `hook-helper.exe` from an installed copy's `resources\app\.harness\` folder into your checkout's `.harness\` folder.

## Platforms

Windows 10 and 11 only, for now. The host is plain Node and node-pty runs elsewhere, but the hook helper is a Windows executable and the CPU and memory samplers are PowerShell. There's no macOS or Linux build, and nothing here has been run on either.

## Requirements

- Windows 10 or 11.
- Node.js 22.13 or newer, to run from source. It's developed on Node 24 and 26.
- The `claude` CLI installed and signed in. It's built and checked against 2.1.x.
- Git, for the worktree tabs, the Git and Changes panels, and cloning.
- To build the hook helper: the .NET 10 SDK and the Visual Studio C++ build tools.
- Optional: [Ollama](https://ollama.com) running locally. Only the Ask panel and the local-model summaries and speech bubbles use it.

## Running it

**From source.** `node bin/claude-custom.js <folder>` opens a window on that folder. `node bin/claude-custom.js --home` opens Jiandu Home and no project. `node bin/claude-custom.js --help` lists the rest, including `--stop`, which stops the sessions using a folder so you can delete it, and `--version`. `npm start` runs the app on the checkout's own folder, which is mostly useful when you're working on Jiandu itself.

**One Jiandu at a time.** Each install runs as one process with one tray icon, however many projects are open. A second launch hands its folder to the Jiandu that's already running, which opens that project's window (or brings it forward if it's open). Closing a window doesn't end its session: the session keeps running in its own host process, and reopening the project reattaches to it.

**Build an installer.** This takes a few minutes and doesn't sign anything, so Windows SmartScreen will warn when you run the result.

```
npm ci
npm run build:helper
npm run dist
```

The installer is `dist\claude-custom-setup-0.0.1.exe`, about 90 MB, and `dist` also gets a zip of the same app. It installs per user, under `%LOCALAPPDATA%\Programs\claude-custom`, and the installer doesn't offer another folder: the app keeps its state (token, log, saved layout) in a `.harness` folder beside its code, and that has to be somewhere you can write to. An update replaces the folder, so a saved layout and the log don't survive one yet.

Started from the Start menu or the desktop shortcut, an installed copy opens Jiandu Home. Started with a folder, it opens that folder:

```
& "$env:LOCALAPPDATA\Programs\claude-custom\claude-custom.exe" C:\path\to\your\project
```

A folder that doesn't exist is refused with one line and no window. `claude-custom.exe --home` opens Home, and `claude-custom.exe --version` prints `claude-custom 0.0.1`, the same line the launcher prints. `--stop` is the launcher's: the exe refuses it.

## What it does

**Jiandu Home** is the list of your projects: the ones Jiandu opened, the ones you pinned, which are open now, and the sessions still running with no window. Open one, stop its sessions, or start a new worktree lane from it. The tray icon opens it too, and shows how many sessions need you.

**Tabs.** A project laid out as `<root>\dev` plus a sibling folder per git worktree opens as one window with a tab per worktree. Any other folder opens as a single tab. The `+` button starts a new branch in its own worktree, or a plain shell tab beside a lane. A worktree tab closes by itself once its branch is merged, if whatever merges it leaves a marker: a `claude-merged.json` file (`{"branch", "pr", "mergedAt"}`) in the worktree's own git folder. Nothing in this repo writes one for you.

**The chat view.** Ctrl+Shift+H hides the tool lines and shows the session as a conversation, with your messages and Claude's replies. Press it again for the terminal. It's a second display of the same session: the terminal keeps running underneath.

**The top bar** carries the session's model, effort and permission mode, CPU, memory and GPU, and quota meters for the 5-hour and weekly windows.

Panels sit in a rail on the right and can be docked, moved, floated or hidden. The names below are the tab names in the app.

**Agents and sessions**

- **Agents** shows the subagents Claude starts, who's working and on what, with a character for each one. It needs the hook helper.
- **Map** draws this project's sessions and agents as a live graph, with particles running along whatever is working.
- **Claude's panel** is a page Claude builds for the session, when you ask it to. It also needs the hook helper.
- **Schedules** lists what will run and when: wakeups, loops, bedtime nights and cron jobs, and which session each one belongs to.

**The repo**

- **Files** browses the worktree and opens files for reading and editing. Files Claude touched are marked. Markdown opens rendered, Mermaid diagrams included.
- **Changes** shows this worktree's changed files side by side with what they were. A comment on a line goes into your prompt.
- **Git** draws every branch the project has grown.
- **Projects** switches to another project, each in its own window.
- **Preview** shows the page of a dev server running in this worktree. Only `localhost` opens there.
- **Ask** answers where something is in the repo, or explains the code you selected. It uses a local Ollama model, or Haiku or Sonnet on your plan.

**The machine**

- **Resources** shows CPU and memory per session, per project and in total, with a one-hour history. It can stop a runaway child process of a session.

![The Resources chip open over the terminal, showing CPU, memory and GPU readings](docs/screenshots/resources-history.png)

**Everything else**

- **Style** sets each project's look, backgrounds included.
- **Vault** keeps local encrypted secrets, outside the terminal, so nothing in it is ever written to the session.
- **Bug vault** groups recurring defect classes.
- **Models** browses the models OpenRouter offers. If you use a `/council` skill (several non-Claude models answering one question), it also shows the council's seats and past runs.
- **Wand** holds favourite skills as buttons: one click types the command and you press Enter.
- **Games** has three small ones for the wait. They stop when Claude needs you.

**The kill switch.** Every session Jiandu runs watches for a file called `STOP-ALL` in your `~\.claude` folder. Create it and every session on the computer stops within a few seconds, and none starts again until you delete it.

## Keyboard

Press F1, or click the `?` button in the top bar, for the shortcuts page. It lists every key the app handles and marks the ones that belong to Claude Code. A few of the common ones:

| Keys | What |
| --- | --- |
| Ctrl+B | Show or hide every panel |
| Ctrl+Shift+F | Focus mode: only the terminal |
| Ctrl+Shift+H | The chat view, and back to the terminal |
| Ctrl+Shift+D | Diagnostics, including the setup checks |
| Ctrl+Tab | Next tab |
| Ctrl+Alt+T | New branch tab |

## First-run checks

When a session starts, the host checks four things and shows the results under Diagnostics (Ctrl+Shift+D):

1. `claude` runs and is version 2.1.0 or newer.
2. The hook helper exists and starts.
3. Claude Code is signed in: the credentials file holds a Claude login, or the session's environment carries a credential (an API key, an auth token, an OAuth token, or a Bedrock or Vertex switch). It only looks for the login entry's presence, and never logs or stores a token or a key. The result says which mechanism it found.
4. Ollama answers. This one is optional and never raises a warning.

If one of the first three fails you get a single line at the top of the terminal that says what to run. It's never a modal.

## Troubleshooting

**"Hooks are off", or agents never go Active.** The hook helper is missing or won't start. Run `npm run build:helper`, or copy a built `hook-helper.exe` into `.harness\`. The host log (`.harness\host.log`) says so too. Without the helper the terminal still works, but the roster and Claude's panel don't.

**"Claude Code didn't answer".** `claude --version` took longer than 8 seconds, which a cold start under a virus scanner can do. Run it in a terminal to see why.

**`npm run build:helper` fails.** Check that the .NET 10 SDK and the Visual Studio C++ build tools are installed. The script adds the Visual Studio Installer folder to `PATH` for you, because a missing `vswhere.exe` makes the native compile fail with an error that names the linker.

**"Claude Code isn't installed" and it is.** The app starts `claude.exe` from the npm global folder or `~\.local\bin`, then falls back to `claude.exe` on `PATH`. A shim that's only a `.cmd` file isn't found. Set `CLAUDE_CUSTOM_BIN` to the full path of the executable to override it.

**Port in use.** Each folder gets its own port, derived from its path, and the window steps past a busy one. A port you set yourself with `CLAUDE_CUSTOM_PORT` is never stepped: if something else holds it, that launch refuses. Unset the variable to go back to the derived port.

**`npm test` waits.** The suite takes a machine-wide lock, so several runs can't pin the CPU at once. If the lock script isn't on your machine it says so once and runs anyway. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

See [SECURITY.md](SECURITY.md) for what Jiandu touches on your machine and how to report a vulnerability.

## Not in this version

Auto-update, code signing, macOS and Linux builds, and a website. The installer isn't signed.

## Licence

None yet. All rights reserved for now.

## Built with Claude Code

Most of this was written with Claude Code, under review and test gates described in [CONTRIBUTING.md](CONTRIBUTING.md).
