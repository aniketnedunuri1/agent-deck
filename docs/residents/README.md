# Persistent agents

A local Codex agent can now work across [approved projects](#multiple-projects) with separate tasks and history. Choose [Native session](#codex-sessions) for resumable Codex threads. With a compatible personal Codex profile, new local Codex agents default to Native session and offer [Mac access](#mac-access). See [Tools & Permissions](#tools--permissions) for the limits of personal configuration and MCP access.

**Learning the architecture?** Start with the [one-page system map](system-map.png), then open the [interactive field guide](field-guide.html) in a browser or read the [11-page PDF](field-guide.pdf). Follow a request through the worker, try the concurrency simulator and practice six interview questions. The examples run offline without model calls.

An agent keeps its profile, saved notes, work queue and replies on one host. The worker starts a model call when a turn is ready. You can close the conversation and return to the result later. For work to continue while your laptop sleeps, run the app **and** the worker on an awake private server.

| Question | Preview | Editable source |
| --- | --- | --- |
| Where do my messages, files and credentials go? | [Host architecture](architecture.png) | [Open in Excalidraw](architecture.excalidraw) |
| What happens if I pause an agent, send a group message or restart the server? | [Turn lifecycle](lifecycle.png) | [Open in Excalidraw](lifecycle.excalidraw) |

Download either source file and use **Open** in Excalidraw. Shapes, labels and connectors are editable.

## Try a single agent

1. Use Node 24 and install the app dependencies with `npm ci`. Start a development instance with `npm run dev -- -H 127.0.0.1 -p 4317`. For the installed Mac app, [rebuild the desktop bundle](../../README.md#set-up-on-another-mac) after updating the source.
2. Open **Persistent agents** on desktop or **Agents** in the cloud view and create an agent named *Reviewer*. Select an authenticated CLI on this machine or configure a compatible chat endpoint below. With a CLI, choose an existing trusted repository by absolute path. Leave the folder blank to give the agent its own empty directory.
3. In **Memory**, save a preference such as “Put the largest risk first.” Leave **Routine** disabled for the first run. To cap usage, turn on **Daily run limit** under **Profile** and choose a small number. Send “Review the README and identify one setup risk” to a CLI agent with a repository, or ask a chat agent a question using text you supply.
4. Reopen the conversation after completion. The response should still be there. Change the model for a subsequent request to check that the profile, notes and chat remain accessible. A fresh provider call uses selected conversation context. Provider-specific sessions, caches and tool state do not migrate.

Each live request can consume provider quota. For a local verification without sending a prompt to a real model, run `npm run test:agents` from the checkout.

## Unified sessions and intervention

On desktop, **Active sessions** includes agent tasks alongside Ghostty. Use **All sessions** to find completed and stopped tasks. Search by owner, task or repository. Choose **Open session** to see the exact project and task, saved progress, conversation and live activity. Opening a session leaves its queue alone. Ghostty controls still apply only to terminal sessions.

Inside **Persistent agents**, choose a task under an agent to open its project and conversation. Running, queued and approval requests appear first. The expanded list keeps pins, the selected unarchived task and one recent completed task visible. Selecting the agent opens its active or most recent session when available. On mobile, the back arrow opens the task list. **Done** means a reply finished. Check **Changes** for Git delivery recorded by Agent Deck.

Choose **View history** beneath an agent to search task names and projects across approved folders. Click the task name above chat to start with just that project and General first. Filter by activity, attention, completion, pins or archive. **Show more** loads another 30 results. Search covers the full filtered list.

Use the pin icon to keep a task handy. The **…** menu in history lets you rename or archive a named task once its turns finish. Wait for pending helpers before archiving. Archiving removes the pin and hides the task from the sidebar and desktop session list. It keeps messages, checkpoints and files. Find it under **Archived** and choose **Restore**, or send new work to reopen it. General can be pinned and keeps its original name and place.

**Chat** shows the current step while the agent works. Choose **View log** or **Terminal** for a read-only log and the final reply. Local Native Codex sessions record selected command summaries, changed file paths, progress messages, exit codes and recognized test counts. Each turn keeps the latest 16,384 characters of complete log lines. Sensitive details are filtered. Raw command output and private reasoning are excluded. No Ghostty window is created. Older tasks and other runners show their saved activity where available. **Activity** lists attempts in this project with expandable logs and full replies. Use **Run details** for model and usage information.

In a direct agent conversation, choose **Task tools (…) → Take control** to hold queued work for that task, including routines on General. A running turn finishes first. Use **Stop** separately if you need to interrupt it. Other tasks keep their normal scheduling and concurrency limits. **Pause** still applies to the whole agent.

While you control the task, only this tab can send or retry. Intervention turns use the normal worker, provider, account limits and write approvals. They run before held work. Check older queued prompts and stop any that no longer apply. After your intervention turns finish or are stopped, choose **Return to agent**. Agent Deck records the handoff and releases the queue. Existing pauses, limits and blocked native threads still apply.

Keep the task open while controlling it. The active view renews control every 10 seconds. Closing, reloading, switching tasks or losing connectivity can interrupt renewal. After 30 seconds without renewal, the task stays on hold. When nothing is running or queued, **Resume chat** releases the expired hold without sending anything. Otherwise choose **Take control** to invalidate the previous tab and stop its unstarted intervention turns. A running turn still needs to settle. Review the results before sending again or returning control. Reclaiming never replays an uncertain request.

When upgrading, stop old workers before migrating the database, back up the state directory, update the web service and worker together and reload open tabs. Older workers cannot enforce task holds.

## Tasks and memory

Each project has its own **General** conversation for questions, planning and everyday work. Rooms also start with General. General can run work under the same permissions as a regular direct task. Its history and checkpoint are separate from named tasks. For a follow-up, reopen the original task so the agent has that context. Use **New task** to separate a workstream such as a release review from other conversations. Give it a unique name and an optional objective. The task selector switches between histories. **Activity** shows all attempts in this project for the selected agent or room. Choose a task name there to jump to a reply. Routines use General. Retrying a stopped or failed turn keeps its original task ID.

Open **Checkpoint** to record progress, evidence, pending decisions and next actions. Each field accepts up to 2,000 characters. For example, save the test command and its result under Evidence, then put the unresolved release question under Pending decisions. The first completed turn supplies its prompt as the objective if you left it blank. You can revise or clear it. The latest completed reply is linked automatically. A failure or interruption leaves that reply in place. Use **Copy checkpoint** to copy the task ID, current fields and up to 1,500 characters of the latest reply with its source ID. Review the text before sharing.

On local **Native session** tasks, Codex can use `update_task_checkpoint` after substantial work. Ask it to save progress if you want a specific handoff. New threads receive the tool at startup. Existing threads without it can submit a structured update with their final answer. **Activity** shows whether an update was applied. Open **Checkpoint** to inspect or correct it.

The worker accepts one update to progress, evidence, pending decisions or next actions for the current task. Only nonempty fields supplied by the agent change. The agent cannot choose another task, rewrite the objective, grant permission or save a project fact this way. A failed, canceled or interrupted run saves no update. A concurrent manual edit or reasoning change takes priority. Treat checkpoint content as unverified context.

Choose **Remember** under a direct reply to save a project fact. Review or replace the suggested excerpt first. Open **Memory → Project facts** to correct a fact, delete it or visit its original reply, even in another task. Each agent can keep 128 facts of up to 500 characters each per project. Up to 16 ranked facts enter a run. See [memory and side questions](MEMORY.md) for sharing and retrieval. A correction retains the original source. Deleting the fact removes it from future saved context. It leaves the original messages, earlier answers and already running calls intact. The same text may still appear in recent history or a checkpoint.

## Folder access and automatic verification

In a local Codex chat open **Approved folders** beside the project selector. Select a path to review its effective access. **Read only** caps this project even for an engineering agent. **Workspace write** requires a write-capable profile and the normal worktree approval. Choose **Trust this project** once for routine Native edits under **Folder only**. Separate projects can run concurrently. Each task still sees only its selected checkout, verified snapshot or worktree plus the runtime resources described under [Trusted projects](#trusted-projects-and-command-review).

- **Internet access** permits live Codex public web search and downloads of missing, SHA-512-pinned public npm tarballs for verification. Queries and package names can leave the host. Shell networking remains disabled. This setting cannot authorize publishing, deployments, external messages or MCP actions.
- **Run isolated tests automatically** enables the worker checks below for writes. Both switches start off. Saving a change stops affected queued turns, requests cancellation of active work, invalidates stale approvals for the affected changes and requires checkpoint recovery for incompatible Native sessions. Use **Fresh thread** after reviewing the checkpoint. Existing task files and history remain available.
- Root directories, the local private state directory and its ancestors and descendants are ineligible except for the agent’s own managed default. Use separate sibling projects. Commando and Forge may share the exact canonical project. Nested approvals, including aliases, block execution until you revoke the conflicting project or move the primary. Review each agent separately. Reapproval starts with internet and automatic checks off.

### Isolated Node checks

Use a local worker with Docker Desktop on macOS or Docker Engine on Linux. Prepare trusted images once on the worker, outside any agent task. For projects with a `test:browser` script, build the second image from a reviewed copy of this repository. Building it downloads Chromium and its dependencies.

```sh
docker pull node:24-bookworm
docker build -t agent-deck-checks:node24-chromium - < scripts/resident-browser.Dockerfile
```

The worker uses the local Docker socket and never pulls an image during a task. It streams a bounded private copy into a non-root container with a read-only base, temporary storage, private loopback, no external network and no host mounts. It excludes common credential paths, Git metadata, dependencies and build output. It rejects links, special files and oversized inputs. Exclusion patterns cannot identify every secret. Keep sensitive content out of the approved project. Only approve trusted projects and local images.

The worker stages pinned dependencies from the local npm cache or approved registry downloads. It runs offline `npm ci --ignore-scripts`, `npm test`, the optional build, TypeScript when configured and the optional `npm run test:browser`. The browser script here uses Playwright with Chromium sandboxing and synthetic desktop and mobile data. The image and host must support sandboxed Chromium. There is no automatic host Chrome launch, host command approval or fallback to unsandboxed execution. The deadline is 15 minutes. Missing Docker, missing images, unsupported lockfiles, missing offline packages or blocked browser sandboxing need operator attention.

An unchanged follow-up normally skips checks. Explicit check requests, pending failures and delivery requests can trigger another run. The worker compares the verification inputs across the run. Passing these checks alone never authorizes Git delivery. Open the check result to inspect bounded, redacted output. **Tests blocked** needs an environment fix. **Tests failed** can trigger one additional Codex turn on an eligible remembered Folder only grant, including a reviewed assignment. Daily limits, manual control, other queued work, retries and PR delivery constrain automatic repair. A repair counts against provider usage. Use **Draft fix** to review a follow-up. Treat tool output as untrusted.

For developer diagnostics, `DECK_TEST_TRANSPORT=memory npm test` substitutes in-memory HTTP for four loopback fixtures. Run the standard suite on a host that permits loopback to verify sockets too.

## Multiple projects

Open a local Codex agent such as Forge. Its existing folder is **Primary**. Open **Approved folders** beside the project selector, choose **Add project**, select or enter a trusted absolute folder, review the permissions and choose **Approve project**. Use the **Project** menu to switch repositories without stopping work. Each project has its own General task. Check the folder and task above the message field before sending. The first approved write creates a separate worktree from committed HEAD. Uncommitted edits in the source folder stay there.

**Where is Forge coding?** Click the branch beside **Project** to open **Workspace details**. The header shows the local source branch. The details show the actual task folder, task branch or detached HEAD, and both commits. A managed task keeps its recorded source branch even if you switch branches in the project. Older tasks without a recorded source use the current checkout for comparison. **1 behind** means the local source has one commit missing from the task. **Matches local** compares commits only. See **Task tools → Changes** for uncommitted edits. Opening the header never updates a worktree.

Choose **Check GitHub** to look for an open PR on the source branch using the host’s GitHub CLI. Tasks in the same project on the same repository and branch share the last check and its timestamp. **Up to date** requires a matching task, local source and PR commit checked within the last 15 minutes. Refresh before relying on an older PR number. A separate **Task PR** belongs to the task branch. Opening chat only checks local Git and cached results.

The agent shares its name, instructions, provider preferences, permissions and daily budget across projects. Keep repository details in project facts. Saved notes and routines apply only to the primary folder. Groups and generic helpers use primary folders. A [reviewed Forge assignment](#reviewed-forge-assignments) can use a shared secondary project. History, checkpoints, native threads and worktrees belong to individual tasks. Unsent drafts stay with the task in the open view. Switching projects does not save drafts to disk.

**Revoke** removes an additional folder, stops queued work there and requests cancellation of active turns. Inspect any partial edits. Files and history remain on disk. Reapproving the same resolved path restores its tasks. Review and reset blocked native threads before continuing. Folder approval controls dispatch. [Codex command permissions](#trusted-projects-and-command-review) also limit file access within each turn. Other CLI providers can have broader read access.

Changing the primary folder in the profile moves saved notes with the profile. Finish or stop outstanding work first. Changing the primary folder or provider revokes additional projects. Each room uses its members and their primary folders to identify its own history.

**Upgrading an existing installation** — stop the previous worker and web server and back up the database before starting the new version. The first open assigns each old conversation to General under its current folder or room configuration. Older records lack per-turn folder information. Verify the history before continuing a conversation that previously covered multiple projects.

## Runtime settings

Open **Runtime settings** in the Persistent agents sidebar. New workspaces start with Codex and **CLI only** enabled. Default CLI and model changes apply to newly created profiles. Existing agents keep their settings. Set an explicit model ID to override a personal or CLI default. CLIs still use their own credentials and quota.

CLI only blocks the direct compatible API adapter across this workspace. To use it, disable CLI only and choose OpenAI compatible on the agent. There is no automatic API fallback. Existing installations with compatible agents keep their previous API access on upgrade. Before enabling CLI only, disable API routines and stop or finish pending API turns. Existing API chats stay readable. Change those agents to a CLI before sending new messages to them or their groups.

**Maximum concurrent runs** sets a ceiling of 1–10 for the host’s persistent agent queue. The default is 10. Lowering it allows current runs to finish and delays new starts until there is room. The sidebar shows active and queued counts across conversations. A queue includes paused and capped agents.

Restart any previously running worker when upgrading. Each private cloud workspace has independent preferences. See the [implementation plan](PLAN.md) for upcoming phases.

## Codex sessions

In **Agent settings → Profile → Codex sessions**, choose **Fresh CLI** or **Native session**. Stop previous workers and restart the web service and worker together before upgrading. Existing jobs keep their original runner. Changing runners cancels pending direct work and invalidates previously bound native sessions. The composer and Activity identify the selected runner. Groups, routines, generic helpers and cloud jobs continue to use the existing adapters.

**Native session** opts local direct Codex tasks into a separate [App Server](https://developers.openai.com/codex/app-server/) thread per task. Each attempt starts a private background stdio process, with no terminal or listening port. The worker binds the thread to the account, host, agent, project, effective folder, model and permissions. It validates the sandbox before submitting a prompt. Agent Deck supplies identity, notes, project facts and the current checkpoint. Codex manages prior conversation and context compaction. The host queue still enforces quota, cancellation and time limits.

Native requires the worker’s file-backed ChatGPT CLI login. Agent Deck requests the App Server’s experimental API capability for external ChatGPT login. The local child receives a short-lived access token and account identifier over its private pipe. No refresh token or login file is copied. Keychain-only logins and automatic token renewal are unsupported. If authentication expires, run `codex login` on the worker and choose ChatGPT. An App Server compatibility error or workspace verification error can occur with a valid login. Check the worker CLI version and network connection before retrying. An earlier failed sign-in can be retried with the updated app. The App Server runs with a private home under `native/` in the state directory. Protect its session files and backups like chat history. Codex can record project trust in this private home. Before relaunch, the worker moves a file containing only the matching trust record outside the active configuration. Linked worktrees may name the main Git checkout. This record never authorizes a write. Other configurations, symlinks, hooks, rules and private login files still block startup. Retry an earlier blocked request after updating the app. The worker applies supported personal model and effort defaults and reviewed status reads separately. Native uses a private home and can load [personal skills](#personal-skills) for direct chats. Native workspace writes support [one-time command review](#trusted-projects-and-command-review). Other permission requests are denied. No automatic switch to Fresh CLI or another provider occurs.

If a thread is missing, interrupted, incompatible or out of context, review the last attempt and any retained edits. Choose **Fresh thread → Use checkpoint** to detach the old thread reference. This keeps the task, chat, files and checkpoint and makes no provider call. The next approved message starts a new thread with the checkpoint and latest reply excerpt. Check pending decisions and next actions first. No prior request is replayed. The old native session files remain on disk.

## Tools & Permissions

Open **Agent settings → Profile → Tools & Permissions** for a Codex agent. When Mac access is supported, new local Codex profiles start with Personal, Native session, Workspace write and Restricted MCP. Otherwise the editor defaults to Personal, Fresh CLI and Read only. Existing agents and pending jobs keep their previous scope. Stop old workers, back up the database, update the web service and worker together and reload open tabs. Keep the same worker account, data root and repository paths across restarts.

| Setting | What changes on a local direct task |
| --- | --- |
| **Personal** or **Isolated** | Personal reads the supported top-level `model` and `model_reasoning_effort` from the worker’s `$CODEX_HOME/config.toml` or `~/.codex/config.toml`. Isolated uses CLI defaults. A profile model overrides the default. A task effort or Auto rule overrides the default effort. Choose **Provider default** to skip Auto. |
| **Read only** or **Workspace write** | Read only permits inspection. Workspace write asks for one run or, for Native sessions, offers **Trust this project**. Use a trusted Git repository root with a committed HEAD. |
| **Restricted** or **Inherit personal MCP** | Restricted makes no MCP requests. Inherit only allows the specific approved local reads below, independently of file permissions and configuration mode. |

The composer shows the route before sending. Activity retains the effective settings per attempt. Groups, routines, generic helper tasks including their follow-ups, and cloud or outbound runs always stay isolated, read-only and MCP-restricted. Changing permissions stops affected pending direct turns and requests cancellation of active ones. A stop cannot undo a call or an edit. Retry preserves the previous model, effort and scope. If the current profile no longer permits that exact scope, review it and send a fresh request. **Task status** still reads saved state without a model or MCP call.

### Mac access

On a **new task** in a direct local Codex chat, select **Mac access** beside the message box. The editor selects it initially for eligible new agents without a project grant. Select **Allow once** after reviewing the message. Each send or retry needs its own decision. Start a new task to switch modes. Existing agents need Native session, Personal, Workspace write, restricted MCP and a writable folder. Keep Mac access off for project isolation.

Two optional choices apply to the task. Review them on every message.

- **Desktop tools** lets the agent use enabled Codex plugins, browser and computer control, and connected apps. It can see screen content and act through signed-in accounts. The thread uses your personal Codex home and may appear in Codex history. Existing app permissions and macOS privacy settings apply. Some tools need a compatible desktop host. Simple confirmation requests appear in the chat. Requests requiring form data or a URL are declined.
- **Edit project directly** runs in the selected checkout with your existing changes. Edits take effect immediately. There is no automatic worktree, Docker verification or delivery step. Ask the agent to run the checks you need.

**Scope** — Your personal Codex sandbox can read and change files outside the selected project, including app data, credentials and other projects if your profile allows them. By default, Git tasks start in a task worktree. A folder without Git is edited in place and has no worktree verification. Allow only tasks you trust. The profile's network rules apply to shell commands independently of the project's web search and package download switch. Codex uses on-request approvals with automatic review. Unsupported interactive requests are denied. Standalone MCP servers remain disabled in desktop mode. Cloud, routine, team and delegated work cannot use this mode.

The worker recognizes a named personal profile with on-request approval, workspace writes, explicit filesystem rules and a domain-filtered network proxy. It pins the settings fingerprint at submission, rechecks at launch and checks the App Server's active profile, writable roots, network mode and reviewer before sending. With desktop tools off, the worker projects only permission settings into the private session. Restart incompatible threads from a checkpoint. The remaining folder isolation guidance applies to project mode.

### CLI account and supported preferences

Sign in with your ChatGPT account using the local Codex CLI. Agent Deck launches background processes without a terminal window. It leaves login storage with the CLI, excludes API key environment variables and rejects API-key authentication. CLI usage counts toward your account quota. There is no automatic API fallback.

Fresh CLI uses ephemeral runs. Native session can resume a compatible task thread. Both runners use Agent Deck’s named command profiles, skip loading the complete user configuration and disable hooks, plugins, apps, subagents and automatic skill tool installation. Web search requires explicit folder access. Personal applies validated defaults and eligible Native tasks can use the managed skill copy. User-defined permission profiles, custom endpoints, raw developer instructions and arbitrary tool configuration are unsupported. Native checks the reported profile, approval policy, workspace roots and sandbox before submitting a turn. Fresh CLI checks capabilities and supplies explicit flags without equivalent server confirmation. Before a workspace write, Agent Deck moves an unchanged, tracked, non-executable `.codex/config.toml` out of the detached task checkout into a private directory under `worktrees/`. Git skips that file in the task index, so the omission creates no deletion in the diff. The source checkout stays intact. Retry an earlier blocked write to apply this isolation. Other project layers and ancestor configs still block launch. Keep local changes to the config outside the task worktree. An incompatible CLI or unsupported model setting can fail the turn. Inspect **Activity** and update the worker CLI or adjust the profile before trying again.

**Read-only Codex in a configured Git project.** On a local source checkout with an unchanged, tracked, non-executable `.codex/config.toml`, Agent Deck prepares a private copy of the committed regular files for each read. **Activity** identifies the commit. The copy omits `.codex` directories, Git metadata, local edits, untracked files, links and submodules. It uses a temporary Git index and is removed when the attempt ends. Large projects (over 20,000 files or 256 MiB of selected files) or unsupported Git settings can block preparation. An edited, untracked or linked config and extra ancestor configs remain blocked. Existing task worktrees keep their own checks. On an earlier failed message, use **Retry** after upgrading the app and worker. There is no need to change the profile, grant writes or remove the repository config. Configuration isolation runs before the command sandbox and applies to all local Codex profiles, including newly created agents.

In Fresh CLI, local Markdown discovery can still include user and project `AGENTS.md` and file-based skills in either mode. Offline prompt inspection confirmed discovery with synthetic files. Actual skill use depends on Codex. Isolated controls configuration loading and does not create a separate OS account. Treat the worker account, its instructions, skills, system configuration and repositories as trusted. The command sandbox does not isolate the host process that loads login, instructions and skills. Keep sensitive files out of reach and avoid secrets in messages, check results and MCP data.

### Personal skills

For local, direct **Personal → Native session** chats, type `$` or `/` in the composer to browse skills. Choose a name or type it directly. For example, try `$ship verify` for a review or `$ship pr #12` to request an [existing PR update](#update-an-existing-pull-request). The picker reads names only, and opening it makes no model call. Codex can also discover relevant instructions from the private skill collection.

On each attempt the worker discovers enabled, distinct skill manifests under `~/.agents/skills`, `$CODEX_HOME/skills` (normally `~/.codex/skills`) and `~/.claude/skills`, in that order. Enabled Codex plugins with one identifiable cached version can supply skill documents using `$plugin:skill` names. No plugin service, hooks, accounts or MCP access come with those instructions. Groups, routines, delegated tasks, cloud runs and Isolated native chats receive no personal copy.

The worker prepares a temporary read-only copy under the private session home. Selected instructions and whatever the agent reads there may enter model context and saved history. Keep secrets out of skill bundles. Ordinary local skills can include text scripts and references. Links, detected credentials, unsupported formats, disabled and oversized entries are skipped. Discovery is bounded to 384 skills, 256 KiB per file, 16 MiB total manifests and 8 MiB helper content. Folder only lets commands read the copy and keeps writes inside the task. Scripts requiring host credentials, Git metadata, unavailable tools or the network may be blocked. Skill text and tool output cannot authorize delivery.

### Engineering workspace readiness

Send a workspace write in the same task. Agent Deck prepares the worktree before invoking Codex. No separate setup command or model call is needed. **Activity** reports each step and **Worktree → Workspace and checks** shows the base and setup results. Read-only runs never advance the checkout or install packages.

- **Git** — On subsequent writes the worker compares the task base with its recorded local branch (checkout HEAD for legacy detached tasks). A clean task can advance to a descendant on the same branch. For older tasks, the local reflog must confirm continuity. Tracked changes, untracked or ignored files (except an ignored root `node_modules/`), branch switches and divergent history keep the prior base. Review the reason before integrating changes. Workspace preparation never fetches, pushes, resets or merges remotely.
- **Node** — Agent Deck pins Node 24 in `.nvmrc`. For Node projects the worker uses a numeric `.nvmrc`, `.node-version` or `volta.node` pin in that order, plus `engines.node` when specified. It prefers its own compatible Node or an installed version under NVM. If no version matches, install it on the worker before retrying. The selected bin directory comes first in Codex tool shells for this run.
- **npm** — Supported single-package projects use a matching npm registry lockfile (v2 or v3). Agent Deck copies the approved checkout’s matching local dependencies into a separate task directory, or tries an offline install from cached npm packages with lifecycle scripts disabled. No shared writable dependency directory or registry download is required. Existing task dependencies are preserved. If setup is unavailable, unsupported or stale, inspect the notice before relying on test results. Workspaces, shrinkwrap, overrides, private registries and other package managers need separate setup. Trust the source installation just as you would when running it locally.

### Trusted projects and command review

Outside Mac access, every persistent Codex agent uses a project-scoped permission profile for commands. **Read only** uses `deck-read` in the current project, its temporary snapshot or an existing task worktree. **Workspace write** uses `deck` in the isolated task worktree. Other approved projects are not added as roots. Fresh CLI uses strict configuration and checks for named profile support before launch. Native checks the active profile when starting or resuming a thread and selects it again on each turn. Unsupported profiles block execution. Groups, routines, helpers and team plans using Codex receive the read profile.

For a local Codex agent using **Native session** and **Workspace write**, choose **Trust this project** when reviewing a message. That message runs immediately. Later direct messages, new tasks and explicit retries for the same agent, checkout and ChatGPT account can edit and run tests inside their own worktrees without another prompt. Use **Approve and run** for one turn only. Existing single-run approvals stay single-use.

Select **Folder only → Revoke trust** (or **Trusted → Revoke trust** for older grants) in the composer to stop queued work and request cancellation of active turns using the grant. Changes already made remain on disk. Changing runner or permissions, moving the primary folder or removing the project clears affected grants. A replacement repository or account cannot use an old grant. Update web and worker together and close older tabs.

New **Trust this project** grants automatically use **Folder only**. This also blocks all requests to run commands outside the sandbox. Older grants labeled **Trusted** keep one-time command review. To disable it, choose **Trusted → Limit commands to this folder** while the project is idle. Each agent and project has a separate grant.

Both profiles allow minimal system files, the Node/npm toolchain and read-only access to the private skill copy when enabled. Command network access is disabled. Temporary files use the task directory. On macOS use `npm run build -- --webpack` for Next.js when Turbopack needs sockets. Tests requiring TCP listeners can still fail. Agent Deck and Codex still manage Git, login, instruction discovery and session storage on the host. Claude CLI, desktop terminals, Missions and Team tasks use separate policies.

On a one-time native write or an older **Trusted** grant, a sandboxed test may need to listen on a local port or start a browser. Codex can ask to run a command from the worktree root outside the sandbox. Choose **Review command** directly below the waiting message in Chat or Activity. You can also find the task under **Needs input**, open its session and choose **Review commands** above the task selector. **Task tools (…) → Take control** transfers control and denies any pending command if you confirm the takeover. Check the agent, task, directory and entire command. **Approve once** can give the command and everything it runs full access to the Mac and network. Inspect changed scripts and dependencies first. Choose **Deny** if unsure. A decision covers only the displayed request. Agent Deck never saves a command rule. No response within three minutes, a controller change or an interrupted worker leaves the command unauthorized. A dropped browser connection alone does not approve it. Unsupported requests are declined.

### Review an edit

1. Choose **Workspace write**, open a named task and describe the edit and tests. Check the repository, task and runtime. Native project trust can cover later isolated edits. For a one-turn request, **Approve and run** covers only that turn.
2. The first run creates an isolated worktree in `worktrees/` with a unique `deck/task-…` branch from the approved checkout’s current branch. Older detached worktrees retain their existing behavior. Uncommitted source changes stay in the original checkout. The worker performs [workspace preparation](#engineering-workspace-readiness) before starting Codex. The sandbox disables network access for commands and excludes shared temporary directories from writable roots. Prefer offline tests that write inside the worktree. Native sessions can request a one-time exception as described above. Repository checkout filters are unsupported.
3. Open **Task tools (…) → Changes** to inspect the path, base revision, state, cumulative diff and checks. Recognized test commands report exit status. `git diff --check` covers whitespace in the preview and says nothing about test coverage. Previews omit ignored new files, submodules and common sensitive paths, redact common secret patterns and truncate at 48,000 characters. Very large or invalid diffs can be unavailable. Always review the files locally before delivery.
4. Return to that task for subsequent edits or read-only inspection. Other tasks have independent trees. Cancellation and interruption retain files. Inspect them before approving a retry. A missing tree, changed Git metadata or moved HEAD can block reuse. Restore the original tree or start a new task. Back up the repository including its Git metadata and the worktrees together with application state.

Project trust covers sandboxed edits and checks only. Push, merge, deployment and external actions stay outside this flow. Review and authorize delivery separately. **Draft mission** starts a separate objective from the answer and does not transfer the task diff.

### Update an existing pull request

Select a local feature checkout at the current PR head and a direct Native Codex task with **Workspace write**. Prefer a new named task. Ask “Implement the change and update PR #12” or “Merge with existing PR 12”. The number is an example. In **Run & update PR**, check the repository, branch, commit, existing task diff if present and PR number. **Run locally only** skips delivery. A message, skill or generated reply alone never grants GitHub access.

One confirmation authorizes the worktree edits and one tested commit to the existing PR branch within 30 minutes. The worker requires an explicit ready result and a recognized passing root test on the final content. See **Commit tested changes** below. Folder-only tests that require sockets can still fail. Deletions, sensitive or oversized patches, stale branches, changed permissions, expired control, closed or draft PRs, forks, default branches and mismatched heads block the update. Git and authenticated GitHub CLI access stay with the host worker. Pushing may trigger CI.

The worker pushes only a direct child of the verified head with an exact lease and rechecks GitHub. Check the PR link and verified SHA beside the reply. If the result is uncertain, inspect GitHub before requesting another update. Retry never reuses this decision. This action leaves the PR open and preserves both the editable worktree and the original checkout. Before another PR update, fast-forward the local source branch to the new remote head and start a new task. Existing separate approvals still apply for other Git operations, including merging into main.

### Review workspace actions

Open **Task tools (…) → Changes** on an idle local write task with a managed branch. Choose **Review** for one action, inspect the target and approve in the same view within three minutes. A second review replaces the first. **Cancel** invalidates that review on the server. Changes to the reviewed state require a fresh review. Closing the dialog leaves the action unexecuted.

Workspace write includes deletion inside the isolated task folder. Keep a separate copy of important uncommitted work. There is no prompt for each file operation inside that folder. Review the separate list of deleted paths before applying or delivering a patch.

- **Apply to checkout** shows existing edits and the patch. The checkout must still be at the task base. Git operations in progress, hidden index entries and overlapping staged, unstaged or untracked changes block application. The worker checks the complete patch against a disposable index and applies it to the checkout without staging. The model stays in the task folder.
- **Fetch and fast-forward** contacts GitHub only after approval. It advances a clean task from the recorded remote branch without moving the operator’s checkout. Divergence requires manual review.
- **Commit tested changes** requires a completed native turn and a passing `npm test`, `npm run test:agents` or `node --test` at the task root with the same Git tree before and after the command and at review. A successful exit cannot establish test coverage. Large, sensitive, binary or linked changes can require manual handling. Preparing a local commit freezes task edits.
- **Push new branch**, **Open pull request** and **Merge pull request** each show the tested patch and require separate confirmation. Use one matching GitHub origin and an authenticated `gh` on the worker host. Network operations use HTTPS. Push requires the new branch to be absent. Each step checks that the remote base matches the tested parent. Merge requires an open, non-draft PR and a repository that allows merge commits. GitHub pins the head during merge. The base can still move between validation and merge. Agent Deck checks both merge parents before cleanup. If a response is uncertain or verification fails, inspect GitHub before retrying. A remote change may already have happened.
- **Close workspace** removes a verified clean local task tree and its owned branch when commits are preserved. Merge also attempts this cleanup. Ignored `node_modules` directories move to `worktrees/retained-<task ID>-…` for recovery. Other ignored files block removal. Preserve them before retrying **Close workspace**. A cleanup failure after merge does not undo the merge. Conversation history remains.

Only simple supported test, build, lint and typecheck commands are eligible for host exceptions. A single quoted shell wrapper such as `/bin/zsh -c 'npm test'` is recognized. Compound commands, redirections and extra arguments are ineligible. The worker declines requests when the reviewable Git tree changes during approval or cannot be verified. Ignored dependencies and nested script behavior remain outside this check. An approved script can still run other commands with host privileges. **Folder only** disables these exceptions. Personal skill documents can be available independently of plugin services. The reviewed MCP read below is the only supported personal tool integration.

### Enable a reviewed MCP read

Only use a trusted stateless loopback HTTP MCP server with a genuinely read-only, argument-free `read_status` tool. The host operator must verify the implementation. A tool annotation alone cannot establish safety. The following example uses a placeholder local server.

```toml
[mcp_servers.docs]
url = "http://127.0.0.1:9234/mcp"
enabled_tools = ["read_status"]
```

Set `DECK_MCP_READS='{"docs":"http://127.0.0.1:9234/mcp"}'` for both the local web process and worker, then restart both. Select **Inherit personal MCP**, review the server, action and endpoint fingerprint and tick the desired reads. Changing the endpoint requires a new selection. Removing approval prevents subsequent use. Each selected server receives one fixed read per model turn. The adapter sends no user prompt or model-generated arguments to it. Up to 1,000 characters of the first text result per server go to Codex as untrusted context.

The adapter supports MCP 2025-06-18 with JSON responses, an explicit `readOnlyHint` and no destructive hint. It rejects redirects, authenticated configurations, session-based servers and other actions. Native unrestricted MCP, stdio servers and side-effecting actions remain unavailable because unattended execution cannot enforce per-action review.

## Automatic routing

For future improvements, see [Context-aware effort routing](ROUTING.md). The proposal covers follow-ups after interruptions and when an extra model call might be worthwhile.

The composer previews each member’s provider, model and reason before sending. **Profile** is the manual provider and model override. An empty profile model uses an eligible personal default when available. Otherwise Fresh CLI uses its CLI default and Native session checks the account’s models at launch. Pin a model ID for reproducible comparisons. Changing providers can send saved context to a different service. Check the group membership, existing notes, history and any enabled routines before saving. A compatible endpoint may charge separately. The router never tries a different provider or model on failure.

Select **Task status** or send `/status` to read the selected checkpoint, latest reply excerpt and pending counts immediately. With **Auto**, exact questions such as “status?” and “where did we leave off?” do the same. “git status” and requests with extra instructions go through normal routing. Lookups produce one local record even for a room. They work while paused, cost no attempts, and stay out of future model context, saved facts and the latest provider reply.

**Task reasoning** persists across restarts and applies to future sends, including General routines. Auto uses [ordered rules](../../scripts/resident-routing.mjs) without a classification call.

| Example | Codex choice |
| --- | --- |
| Hi, Forge! | Low for a standalone greeting to Forge |
| Investigate a race condition or implement a migration | High |
| Do it | High for complex work in the selected direct task, otherwise medium when context is available |
| Review the README for setup risks, or a long prompt over 2,000 characters | Medium |
| Summarize the test log | Low |
| Other requests | Personal or provider default effort |

Choose **Provider default** to skip these rules and ordinary status matching. Choose low, medium or high to pin Codex effort. Other providers keep their defaults. Fresh CLI checks local `codex exec --help` before the first Codex launch. A missing flag or unsupported model setting can fail a run. Review the error, select a supported setting and submit a new message. Retry preserves the original choice. Older pending turns keep their original default effort.

In a direct task, brief continuations such as “do it”, “go ahead” and “keep going” can use the objective, progress, decisions, next actions and bounded excerpts from the last completed provider exchange. The server uses the selected project and task to reconstruct the preview. A changed checkpoint or newer reply can invalidate the follow-up before it runs. Review the task and send a fresh message. If “do it” has no clear scope, specify the request.

A follow-up never supplies consent. Existing project grants, **Folder only**, one-time workspace reviews, command decisions and separate patch and delivery reviews still apply. A mention of a sensitive action can block an ambiguous continuation. Spell out the permitted work to proceed.

For **Native session**, the worker checks the verified ChatGPT account’s visible models through App Server `model/list`. This metadata request contains no prompt. A profile model, personal model, existing thread or resolved retry stays pinned. For a new unpinned thread the worker prefers the account default if it supports the requested effort. Otherwise it looks for a compatible model whose default effort matches, then uses account listing order among compatible models. With no effort requested it requires the account default. An unavailable pin or unverifiable list stops the attempt before submission. No other provider or runner is tried.

The composer shows **Account model at launch** until the worker resolves an unpinned selection. Chat and Activity show the selected model, effort and reason. Model capability comparisons do not establish relative quality or cost. The [Step 6 worksheet](STEP-6.md) describes how to prepare paired tasks and report local measurements. Live comparisons require approval.

The composer catches some obvious requests for writes or unavailable filesystem tools. Text matching is only a convenience. The worker enforces permission and approval checks independently of these hints. CLI children receive a limited environment for login and connectivity, excluding API keys and Deck service secrets. Use current CLIs with the resident flags in [the runner](../../scripts/agent-runner.mjs). Local help was checked with Codex 0.180.0 and Claude Code 2.1.355. Verify the CLI account and its billing configuration separately.

Use **Helpful** or **Needs work** on a reply to record a local rating. Click again to clear it. Compare similar tasks in **Activity** by effort, duration excluding queue time and reported input/output tokens. Missing counts mean the adapter had no corresponding usage data. Tokens do not directly measure cost, remaining quota or quality. For an aggregate comparison on your own installation, run this read-only query against a backup of state.sqlite. No prompts or answers are selected.

```sql
SELECT provider, coalesce(resolvedModel, model) AS effective_model, effort, reason, count(*) AS completed,
       count(rating) AS rated, sum(rating = 1) AS helpful,
       round(avg(durationMs)) AS mean_ms, count(inputTokens) AS with_input,
       round(avg(inputTokens)) AS mean_input, round(avg(outputTokens)) AS mean_output
FROM turns WHERE local = 0 AND status = 'completed'
GROUP BY provider, effective_model, effort, reason;
```

## Host and provider boundaries

![Desktop and private server paths into the authenticated route, SQLite state, background worker and provider adapters](architecture.png)

| Provider | Set up on the worker host | What it can use |
| --- | --- | --- |
| Codex | Install and sign in to `codex` under the worker account. Choose a supported model ID or leave it blank for the CLI default. | Read-only inspection or approved local task worktree edits. |
| Claude Code | Install and sign in to `claude` under the worker account. Choose a supported model ID or use the CLI default. | Read-only repository inspection through the CLI. |
| Compatible | Set `DECK_MODEL_URL` to the trusted API base including `/v1`, and supply `DECK_MODEL_KEY` through the host environment if required. Specify the exact model ID in the profile. | Chat context. This adapter provides no filesystem or terminal tools. |

The compatible endpoint is a host setting shared by all agents that use this adapter. It must accept non-streaming POST requests at `/chat/completions` relative to the base, return text in `choices[0].message.content` and use HTTPS unless it runs on loopback. Keep keys out of the URL, chat, memory and repository. If you change a worker setting, restart the worker under the updated environment. A detached process retains the environment it inherited at startup.

**One trusted operator per host.** A group consists of agents controlled by this operator. Everyone with access to the application can see the stored profiles. Separate folders organize work, while operating system permissions determine what the host account can access. A CLI may send file contents to its model provider. Use repositories you trust and keep credentials outside agent-readable files.

| Context | Direct chat or routine | Group |
| --- | --- | --- |
| Agent instructions | Included | Included |
| Saved memory notes | Primary project only | Omitted |
| Saved facts with source IDs | This agent and project, plus explicitly shared facts on eligible direct turns | Omitted |
| Checkpoint | Selected task, or General for routines | Shared room task only |
| Conversation history | Recent completed turns from this task | Recent completed turns from this room task, including other members’ replies |
| Workspace access | Depends on provider and task. Routines remain read-only. | Read-only CLI or chat only |

Each Fresh CLI invocation receives the checkpoint and up to 30 completed turns from the same task. The adapter keeps whole exchanges within an 8 MiB history budget. Current messages, agent instructions and Forge briefs have no fixed character cap. The selected model’s context window and transport size limits still apply. The full conversation remains on disk. Checkpoints and facts have separate limits and remain available when the original messages fall outside the history window. Switching models keeps this context. Native session history is handled separately as described above.

Review instructions, workspaces and the providers used by every member before creating a group. Information already in a room can reach the next member’s model. Editing notes does not erase prior answers. The worker reads saved context at launch. Use **Remember**, **Save privately**, `/remember`, or a standalone “Remember that …” message. Review inferred suggestions in **Agent settings → Memory**.

## Automatic startup

By default, [server startup](../../src/instrumentation.ts) and authorized agent requests check whether [a worker needs to wake](../../src/lib/server/resident-worker.ts). While the server is up, it also checks every 30 seconds, even with no open browser. Agent Deck starts a detached worker for pending work and active routines. It exits after about 60 idle seconds without eligible work or an active schedule. An idle dashboard can therefore show no live worker. Opening a chat alone does not consume a model call.

To keep routines running through web service restarts and recover from a worker crash independently, supervise the worker as described below. Set `DECK_MANAGED_WORKER=1` only when you provide that separate service. It disables automatic worker startup.

## Private server and restart setup

Follow the [private server instructions](../../README.md#private-server-setup) for the single-user host, loopback server and Tailscale Serve. Use persistent local disk. The cloud workspace is a checkout on that server. It does not mirror uncommitted files from your Mac.

For the original shared-database mode, run the web app and worker as two services under the same unprivileged account, from the same application checkout. Use matching environment settings for both. A service manager must supply its own environment and PATH, including the authenticated CLI binaries. Keep `DECK_PREVIEW` unset on the private server.

```sh
# Example shared service environment. Replace the paths, login and hostname.
export DECK_MANAGED_WORKER=1
export DECK_WORKSPACE="$HOME/projects/my-project"
export DECK_LOGIN="you@example.com"
export DECK_HOST="deck.example.ts.net"
export DECK_RESIDENTS_DIR="$HOME/.local/share/agent-deck/my-project"
```

| Service | Start command | Responsibility |
| --- | --- | --- |
| Web | `npm run cloud:start` | Serves the application on loopback port 4329 and reads or updates agent state. |
| Worker | `npm run agents:worker` | Executes jobs and checks schedules without needing an open browser. |

Start both at boot. A foreground worker waits if a detached worker already owns the database. To test cloud mode locally in a clean shell without those production environment variables, run `DECK_WORKSPACE="$HOME/projects/my-project" npm run cloud:preview` with a real checkout. Keep preview on the host.

The private server trusts the identity header supplied by Tailscale Serve. Keep port 4329 on loopback, restrict shell access to trusted users and avoid exposing the server through a public proxy. From the host, the following request **without a proxy identity** should return `403` on the production cloud configuration.

```sh
curl -s -o /dev/null -w '%{http_code}\n' -H 'x-agent-deck: 1' http://127.0.0.1:4329/api/residents
```

## Reviewed Forge assignments

On the local host, use a direct task owned by **Commando**. Select the same approved project for Commando and exactly one profile named **Forge**. Names are case-insensitive. Either agent can use a secondary project. Configure Forge for **Native session**, restricted MCP and read-only access, or give Forge its own **Folder only** write grant for that repository. A broader write grant, a grant on another project or Commando’s grant cannot authorize this run. There is no provider or runner fallback.

If **Set up Forge** appears, choose an existing shared project or use **Add project** to approve the exact folder for the other agent. No access is granted by the setup dialog.

1. Choose **Draft Forge request** in Chat. This adds text to the composer. Describe the scope and send when ready. Commando proposes one fenced `forge-brief` block. If the reply lacks a single complete block, ask for a revised proposal.
2. Choose **Review Forge brief** on the latest completed reply. Remove sensitive details and check the project, exact text, runtime, model, effort and access. Cancel to leave the proposal unsent. **Approve and assign to Forge** creates one new session and consumes provider quota when it runs. Forge receives the edited brief and project facts Commando explicitly shared with that Forge. Forge uses its own instructions and project context. Writes, including deletions, stay in Forge’s isolated worktree. Applying a patch and delivery still require separate review.
3. On desktop or mobile, choose the **Forge** status in Commando’s chat to open or stop the assignment. **Task status** reads its state locally. **Forge result → Open full result** jumps to the linked reply, even after later Forge messages. **Parent task** returns to the proposal. The preview is for the operator. No answer enters Commando’s model context or checkpoint automatically.
4. A stopped or interrupted assignment keeps its slot for that task. Inspect Forge’s session and retained changes before retrying the latest attempt there. Repeated submissions and restarts cannot create another assignment. Revoking either project stops pending work. A replacement write grant cannot revive the old assignment. Use a new Commando task for a different brief.

## Team plans with a lead agent

For a code change, use [Draft Forge request](#reviewed-forge-assignments) in Commando to send Forge a reviewed engineering brief under Forge’s own Folder only grant. To update an existing PR in the same run, start a [direct Forge task](#update-an-existing-pull-request) and review its delivery target. For research or review, use **Draft team plan**. Codex specialists use read-only commands scoped to the project. Claude CLI can read outside the project.

Use this on the **local host**. Restart the server and local worker together and reload the UI before using plans. Older workers do not understand the dependency and pause rules. Existing generic delegations and [Forge assignments](#reviewed-forge-assignments) keep their own behavior.

1. Open a direct task with Commando or another lead. Give each specialist a distinct name and approve the same project for each participant. Primary and approved secondary projects work. Enter a goal such as “Review the release risks in the worker and tests.” Choose **Task tools (…) → Draft team plan**. Review the goal and names in the composer and send. This ordinary lead turn uses the lead’s existing permissions and quota. The draft itself starts nothing.
2. Open **Review team plan** above chat. Verify the project, specialist instructions, provider, model, effort, dependencies and each exact brief. Edit sensitive details out. A named model stays pinned. A CLI default resolves at launch. A compatible API is chat only and may be billed separately. CLI only still applies. Close the dialog to leave everything unsent. Ask the lead for a revision to change specialists or order.
3. **Approve** reserves exactly one run per specialist, at most three, in a single transaction. One approved plan fits each parent task. The lead’s earlier planning turn is separate. The budget counts worker attempts, including failures and interrupted launches. It cannot cap tokens, tools or fees. A stopped, unclaimed step leaves an unspent slot that cannot be reused.
4. While specialists work, the lead’s session reflects the team’s running, queued or paused status. Open **Plan** to see the count, state, unspent budget, decision history and links. **Task status** also reads progress locally. Independent steps may overlap within host, provider, daily and session limits. **Pause** holds future starts while running steps finish. Pausing the lead or taking control also holds new starts. Return control and resume as needed. **Cancel plan** stops queued steps and requests interruption of active work. It cannot reverse usage.
5. Open each supporting reply. Edit **Review checkpoint summary** to combine the useful findings and remove anything private. **Add to checkpoint** appends your reviewed text and source IDs to Evidence. Open **Checkpoint** to jump to the exact replies. This local draft uses short excerpts and costs zero synthesis runs. Checkpoint evidence is limited to 2,000 characters including existing text and links. Concurrent edits win. Reopen and review after a conflict.

**What crosses boundaries** — Each specialist gets a new single-run task with the reviewed brief, its own reviewed instructions, identity and standard read-only runtime instructions. The isolated runner omits chat history, notes, saved facts, checkpoints, personal grants and other specialists’ replies. Workspace files remain readable by CLI specialists. Dependencies only control timing. Write self-contained briefs and use a separately reviewed Mission for changes. No automatic result enters the lead’s model context.

**If work stops** — A failed or stopped step stops all descendants. Other independent steps can finish. Review partial successes on an incomplete plan. After a worker restart, queued work keeps its gates and uncertain running calls fail without replay. Plan tasks have no retry or extra provider turns. Inspect the linked work before requesting a replacement plan in a new parent task. Revoking a project stops affected pending work and disables links across the boundary.

**Proposal format** — The latest completed direct reply must contain one complete fenced `lead-plan` JSON block. For example, with two approved specialists named Scout and Analyst,

```lead-plan
{"goal":"Assess release readiness","budget":2,"steps":[
  {"helper":"Scout","brief":"Inspect worker recovery tests and list gaps.","after":[]},
  {"helper":"Analyst","brief":"Review the release checklist for rollback coverage.","after":[]}
]}
```

Use earlier step numbers starting at 1 in `after`, for example `[1]` on the second step. Keep goals within 1,000 characters and briefs within 4,000 each. Invalid proposals cannot dispatch. Ask for a revised proposal if the lead sends prose or an invalid block.

## Delegating a task

In a direct conversation choose **Task tools (…) → Delegate to helpers**, write the brief and select up to three other agents with the same resolved workspace. Review each provider, model and effort before approving the runs. On desktop, separate default folders are different projects. Select the same trusted repository in the helpers’ profiles first.

Each helper receives a new task containing the brief. Its own instructions, notes and project facts apply. The parent’s history, checkpoint and notes stay with the parent. Follow progress below the task selector, open a helper to inspect or stop a run, then choose **Parent task** to return. Review the answer and add useful evidence to the parent checkpoint yourself. No automatic synthesis call, recursive delegation or permission to write is granted.

The queue enforces one pending assignment per helper per parent task, three pending assignments total per parent task, and one level of delegation. Paused and quota-limited turns occupy a slot. Retries preserve the original route, link and limits. An independent follow-up in the child task does not replace its linked result. Changing a participant’s folder hides unrelated history and disables navigation across projects. Complete or stop outstanding delegations before switching.

## Choose a host

Set `DECK_RESIDENT_HOSTS` on the web process to a comma-separated list of trusted private HTTPS origins, for example `https://build.example.ts.net,https://review.example.ts.net`. Restart the app and use **Choose host** in the sidebar. The selected site opens in a separate browser tab with its own authentication. Open **Agents** there. The current host keeps its profiles, messages, drafts and queue. The picker sends no cookies from Agent Deck, task parameters or worker credential to the destination. Browser credentials for the destination still apply. Each installation has an independent capacity limit and workspace. There is no remote filesystem mount or history replication.

## Supervised outbound worker

The original desktop and shared-database worker modes remain available. The optional Linux systemd templates run both processes on **one private host** using separate service accounts. The [web service](systemd/agent-deck-web.service) alone opens SQLite. The [runner](systemd/agent-deck-worker.service) polls the web service over IPv4 loopback and never opens a listening port. Do not run the original worker against the same database in this mode.

1. Start with the private network and login setup above. Use a trusted, dedicated machine with persistent local storage. Adapt both unit files to your Node 24 path, checkout and accounts. The examples use `deck` for the web service and existing interactive cloud terminals, and `deck-runner` for persistent jobs. Both read the app at `/srv/agent-deck` and the same project at `/srv/project`. The runner sees the project read-only, has a private temporary directory and has no access to the web service’s state directory. Keep unrelated repositories and secrets out of its readable paths. Filesystem permissions still determine what it can read.
2. Build from the app directory with `npm ci` and `npm run build`. Copy the static assets with `cp -R public .next/standalone/` and `cp -R .next/static .next/standalone/.next/`. Repeat after each build. Keep service secrets outside the app checkout. The templates start the generated standalone server on 127.0.0.1 port 4329.
3. Keep `/var/lib/agent-deck` on persistent disk outside the project. To retain an existing installation, use its original data root and canonical workspace, adjust the unit paths and permissions, and back up the database first. Stop old workers before migration. The runner needs its own CLI login under `HOME=/var/lib/agent-deck-runner`. Verify that its account and selected CLI can read the project. The optional root-controlled `/etc/agent-deck/provider.env` is only for explicitly configured provider settings. Leave it absent for the default CLI setup.
4. Create `/etc/agent-deck/web.env` with `DECK_LOGIN` and `DECK_HOST` as above, one assignment per line without `export`. Leave `DECK_PREVIEW` unset. Keep the web listener on loopback behind the private identity proxy. The templates set both `DECK_MANAGED_WORKER=1` and `DECK_OUTBOUND_WORKER=1`.
5. Generate a fresh token per installation. From a privileged setup shell with a protected `/etc/agent-deck` directory, the following creates a **new** file without printing or replacing an existing secret.

```sh
node -e 'const token = require("node:crypto").randomBytes(32).toString("base64url")
require("node:fs").writeFileSync("/etc/agent-deck/worker.token", token, {mode: 0o600, flag: "wx"})'
chown root:deck /etc/agent-deck/worker.token
chmod 0640 /etc/agent-deck/worker.token
```

6. Use a systemd release supporting `LoadCredential` and the `%d` credential directory. The worker reads its private copy at startup and the server rechecks the source file on every request. Keep both token files private and outside the project. The worker accepts only `http://127.0.0.1:<port>` as `DECK_WORKER_URL` and refuses redirects. Keep Node environment proxy routing off. Install the reviewed units in `/etc/systemd/system/` and validate them on the target before enabling them.

```sh
systemd-analyze verify /etc/systemd/system/agent-deck-{web,worker}.service
systemctl daemon-reload
systemctl enable --now agent-deck-web.service agent-deck-worker.service
systemctl status agent-deck-web.service agent-deck-worker.service
```

Check that the sidebar reports **Outbound worker** and **Worker online**, that an unauthenticated user request gets 403, and that the runner cannot modify the checkout. Use **Task status** to check saved state without spending quota. Verify persistence after an actual reboot on the chosen host before relying on unattended operation. A local preview cannot establish host uptime, disk durability or network policy.

### Outbound recovery

- The worker reports progress, usage and results roughly once per second. The server uses the existing worker lease and transactionally enforces capacity, sequencing, quotas and pauses. Multiple tabs or duplicate polls cannot multiply launches.
- A lost acknowledgement can resend the same completion. The server settles it once. Missing assignments or uncertain attempts fail for manual review. A stop can discard a late answer but cannot undo quota use.
- A prolonged disconnect or sleep causes the worker to abort outstanding calls after 12 seconds without acknowledgement. A replacement can take over after the 20-second lease expires. The supervisor retries startup. Pending jobs persist. The next successful takeover marks abandoned running jobs failed or stopped. Inspect provider activity before retrying.
- To revoke access, remove the web service’s token file and stop the worker service. The next authenticated poll fails closed. For rotation, atomically replace the file with a fresh token using the same permissions and restart the runner to load it. A 403 indicates an authentication or configuration failure. A 409 can mean a competing lease, a stale poll or a different workspace. Check both services’ logs and paths before restarting.

## Turn lifecycle

![Direct messages, ordered group replies and interval routines flow through the worker queue to completed, failed or stopped attempts](lifecycle.png)

Up to ten independent read-only turns can run together, even in a shared cloud checkout. While a direct request runs, choose **New parallel task** or **Move draft to new task**, check the host and permissions, then send. Each task has its own conversation. For a text question, choose **Ask alongside · read only** to send a separate question with a dated checkpoint snapshot. Normal follow-ups wait for the current task. Click a running task above the composer to return to it.

Direct read-only tasks can overlap on one agent. Native sessions can also edit separate task worktrees concurrently. Shared project edits wait for exclusive access unless the worker has isolated repository checkouts. Groups, generic helpers and routines retain their ordering rules. A paused, capped or quota-limited member can hold later room replies until its turn runs or you stop it. Approved local Codex edits run in task-specific worktrees within the same host limits.

The live status shows reported work such as searches, edits and checks. Local Native Codex can also show filtered commentary. During quiet periods the activity log shows elapsed time. This confirms the worker is waiting and does not imply a step succeeded.

Opening more tabs does not increase capacity. The web service coordinates worker startup in SQLite and a single worker holds the lease for this database. Separate installations do not share a counter. On macOS the worker starts up to two runs per second at normal pressure and one per second at elevated pressure. Multiple runs can overlap up to the configured limit. Critical pressure pauses new starts until pressure drops. Leave queued requests in place to resume automatically. On other hosts, or if pressure information is unavailable, it reserves 512 MiB and budgets another 256 MiB of available memory per new launch in the batch. These estimates cannot guarantee peak usage. Active turns continue during a hold, and the worker checks again automatically.

The queue pins the provider, configured model and reasoning at submission. For an unpinned Native session, the worker saves the resolved model before starting the thread. The worker checks them against provider policy and verifies the profile still matches the queued provider and model. Stop queued turns before changing the provider, model or working folder. A change to instructions or notes can affect pending requests.

- **Direct chat** creates one turn. A repeated send carrying the same request ID and payload does not enqueue a second copy.
- **Groups** accept 2–8 distinct agents. Each user message queues one response per member in the chosen order. Replies do not automatically start another round.
- **Routine** schedules one prompt per agent on an interval from 15 minutes to 365 days. The first run is due one interval after saving. A 24-hour interval measures elapsed time and may shift relative to the local clock. Editing the interval or routine prompt replaces the schedule and cancels queued copies of the old routine. Missed intervals collapse into at most one run. A pending routine or exhausted budget skips that interval.
- **Pause** holds future launches. **Resume** allows eligible work to run. Use **Stop** on a specific turn to cancel queued work or interrupt work already running. A stop cannot reverse provider usage.
- **Daily run limit** is off for new agents. Existing profiles retain their saved limits. Opt in to allow 1–100 attempts per agent per UTC day. The counter includes direct messages, routines, group turns, retries and launches that later fail or stop. Waiting in the queue costs no attempts. Changing the limit preserves the count. Capped messages wait for the next UTC day or a change to the limit. A single attempt can consume a variable number of tokens or tool calls. Use provider controls for a monetary ceiling.
- **Provider quota** is separate from daily attempts. When the worker recognizes a CLI quota rejection or a compatible endpoint returns HTTP 429, that attempt fails. Other queued work for the same provider waits across worker restarts. The wait defaults to five minutes. A usable HTTP Retry-After or Claude reset time sets the wait between one second and seven days. Other providers can continue independently. Unknown CLI errors may appear as ordinary failures.
- **Retry** creates a new attempt for a failed or stopped turn with the original routing. If the provider or model has changed, review the new target and send a fresh message. Inspect the previous error and provider activity first. A process can exit after a provider accepted work but before an answer reached SQLite.

The worker renews a lease in SQLite about once a second. Resident turns have no fixed time limit. A replacement worker can take over after 20 seconds without a heartbeat. It marks interrupted attempts failed and previously cancelled attempts stopped. It does not automatically replay an uncertain provider call.

On desktop, choose **Draft mission** under an answer to open a mission draft with the reply as its objective. Review the objective and select a trusted Git repository before starting. An agent’s default empty folder is usually unsuitable for a mission.

## State, recovery and implementation status

State lives in `state.sqlite` inside the configured data directory. The default root is `~/Library/Application Support/Agent Deck/residents-v1`. Desktop uses `local`. Cloud uses `cloud-<hash>` derived from the resolved workspace path. An explicit `DECK_RESIDENTS_DIR` changes the root only. The `local` or `cloud-<hash>` suffix still applies. Use a separate absolute directory for every deployment, outside repositories. Do not point different hosts or workspaces at the same database.

The database contains sensitive text. Protect the directory and its backups. Use SQLite’s online backup mechanism or shut down both services and any detached worker before copying the entire directory, including the write-ahead log and any default agent folders. Back up external repositories separately.

| Symptom | Check |
| --- | --- |
| No agents after restarting | Verify the account, home directory, resolved workspace path and data directory in both services. A different path selects a different database. |
| A turn stays queued | Check host capacity, memory pressure, provider wait time, worker availability, agent pause state, UTC run count and earlier pending work in the room. |
| A turn failed after a restart | Inspect the prior attempt, verify the provider is available and retry deliberately. |
| A model works interactively but fails under supervision | Check service PATH, CLI login, model ID, endpoint and key as the service account. |
| A routine did not run | Check the host was awake, its worker had the right environment, and the routine was enabled and eligible under the daily cap. |

### Code map

| Component | Implementation |
| --- | --- |
| Agent profiles, room selection, history, activity and controls | [React view](../../src/components/residents.tsx) and [types](../../src/lib/residents.ts) |
| Request authorization, snapshots and commands | [Route handler](../../src/app/api/residents/route.ts) and [cloud access checks](../../src/lib/server/cloud-access.ts) |
| Session list, control leases and handoff history | [Session controls](../../src/components/resident-sessions.tsx) and [session runtime](../../scripts/resident-sessions.mjs) |
| Task selection, checkpoints and project facts | [Task controls](../../src/components/resident-tasks.tsx) and [task storage](../../scripts/resident-tasks.mjs) |
| Durable queue, worker lease, schedules and state transitions | [Runtime](../../scripts/residents.mjs) |
| Local team plans | [Review and progress](../../src/components/resident-plan.tsx), [approval and persistence](../../scripts/resident-plans.mjs), [regressions](../../scripts/test-resident-delegation.mjs) |
| Delegation and host selection | [Controls](../../src/components/resident-delegation.tsx) and [task links](../../scripts/resident-delegation.mjs) |
| Outbound polling | [Machine route](../../src/app/api/residents/worker/route.ts), [authentication](../../scripts/resident-broker.mjs), [runner](../../scripts/resident-outbound.mjs) and [shared execution](../../scripts/resident-execution.mjs) |
| Model invocation and context assembly | [Provider adapters](../../scripts/resident-provider.mjs) |
| Codex policy and edit review | [Scope checks](../../scripts/resident-permissions.mjs), [CLI preferences and MCP](../../scripts/resident-codex.mjs), [worktrees](../../scripts/resident-worktree.mjs) and [controls](../../src/components/resident-permissions.tsx) |
| Regression checks | [Runtime tests](../../scripts/test-residents.mjs), [provider tests](../../scripts/test-resident-provider.mjs), [task and memory tests](../../scripts/test-resident-tasks.mjs) and [shared-checkout load test](../../scripts/test-resident-load.mjs) |

Missions retain their own review and delivery workflow. The cloud view runs on a server you supply. Provisioning virtual computers, sharing the app across human accounts, browser control and syncing agents between machines remain outside this implementation.
