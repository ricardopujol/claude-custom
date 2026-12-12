# Security

## Reporting a vulnerability

Please report it privately, through GitHub's private vulnerability reporting: the **Security** tab of this repository, then **Report a vulnerability**. Don't open a public issue for it. Say what you found, how to reproduce it, and what it lets someone do.

There's no bounty and no fixed response time. This is a small project.

## Know this before you run it

**Every main session runs with `--dangerously-skip-permissions`.** Jiandu starts each tab's `claude` with that flag, so Claude Code doesn't ask before it edits files or runs commands in that session. The top bar shows it as "Bypass". Run Jiandu only on projects and machines where that's acceptable to you. A side session is the exception: it starts in the CLI's plan mode with a read-only tool list.

## What Jiandu touches on your machine

- **Local ports.** Each session's host listens on a WebSocket at `127.0.0.1`, on a port derived from the folder's path. A window has to present the host's token (a random value the host writes into `.harness\` beside the code) before it gets any control. The Claude Code plugin Jiandu adds (`mods\claude-custom`) reports to a second local port, with its own token.
- **Named pipes.** The hook helper talks to its host over a named pipe. Jiandu's own windows and launches find each other over named pipes too (one per install, one per window).
- **Files it writes.** Its state lives in `.harness\` beside its code: tokens, host identities, logs, layouts and settings. Its hooks and its MCP server reach `claude` as command-line flags (`--settings`, `--mcp-config`, `--plugin-dir`), not as edits to your Claude Code settings files. It reads Claude Code's own files under `~\.claude` and `~\.claude.json` (settings, transcripts, agents) and watches for `~\.claude\STOP-ALL`, the kill switch.
- **The Vault.** Secrets you put in the Vault panel are encrypted with Windows DPAPI (Electron's `safeStorage`), so the file is bound to your Windows login and useless on another machine. They stay in the window's process and never reach the session's terminal. Anything you paste into a session is still written by Claude Code to its transcript in plain text.
- **The network.** The quota meters read your usage from `api.anthropic.com` with your Claude login. The Models panel reads OpenRouter's public model list. Ask and the summaries talk to Ollama on `localhost` if you run it. The Preview panel only opens `localhost` pages. Everything else is the `claude` CLI's own traffic.

## Supported versions

Only the newest commit on `main` gets fixes.
