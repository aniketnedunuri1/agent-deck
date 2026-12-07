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
