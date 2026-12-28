# Agent Deck

A desktop app that shows every AI coding agent running in your terminals (Claude Code, Codex,
opencode, Cursor Agent, Gemini, Grok, Aider), what each is doing, and the full chat, and lets you message,
focus, resume or start sessions in Ghostty.

## Use it

- **App:** `~/Applications/Agent Deck.app` (rebuild with `./scripts/build-app.sh`)
- **Dev:** `npx next dev -H 127.0.0.1 -p 4317` and open http://localhost:4317

## One Deck on Mac and phone

Use [shared mode](docs/residents/SHARED.md) for regular chats and persistent agents on one always-on private worker. Pick a project and reopen the same task from Recent chats on either device.

See [Private Agent Deck deployment](infra/README.md) for the DigitalOcean host, Tailscale routes, Linux services, backups and Mac worker.

## Persistent agents

Open **Persistent agents** in the desktop sidebar or **Agents** in the private cloud view.
Create a profile, choose Codex, Claude Code or an OpenAI-compatible chat endpoint,
then send a message. Use Node 24 for the web service and worker. See the
[setup guide and editable architecture diagrams](docs/residents/README.md)
for model configuration, recurring jobs, group chat, storage and supervised cloud execution.
Use `./scripts/build-app.sh --no-install` for a desktop build under `dist/` without replacing your app.

## Missions

Open **Missions → New mission** in the sidebar. Choose a trusted Git repository,
an objective, providers and verification mode. The planner runs read-only on a
new local branch from the repository's committed HEAD. Local uncommitted changes
and ignored files such as environment files are absent from new worktrees.

Missions skip browser QA. Auto sends UI work directly to code review after the
build. **Testing** runs project tests and **Project checks** also runs build,
lint and type checks. Older browser missions switch to code review on resume.

Open **Agents & models** to choose Codex or Claude Code independently for the
planner and builders. Final verification uses a fresh read-only run with the
planner’s provider and model by default. Enter a model ID supported by the selected CLI
or leave it blank to inherit its configuration. **Save defaults** applies to
new missions on this Mac. The CLI checks model availability when a role runs.

Before approving a plan, expand **Agents & models** to override each builder
and the reviewer. **Use defaults** restores the saved builder and the mission’s planner for review.
Approval saves these choices with the mission. The completed planner stays
unchanged. Expand **Mission board → View full plan** to read every task.

The planner chooses how many tasks the objective needs, with one builder per
task and no fixed initial task count. At approval, leave the follow-up
checkbox checked to allow up to two extra builders, one at a time. Only an
explicit builder report of missing required work that needs a separate context
triggers another planner call, after all scheduled tasks finish. The planner
checks the merged code and must justify each new task on the board. Follow-ups
use the mission’s default builder and consume CLI quota. Uncheck the box to run
only the approved tasks. Failures still stop for guidance. A manual revision
runs only the requested task.

Approve the plan to start. The planner estimates small, medium or large tasks.
Missions starts independent tasks as capacity allows and checks again after
each completion. While independent tasks are waiting, Missions samples CPU
utilization and macOS memory pressure before launching more builders. At
normal pressure it starts up to four per check below 75% CPU, or one at
75–89%. At 90% CPU or elevated memory pressure it waits and automatically
rechecks. Running builders continue. Checks are spaced about two seconds
apart or triggered by a completion. Missing system readings allow one new
builder per check. There is no fixed ceiling on the total running. The
village shows two builder positions. The task list shows the full team.

The estimate uses the tightest reported Codex quota window or recent Claude
five-hour and weekly readings from mission runs (up to 15 minutes old).
It initially budgets 2.5, 5 or 10 percentage points per task and keeps 10
points for review and fixes. After three comparable samples it uses the
75th percentile of recent workload-adjusted usage by provider, model and
window. Only numeric usage data and model IDs are saved in the local estimate
cache. Other sessions can affect these estimates. They are not spending limits.
Missing quota data halves that provider's launch rate, rounded up.
If nothing fits the remaining quota, resume after reset to recheck.

Builders work in detached Git worktrees. Agent Deck stages non-ignored edits, creates
local commits and merges them into the mission branch. Later tasks start with
the combined results of earlier stages. Git worktrees share repository metadata.
They isolate file edits and do not sandbox commands or separate credentials.

