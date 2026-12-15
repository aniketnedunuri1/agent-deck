# Agent Deck

A desktop app that shows every AI coding agent running in your terminals (Claude Code, Codex,
opencode, Cursor Agent, Gemini, Grok, Aider), what each is doing, and the full chat, and lets you message,
focus, resume or start sessions in Ghostty.

## Use it

- **App:** `~/Applications/Agent Deck.app` (rebuild with `./scripts/build-app.sh`)
- **Dev:** `npx next dev -H 127.0.0.1 -p 4317` and open http://localhost:4317

## How status is worked out

| Status    | Meaning |
|-----------|---------|
| Running   | Agent is mid-turn (Claude: `~/.claude/sessions/<pid>.json` says busy; Codex: last rollout event is `task_started`; others: CPU use) |
| Waiting   | Process alive, turn finished, waiting for you |
| Stopped   | Process suspended (Ctrl-Z) |
| Completed | Process exited; transcript from the history window (sidebar) |

Transcripts come from `~/.claude/projects/**.jsonl` and `~/.codex/sessions/**/rollout-*.jsonl`.
Live sessions are matched to Ghostty tabs by terminal title, falling back to working directory, through Ghostty's AppleScript API.
The first time you focus, message or launch, macOS asks you to let Agent Deck control Ghostty.

The server only answers on 127.0.0.1, and write actions need a custom header, so other websites can't trigger them.

## Set up on another Mac

Needs macOS, Node 20+, [Ghostty](https://ghostty.org) 1.3+, and the agent CLIs you use (`claude`, `codex`, …).

```bash
git clone <this repo> ~/Documents/agent-deck
cd ~/Documents/agent-deck
npm install
./scripts/build-app.sh        # builds and installs ~/Applications/Agent Deck.app
```

The house UI skill (shadcn + Notion-style tokens) lives in `.claude/skills/ui`, so Claude Code picks it up
automatically inside this repo. To use it in every project on the new machine too:

```bash
mkdir -p ~/.claude/skills && cp -R .claude/skills/ui ~/.claude/skills/ui
```

## Phone and cloud preview

Run `npm run cloud:preview` and open http://127.0.0.1:4329 on the Mac.
Requires tmux 3.5+, Claude Code and Codex on PATH. Sign into the CLIs first.
Set `DECK_WORKSPACE` to an absolute project directory to change the default
(current directory). This preview only works on the host.

The phone view starts new interactive terminals on a separate tmux socket.
It shows plain text with up to 500 lines of scrollback. Closing the browser
keeps sessions alive. End session terminates that agent. A host reboot
ends live sessions. Both agents share the same working tree. Avoid overlapping
edits. Existing Ghostty sessions stay on the Mac.

### Private server setup

Use a dedicated single-user host with persistent storage. Install Node 22+,
tmux, both agent CLIs and Tailscale. Use a non-root account. Keep the app
and the repository you want agents to work on in separate directories.
Clone the project and authenticate the CLIs on the server. Check permissions
and workspace trust before starting tasks. Codex starts with workspace-write
and on-request approvals. Claude uses its own permission settings.

Run these commands from the app checkout, replacing the example values.
Use the exact Tailscale login and the host's HTTPS DNS name without a port.

```sh
npm ci
npm run build
export DECK_WORKSPACE="$HOME/projects/my-project"
export DECK_LOGIN="you@example.com"
export DECK_HOST="deck.example.ts.net"
npm run cloud:start
```

Keep that process running under a service manager with the same environment
and PATH. In another terminal run `tailscale serve --bg http://127.0.0.1:4329`.
Only use [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)
on a private tailnet. The API trusts its identity header, which a direct
client can forge. Keep the app bound to loopback, never expose port 4329
directly or use Funnel, and allow only trusted users on the host.
Leave DECK_PREVIEW unset. Check that an unauthenticated request to
/api/cloud with the x-agent-deck header gets HTTP 403.

Connect the phone to Tailscale, open the private HTTPS URL and use Add to
Home Screen. Test with the laptop asleep. Only work started on the server
runs independently of the laptop.