The village reflects each stage. Click a companion to see its activity. Walking
is illustrative. The activity log contains prompts, reports and QA results, with
token counts and costs only where providers report them. Pause takes effect
after the current stage. Stop interrupts running agents. Retry uses fresh
worktrees for unfinished tasks. Conflicting merges stop for guidance.

New verified missions run the selected tests (plus build, lint and type checks
in full mode) once on a separate checkout of the original commit after plan
approval. Builders and reviewers receive the baseline summary. Inspect **Preflight**
in the activity log for details. Existing test failures allow repair work to proceed.
A failed requested install blocks launch. Missing example environment variables
are advisory and no values are copied. Code-only missions skip setup and checks.

Combined verification runs again after integration. The mission form enables
locked npm installation by default for verified missions. Uncheck it to skip
installation in all checkouts. The optional npm install uses
`npm ci --include=dev --ignore-scripts` when a package lock is present. Other dependencies
and services may need separate setup. The reviewer receives check outcomes and
up to 48,000 characters of diff. Inspect the combined diff and request changes
or mark the result approved. Approval records a local decision for the reviewed
commit. Open **GitHub** after approval to see any associated pull request. With a
github.com origin and an authenticated GitHub CLI, confirm **Push branch**,
write the PR title and description, then choose **Create pull request**.
Merging requires a separate confirmation against the approved SHA and the
repository’s default branch. Larger integration PRs open on GitHub for review.
Merging updates the remote branch. Your checkout and installed app stay local.

In **Overview**, select **Checks** to investigate failures or **Review** to
inspect review findings and the diff. On older results, **Rerun browser checks** runs the selected
builder’s flow locally on the clean, reviewed commit. It preserves the original
checks, review and approval. **Reopen review** removes the local approval without
starting agents. Choose **Request changes**, edit the suggested feedback and
select **Start revision** to run another builder, verification and review.

Mission records, combined worktrees and interrupted worktrees persist under
`~/Library/Application Support/Agent Deck/missions-v1`. Use Git worktree tools
when retiring worktrees. After packaging, `node scripts/test-missions.mjs`
exercises the worker with a temporary repository and stand-in providers.

### Mission board

Expand **Mission board** below the village to post a decision, API contract,
question, warning or note. Use **Reply** to answer a question. The dashboard
flags unanswered builder questions while the map is closed. An approved
mission's board is read-only.

Each active builder has a temporary inbox and outbox in its own worktree. The
worker checks them every half second and removes them before staging changes.
Builders are prompted to check for updates and share discoveries. Delivery
depends on the running agent reading its inbox. Posts never interrupt a command,
launch another agent or guarantee a response. Use pause or stop for urgent
intervention.

Posts stay in that mission's local `board.jsonl`. The board shows up to 200
recent messages. Agents receive the latest eight posts plus the most recent
decision, contract and warning and relevant question references from that
window. User and builder posts are limited to 600 characters. The planner
can post the complete plan. A builder can send up to 20
distinct posts per attempt. Keep secrets out. Board content can reach the
selected CLI providers. Posts never automatically enter project memory.

### Project memory

Open **New mission → Project memory** to save up to 4,000 characters of project
conventions, decisions or recurring pitfalls. Worktrees sharing the same Git
common directory share one notebook on this Mac. Separate clones are independent.
The notebook lives under `~/Library/Application Support/Agent Deck/memory-v1`.
It is keyed by the canonical Git directory path, so moving the repository changes
the lookup path.

Saved notes are included by default. Uncheck **Use for this mission** to omit them.
The planner, builders and reviewer receive the same snapshot, including on retry.
Keep secrets out. Editing or clearing notes affects future missions. Existing
mission history and provider inputs retain the original copies.

A reviewer can propose a lesson. **Add to draft** lets you edit the suggestion.
Only **Save notes** writes it to the notebook. Approving a mission alone never
adds a lesson. If the notebook changes in another window, reload before saving.

## Team tasks

On desktop, choose **New task → Add reviewer** or **Team tasks → New team task**.
Choose a trusted project folder, a builder and a reviewer. Each role uses a separate
Codex or Claude Code process with your local CLI account. Both can use the same
provider. The worker runs in the background on the Mac and allows 30 minutes per
agent invocation. It uses Node and the CLIs on your login shell's PATH.

**Verification** defaults to **Auto**. The launcher previews its keyword-based
choice. You can override it before starting.

| Mode | What runs before the read-only review |
| --- | --- |
| Code review | No automated checks. Auto uses this for documentation and research. |
| Testing | The builder is asked for regression tests. Agent Deck checks for changed test files and runs the project suite. This is the fallback. |
| Browser QA | For UI tasks, Chrome opens a local preview at desktop and mobile sizes. It checks for page errors and horizontal overflow, runs a builder-supplied click or visibility flow and saves screenshots. |
| Full QA | Combines testing and browser checks with build, lint and type checks. Auto selects this for work such as authentication, checkout and database changes. |

Use trusted folders. Project scripts run directly on the Mac with your user
permissions. Each check command has a five-minute limit. The runner prefers
`test:ci` or `test` and can fall back to pytest or Node's test runner.
File detection is heuristic and a successful command alone cannot establish coverage.
Missing checks make the report incomplete. Expand results for output or screenshots.
One optional fix and recheck runs both agents again on failure and preserves the first report.

Browser checks require installed Google Chrome and a loopback URL or a supported
Next.js or Vite dev script. Each viewport starts signed out. Requests are limited
to same-origin GET and HEAD. The only allowed WebSockets are local hot reload
connections on Next.js previews started by Agent Deck. Use a test environment.
Flows requiring external services or form submissions need separate verification.
The reviewer gets check outcomes. Screenshots are for your inspection.

The builder works directly in the selected folder. Avoid overlapping edits.
The reviewer receives the original request and builder report, and can inspect
files with read-only tools. Review the actual changes before committing.
**Mark approved** records a decision locally. **Request changes** opens editable
feedback for another pass. **Retry review only** preserves the builder report.
Stopping a run leaves existing edits in place.

Task prompts, paths, command excerpts, screenshots and reports are stored in
`~/Library/Application Support/Agent Deck/teams-v1` until removed. Each selected
provider processes its own input and may consume quota. The phone preview does
not expose the desktop team API.

After packaging, run `node scripts/test-teams.mjs` to test the workflow with
stand-in CLIs in a temporary folder.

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

Needs macOS, Node 24, [Ghostty](https://ghostty.org) 1.3+, and the agent CLIs you use (`claude`, `codex`, …).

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

Use a dedicated single-user host with persistent storage. Install Node 24,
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

## Ship to main

Use **Ship to main** in a Codex or Claude chat and review the file list. With Node 24 and an authenticated GitHub CLI, `npm run ship -- "Describe the change"` uses the active `CODEX_THREAD_ID`. Without a matching transcript it stops.

Agent Deck replays successful text edits against origin/main and includes only files whose current contents match. Shell-only edits, deletions, ambiguous patches and files with mixed edits may be skipped. The PR starts at origin/main, excludes unrelated commits and runs checks in a separate directory. After merging, sync manually if your branch or staging area prevents an automatic update.

### Workflow inbox (optional desktop feature)

The sidebar inbox appears when a local workflow scanner is installed. It looks
for recurring follow-up work across repositories in local Claude, Codex, Cursor
and Devin histories. The scanner reads user turns and repository metadata,
keeps aggregate counts in ~/.agents/workflow-review and sends nothing over the
network. Only use this feature on accounts whose histories you want reviewed.

With Python 3.9+ on macOS, run these commands from the repository root.
If you already have a workflow-review skill, compare the scripts before updating it.

```sh
scanner="$HOME/.agents/skills/workflow-review/scripts"
mkdir -p "$scanner"
cp -n scripts/workflow-review/review.py "$scanner/"
python3 -IB "$scanner/review.py" scan
```

Reopen Agent Deck. Run the scanner again to refresh, or schedule it locally
with the argument `daily` to skip repeat scans on the same calendar day.
The desktop API looks for Python in /usr/local/bin, /opt/homebrew/bin and /usr/bin.

A proposal requires a supported pattern in at least two repositories and four
sessions across three days in the last month, including recent evidence.
Only existing shared skills under ~/.agents/skills qualify. You may see no
suggestions. Approval backs up the prior SKILL.md under ~/.agents/workflow-review
and adds the displayed text to that skill. Dismissal permanently hides that topic.
Test the scanner with `python3 -B scripts/workflow-review/test_review.py`.
