# Persistent agents • implementation plan and handoff

Updated 2026-12-27. Aniket is the primary operator. Optimize for his existing Codex CLI workflow. Preserve other providers and keep the desktop session manager, Team tasks and Missions working independently.

## Decisions

- Agent Deck owns identity, notes, task state and history. Default to fresh CLI invocations with bounded context. With Native session, reuse a native session only for a continuation of the same task, provider, permissions and workspace.
- Prefer Codex CLI. Allow explicit Claude Code or a direct compatible API. Automatic routing must honor provider, data and cost constraints. No silent fallback to a separately billed endpoint. CLI usage still consumes provider quota.
- Support one trusted user per installation first. Local and private cloud are separate hosts today. No shared human accounts or cross-host replication until there are access boundaries.
- Keep iMessage, Blooio and GHL out of this work. Leave the client line and workflows untouched. No cloud provisioning, subscriptions or external communications authorized by this plan.

## Delivery sequence

Steps 1–5 are the scope of [PR #11](https://github.com/aniketnedunuri1/agent-deck/pull/11). See [next steps](#next-steps) for the follow-up roadmap and [AGENTS.md](../../AGENTS.md) for delivery instructions.

1. **Runtime defaults and provider policy.** Default new installations to Codex with CLI-only enabled. Allow changing the default CLI and model per host, plus overrides per agent. Enforce restrictions in the worker for direct messages, groups, retries and schedules. Changing preferences must preserve history and never reroute queued work silently. Check the current Codex flags before assuming the user's config is honored. Explicitly distinguish an idle worker from one that cannot start.
2. **Capacity and usage.** Allow ten independent read-only Codex tasks on a capable host, including a shared cloud checkout. Keep a per-host ceiling and resource checks, preserve one active turn per agent and ordered group replies. Keep writes isolated in Mission worktrees. Make daily limits optional with explicit opt-in. Test ten tasks under load, low memory, cancellation, pause, quota exhaustion and recovery. Never multiply workers by opening more tabs.
3. **Task continuity and memory.** Add durable task IDs, progress, evidence, pending decisions and next actions. Retain a source for extracted facts, support correcting and deleting them, scope by project and agent, keep private notes out of groups. Verify follow-ups beyond 30 turns, interrupted jobs and changing models. Add optional task-specific CLI resume only after verifying that permissions and context remain scoped. A resumable session should always have a portable checkpoint.
4. **Automatic routing.** Start with explicit rules, capability checks and per-task reasoning settings supported by the installed CLI. Use direct lookups for status. Show the chosen runtime, model and reason, with manual override. Evaluate on actual tasks for quality, duration and quota. Require explicit permission for provider changes and sensitive actions. Avoid adding an inference call to every message just to choose a model.
5. **Cloud and delegation.** Supervise both services on a chosen private host with persistent disk. Add host selection, authenticated outbound workers, workspace isolation, live progress and bounded delegation. Keep approval before writes. Verify sleep, reboot, network loss, independent jobs, revoked access and duplicate delivery. A cloud preview is not a live deployment.

## Next steps

**Steps 5.5 through 5.6.6 are implemented in source.** Keep automated tests isolated with simulated providers. Live CLI runs consume quota and require separate approval, as do deployment and any spending.

### Step 5.5 — Personal Codex integration and agent permissions

Implemented on `feature/resident-permissions` from `a200706` after PR #11. See the [brief](STEP-5.5.md) and [operations guide](README.md#tools--permissions).

- [x] Add independent per-agent choices for Codex configuration (Personal / Isolated), file access (Read only / Workspace write) and MCP tools (Restricted / Inherit personal MCP). Preview the effective permissions, model and effort before sending.
- [x] Let local interactive agents use approved personal Codex preferences while preserving the CLI login, explicit routing overrides, task continuity and billing policy. Verify what the installed CLI actually supports.
- [x] Keep existing profiles, queued work, cloud runs, groups, helpers and routines restricted by default. Check permissions at enqueue and launch, honor revocation and prevent retries from gaining access.
- [x] Run approved file changes in a task-specific Git worktree using Mission safeguards. Show the diff and test results in the task. Require separate approval for delivery and external actions, including MCP side effects.
- [x] Verify isolation, continuity, cancellation, retry and recovery with temporary repositories, databases, fake CLIs and mock MCP servers. Update the guide and handoff before Step 6.

### Step 5.6 — Native Codex sessions and multi-project agents

**In progress.** An agent is a persistent identity with a job. A session is a conversation about one task in one project. Commando coordinates work. Forge can work in two approved repositories at once, each with its own history, files and context window. The operator can open either session, take over and hand it back. Ghostty remains available for manual development. Use one conversational interface. Infer questions, requests and follow-ups from context without a Discuss/Execute switch. Ask when the scope is ambiguous and keep explicit approval for sensitive actions.

**First milestone — 5.6.1 and 5.6.2 together.** Design the task and project bindings before creating any native threads. Implement and verify each part in order on the active follow-up PR. Start with opt-in local direct tasks. Keep Step 5.5 available as an explicit choice. Never silently switch runners, send a second request after an uncertain result or fall back to a paid API. Preserve existing sessions, Team tasks, Missions, other providers and outbound workers.

#### 5.6.1 — Native Codex integration

- [x] Check the installed [Codex App Server](https://developers.openai.com/codex/app-server/) protocol and capabilities. Start a background process over local stdio. Verify the expected CLI account and supported preferences. Stream activity, usage, cancellation and completion into the existing queue. Deny unsupported approval requests until the operator can review them.
- [x] Persist a native thread reference per task alongside Agent Deck’s portable checkpoint. Resume only when the host, account, agent, project, workspace, runtime and effective permissions still match. Recheck grants before launch and resume. Never put credentials in task state.
- [x] Test context compaction, missing threads, permission changes and restarts. If a thread is unusable, offer a fresh thread from the approved task checkpoint with decisions, evidence and next actions. Preserve previous history and surface uncertain work for manual review.

#### 5.6.2 — Multiple projects per agent

- [x] Migrate the existing folder into an approved project list. Show the selected repository and worktree before sending. Bind each task to a canonical project. Share agent identity and explicitly global preferences only. Keep facts, drafts, history, approvals and checkpoints scoped to their project and task.
- [x] Allow parallel turns on independent tasks within host capacity, agent budgets and quota limits. Serialize turns within each task and preserve room ordering. Reject competing writes to the same checkout. Revoking one project must stop its work without disturbing another.

**Milestone demonstration** — use a fake App Server, temporary homes, a disposable database and two temporary Git repositories. Run two Forge tasks concurrently, interrupt one and let the other finish. Restart, resume the correct thread and force a checkpoint handoff after context exhaustion. Verify independent diffs, no cross-project context, no duplicate calls and no visible terminal. Repeat regression checks with the native option off. Reserve live validation for Step 6.

#### 5.6.2.5 — Engineering workspace readiness

- [x] On approved writes, detect stale detached task worktrees and advance clean ones along the same local source branch. Preserve edits, report holds and recover interrupted syncs.
- [x] Select a compatible installed Node for task commands and prepare isolated npm dependencies without network downloads or install scripts. Show preparation details during review and in Activity.
- [x] Give local native tasks a scoped checkpoint tool, including a continuation path for existing threads. Commit updates only with successful turns. Preserve the operator’s objective, concurrent edits and project boundaries.

#### 5.6.3 — Unified sessions and intervention

- [x] List agent-owned sessions alongside Ghostty sessions with owner, repository, task and live status. **Open session** shows the conversation and progress. **Intervene** pauses agent dispatch and transfers control at a safe turn boundary. **Return to agent** records the handoff and resumes the queue. Test two tabs and reconnects so only one controller can send.

#### 5.6.4 — Approvals and workspace access

- [x] For direct local Native sessions, remove the per-message **Approve and run** prompt for routine work. Let direct chats, follow-ups and read-only investigation proceed automatically within existing access. Approve isolated edits and tests once per agent and repository. Reuse that grant across tasks and restarts only in Agent Deck’s verified task worktrees. Infer intent from the conversation without a mode switch.
- [x] Show active grants and let the operator revoke them immediately. Recheck scope before dispatch and on retry. Require fresh consent for a different repository or expanded permissions. Never silently upgrade earlier single-run approvals. Test revocation with queued work and stale tabs.
- [x] Keep destructive changes to the approved checkout behind a reviewed patch. Require separate decisions for GitHub operations. Block unsupported external actions in folder-only sessions. The isolated copy is writable, including deletions, within the approved task scope.
- [x] Build a shared desktop and mobile inbox for supported native Codex command approvals. Show the agent, task, target and exact action. Bind each decision to one pending request. Reject stale, revoked and duplicate approvals. Verify denial, disconnect and recovery.
- [x] Offer read-only access, isolated worktrees and explicitly approved direct checkout editing through a reviewed patch. Show existing edits and warn about conflicts before direct writes. Keep worktrees the default for parallel edits. Require separate approval for external actions and delivery.
- [ ] Verify personal MCP, skills and plugins individually before enabling them. Keep unsupported integrations disabled. Only the operator-reviewed MCP status read is eligible.
- [x] Automate Git worktree management. Let the operator select a repository once. Create a task branch and isolated worktree from the intended base (normally `main`), then reuse them across restarts. Extend the local sync from 5.6.2.5 to remote base updates with network approval. Pause on conflicts or unexpected changes. Preserve the operator’s checkout and unrelated work.
- [x] Prepare a pull request from the tested changes. Require explicit approval before pushing or opening the PR and separate approval before merging. After merge or task closure, automatically clean up only Agent Deck’s own worktrees and branches when all work is safely preserved. Test dirty files, unpushed commits, concurrent tasks, interrupted cleanup and recovery.

#### 5.6.5 — Context-aware routing

- [x] Keep status lookups local. Test minimal or low effort for standalone greetings and higher effort for complex work. Use task context so a short follow-up like “do it” retains the relevant scope and approval requirements. Compare supported models within the approved account, honor overrides, show the choice and avoid an extra model call per message. Measure actual cost and quality in Step 6.

#### 5.6.6 — Delegation from Commando to Forge

- [x] Let Commando propose a scoped assignment to Forge, track the resulting session and report linked results. Start with one reviewed brief per task. Verify cancellation, duplicate delivery and restart. Never transfer a parent’s private context or tool grants implicitly. Step 8 expands this into multi-agent planning, dependencies and budgets.

### Step 5.7 — Folder access and independent verification

- Apply one canonical project policy at grant and launch. Reject overlapping and private folders and recheck the final Native workspace, permission profile and approval mode on resume.
- Let the operator limit each approved folder, opt into public web search and enable [isolated Node and browser checks](README.md#folder-access-and-automatic-verification).
- Keep the task answer, current activity and verification result together. Show blocked checks separately from failed assertions. Offer one bounded repair under a reviewed Folder only grant and preserve the linked Forge result.
- Keep host commands, additional projects, MCP and delivery under their existing approval boundaries. Verify real Docker and Chromium operation before calling this workflow validated on an operator machine.

### Step 6 — Validate real Codex tasks locally (complete)

- [x] Pick representative read-only tasks with verifiable answers, such as a setup review, a test coverage question and a debugging investigation. Record the expected evidence before running them.
- [x] With approval, use the existing Codex CLI account and a temporary data directory. Compare Auto with manual effort settings on the same tasks and model. Record quality ratings, elapsed time, reported tokens and any observable quota changes using the [routing guide](README.md#automatic-routing). Mark missing usage data as unknown.
- [x] Verify checkpoint continuity beyond 30 turns, after interruption and on retry. Check that helpers receive only the reviewed brief from the parent and that status lookups use no provider calls.
- [x] With approval, compare Personal and Isolated on the same local task. Confirm which preferences and tools were available, then review a disposable worktree edit and verify the original checkout stayed unchanged.
- [x] Record results and a routing recommendation here. Add regression tests for any rule changes. Keep CLI-only defaults and explicit provider selection.

### Step 6.5 — Personal Codex permissions (local direct tasks)

- [x] Offer [Mac access](README.md#mac-access) on new local Native Codex tasks, with a separate review per message and automatic Codex escalation review. Keep other providers, existing sessions and background work separate.
- [x] Verify profile drift, unexpected roots, resume and non-transfer of approvals. Check the real runtime without sending a model prompt.

### Step 6.6 — Desktop tools and direct project editing

- [x] Add independent, task-bound options to the per-message Mac review for local Native Codex agents. Check the signed-in workspace and decline unsupported tool approvals.
- [x] Test review, resume, config drift, direct checkout selection and desktop/mobile controls.

### Step 7 — Verify an always-on private host

**Shared Deck handoff, 2026-12-27.** [Shared mode](SHARED.md) gives the Mac and phone one private server, one project catalog and the same queue for regular chats and persistent agents. The worker validates project selection independently and serializes reviewed edits. The original workspace key preserves existing cloud history. The optional offline import moves settled direct chats, checkpoints, agent notes and facts without copying local grants or scheduling duplicate work.

The private host supplies one shared dashboard API to the Mac launcher and phone bookmark. A live, approved Codex test in an empty project received a reply in a 375 px browser after the sending desktop browser closed. Temporary test data was removed. Both widths showed the same roster and projects. Claude remains selected for its existing chats and still needs a CLI and login on the worker. No additional Mac files were imported. Physical Mac sleep, a real phone, host recovery and backup restoration remain to be tested.

Isolated checks passed on Node 24 with simulated providers. Ran npm run test:agents (220 tests), npm test, TypeScript, targeted ESLint, the production build, both browser suites and the Mac build with --no-install. The shared browser check imported a sample folder, reopened a regular conversation at 375 pixels, reviewed a write and resumed a new persistent task at 1280 pixels. The production build retains existing dynamic tracing warnings. The dashboard update passed the same checks with a phone browser already open before project creation. Its live test was separate from the simulated suite.

**Original interface follow-up.** Shared mode now uses the original SessionDetail and NewSessionDialog components, with the cloud queue supplying messages and actions. Regular session counts exclude persistent tasks. Shared chat names, read markers and close/restore state use the additive chat_cards table. No transcript deletion is involved. Cloud task controls remain available from Open terminal. Local tools still require the Mac window. Node 24 passed 221 agent tests and 71 other tests, typecheck, targeted lint, production builds, isolated desktop and phone browser suites, and Mac packaging. Checks used synthetic chats and simulated providers.

**Companions and New task.** The packaged Mac app now runs the shared dashboard locally and relays only Deck requests to the private host. The phone uses the same dashboard components. Shared sessions default to the remote queue. Native launches, Missions, Workflow inbox and local Team tasks need the Mac. Reviewer supports a read-only follow-up on the shared worker. Companion IDs and XP come from saved counters, completed shared turns and deduplicated milestone hashes. Node 24 passed 294 automated tests, both simulated browser suites, targeted lint, production builds and Mac packaging. Browser tests cover project selection, Reviewer, milestone persistence across clients and cross-device chat continuation. No additional live provider runs were used.

- [ ] Select a private host and persistent disk with the operator. After deployment approval, configure the [two supervised services](README.md#supervised-outbound-worker), private access and backups.
- [ ] Start independent jobs, close the browser and let the Mac sleep. Check progress and review results from a phone and laptop.
- [ ] Test a real host reboot, network loss, credential revocation and duplicate delivery. Verify saved tasks survive, uncertain runs require manual retry and no job runs twice. Record recovery evidence and remaining limitations.

### Step 8 — Let a lead agent propose and coordinate work

- [x] Turn a goal into a reviewable plan with proposed specialists, briefs, dependencies, runtimes and a run budget. Show what each helper will receive before approval.
- [x] Run approved independent subtasks in parallel within existing limits. Persist progress, decisions and remaining budget. Test pause, cancellation and recovery without duplicate calls.
- [x] Consolidate reviewed results into the parent checkpoint with links to supporting replies. Account for any synthesis call in the approved budget. Keep writes in separately approved Missions.

### Step 9 — Make daily operation easier

- [ ] Add a host-wide dashboard for active, queued, blocked and failed work, with links to tasks and pending decisions.
- [ ] Add opt-in completion and decision notifications, plus searchable task history and memory that respect project and privacy boundaries.
- [ ] Show usage and reliability trends by provider, model and effort, including duration, ratings, failures, retries and quota holds. Verify desktop and mobile workflows alongside sessions, Team tasks and Missions.

## Current implementation and verification

- [Operations guide](README.md) and editable [architecture](architecture.excalidraw) and [lifecycle](lifecycle.excalidraw) diagrams describe the first working release.
- [Runtime](../../scripts/residents.mjs) stores SQLite profiles, groups, queued turns, schedules and a worker lease. The host queue supports 1–10 concurrent runs, including independent agents sharing one read-only checkout. The ceiling defaults to 10. Each attempt times out after 15 minutes. Daily caps are opt-in for new agents and existing caps survive upgrades. Interrupted running jobs require manual retry.
- [Provider](../../scripts/resident-provider.mjs) builds context from a portable task checkpoint, private notes and sourced facts for direct work, and up to 30 completed turns of the same task within 32,000 **characters**. [Runner](../../scripts/agent-runner.mjs) uses ephemeral Codex or read-only Claude. Codex passes --ignore-user-config and explicitly applies approved defaults through the [Codex adapter](../../scripts/resident-codex.mjs). Approved local writes use [isolated task worktrees](../../scripts/resident-worktree.mjs). Compatible HTTP is chat only. Operators review and save project facts explicitly.
- [React UI](../../src/components/residents.tsx), [types](../../src/lib/residents.ts), [route](../../src/app/api/residents/route.ts), [startup](../../src/instrumentation.ts). Desktop opens a Mission draft for manual review. Cloud uses the configured workspace. Single-user only.
- Baseline tested with npm test, TypeScript, targeted ESLint, production build, desktop and mobile cloud-preview browser workflows and an Electron utility-process smoke test. Providers were simulated, no real model calls. The Mac build in dist was built with --no-install. No installed app replacement or live cloud deployment.
- Use Node 24. Run npm run test:agents, npm test, npx tsc --noEmit and npm run build. Use ./scripts/build-app.sh --no-install if packaging. Use a temporary DECK_RESIDENTS_DIR and fake CLI/loopback provider for QA. Do not touch real histories.
- Before editing, read AGENTS.md and relevant node_modules/next/dist/docs guides. The worktree contains previous uncommitted changes, including unrelated edits in shared files. Review git status and diffs. Do not reset, blanket-stage or overwrite them.

## Resume here

**Step 6.6** — CLI 0.180.0 reported browser, computer and connected app tools in an ephemeral thread using the personal profile. The real CLI required a complete transport definition even for the disabled Motion server. Offline Docker tests, production build, TypeScript, lint, packaged startup and Chromium at 1280 and 375 passed. No live model turn or external action was attempted. Confirm live tool use separately with a user-selected test. See [Mac access](README.md#mac-access) for scope and limits.

**Step 6.5** — On macOS, CLI 0.180.0 confirmed the named personal profile, expected writable roots, network mode and automatic reviewer in an unsigned-in offline thread. No model turn was started. Simulated tests covered first use, resume, policy changes and rejection of broadened roots. The full offline Docker suite, production build, TypeScript, targeted lint and the 1280/375 Chromium permission checks passed. Mac access covers Codex filesystem and shell networking. App tools, publishing and unsupported interactive requests retain separate restrictions.

**Forge chat follow-up** — Direct Forge replies lead with the result or blocker. Long replies expand in place. Details contains run metadata, copy and rating controls, passed test output and full-run retries. The worker owns the automatic test badge. Failed and blocked checks keep the reason visible. Draft fix and Draft diagnosis fill the composer without sending a request. Activity retains the original reply. Tested on desktop and mobile with a simulated worker.

**Step 6 completed on 2026-12-27.** Keep CLI-only routing, explicit provider selection and current effort rules. All eight answers met the [predefined evidence](STEP-6.md). Debug Auto took about four seconds longer than Medium in this sample. One pair per task cannot establish a reliable advantage. Step 7 requires a separate hosting decision.

Fresh CLI 0.180.0 used the existing ChatGPT account and pinned gpt-6.3-astra on the four-file sample from the Step 6 draft based on 026df10. The first Setup A failed after 497 ms with no retained cause or usage. Excluded that run and started a clean evaluation with a separately approved retry. The seven follow-ups ran sequentially with no retries. Worker-reported counts follow. Quota changes were unknown throughout.

| Task | Configuration | Setting | Requested effort | Rating | ms | Input tokens | Output tokens |
| --- | --- | --- | --- | --- | ---: | ---: | ---: |
| Setup A | isolated | auto | low | helpful | 10334 | 19737 | 190 |
| Setup B | isolated | medium | medium | helpful | 10585 | 29602 | 222 |
| Coverage A | isolated | low | low | helpful | 20519 | 45242 | 543 |
| Coverage B | isolated | auto | medium | helpful | 20256 | 41855 | 588 |
| Debug A | isolated | auto | high | helpful | 24067 | 43762 | 820 |
| Debug B | isolated | medium | medium | helpful | 20038 | 31832 | 563 |
| Preferences A | isolated | default | provider default | helpful | 10680 | 30417 | 208 |
| Preferences B | personal | default | medium | helpful | 8673 | 19757 | 183 |

Personal supplied the saved medium effort and Isolated left it unspecified. Both kept the model pin. Both restricted MCP, hooks and plugins. Activity showed workspace inspection and file reads. The exact available tool list was unobserved. The report confirmed eight matching turns and four rated pairs. Workers stopped after each task.

**Local checks** used fixtures for 31-turn continuity, interruption, explicit retry, helper isolation and zero-call status. A disposable one-word patch appeared in the task diff with source HEAD, status and contents unchanged. No live write or extra provider calls were needed. Offline Docker passed the full test suite, build, TypeScript and Chromium at 1280 and 375 pixels. Targeted ESLint passed. Existing build tracing warnings remain.

**Step 5.7 · implementation on the PR #12 line, worker acceptance pending** — Based on `37dcafd`. See [folder access and automatic verification](README.md#folder-access-and-automatic-verification). Upgrade the server and worker together. The additive migration preserves tasks and checkpoints. Older Native bindings cannot prove the final workspace and policy, so recover them explicitly from the checkpoint. Resolve existing nested approvals before restarting affected tasks. Both optional switches default off. A reviewed Forge assignment pins its folder revision. Generic helpers, groups and routines keep their restricted routes.

Node 24.13.1 verification used disposable databases, repositories and simulated providers. The standard suite passed all 203 agent and 71 other tests with real loopback. TypeScript, targeted ESLint, shell syntax, whitespace checks and the default Turbopack production build passed. Use Turbopack for the configured Tailwind loader. The Webpack fallback omitted utility styles. Sandboxed Chromium in Docker exercised the production build at 1280 and 375 pixels with synthetic data. The browser test now checks dialog placement and fails on browser launch errors.

**Offline verification follow-up** — The Step 6 worktree passed the isolated install, tests, build, TypeScript and desktop/mobile Chromium checks with Docker networking disabled. Next.js adapts older ESLint plugins, but npm requested registry metadata for their ESLint peers. Three version-specific peer overrides now select the root ESLint. Keep the local setup allowlist in sync and remove the overrides as upstream support lands. The dependency test resolves the lockfile with an empty cache and strict peers. Live Codex validation remains separate.

**Next acceptance check** — Real Docker worker fixtures verified offline npm checks, private loopback, failure detection, a corrected rerun, cancellation, cleanup and headless Chromium. The production browser test ran separately in the isolated image. Verify the linked automatic repair flow with an approved Forge assignment and confirm current Codex App Server permission metadata before live rollout. The local sandbox blocked the offline App Server probe. Keep Step 6 live benchmarking and Step 7 hosting separate.

**Default Codex folder permissions** — Existing and future persistent Codex agents use [named folder permissions](README.md#trusted-projects-and-command-review) for read-only and write commands in both runners. The selected project, snapshot or worktree is the only project root per turn. This also applies to Codex helpers and team plans. New native project trust automatically disables host command exceptions. Existing Trusted grants and one-time native writes still require a separate decision to allow any host command. Claude CLI, Missions, Team tasks and desktop sessions keep their own policies.

Node 24.13.1 passed 178 agent and 71 other tests, typecheck, targeted ESLint, production build and desktop packaging. Chrome verified Retry at 1280 and 375 pixels with a simulated provider. Codex 0.180.0 on macOS confirmed both native profiles without a live model. In disposable folders, both profiles denied sibling and symlink reads and outside writes. A local npm test could write only under the write profile. Fresh CLI also denied an outside image request with a simulated model.

**Read-only Codex project configuration** — Local Codex reviews such as Commando on an approved secondary checkout can use [a temporary copy of committed files](README.md#cli-account-and-supported-preferences) when the project config matches the Git index and HEAD. Fresh CLI gets a new directory per attempt. Native uses the same private location on resume. The approved project remains the task identity. Existing worktrees, writes and outbound runs keep their original checks. Changed configs, symlinks and ancestor layers stay blocked. No additional file, MCP or provider permissions follow from this change.

Node 24.13.1 passed 176 agent tests and 71 other tests, typecheck, targeted ESLint, the production build and desktop packaging. Desktop and mobile Chrome verified Retry with the packaged server, a disposable Git project and simulated Codex. No live providers were used.

**Step 8 · Local team plans** — Forge implemented [team plans](README.md#team-plans-with-a-lead-agent) in an isolated task. The project header and task links let the operator follow work as it runs. The lead’s session stays active while specialists work. Approval pins the latest proposal, edited briefs and specialist routes. A single SQLite transaction reserves up to three delegation slots. The worker holds dependent steps until prerequisites complete. Failures stop descendants, including after lease recovery. The operator can save reviewed excerpts and links in the parent checkpoint without an extra model call.

**Engineering handoff** — For implementation, Commando can propose [a reviewed Forge assignment](README.md#reviewed-forge-assignments) on a shared approved project. A team plan is for read-only checks. Persistent Codex specialists run under the restricted Fresh CLI `deck-read` profile. Other providers need their own isolation review. Use a direct Forge task for an [approved existing PR update](README.md#update-an-existing-pull-request). There is still a manual handoff between a reviewed plan, engineering changes and delivery. Preserve separate operator approval for external actions. Step 6 live benchmarking and Step 7 hosting remain open.

One plan per task with one attempt per specialist. Dependencies control order only. The parent receives no automatic result sharing. Restart the worker and server together when upgrading.

Node 24.13.1 passed 174 agent tests and 71 other tests, typecheck, targeted ESLint, production build and desktop packaging. Chrome at 1280×810 and 375×810 verified drafting, specialist review, approval, checkpoint consolidation and opening the full linked reply against the packaged server with simulated providers. Desktop also verified the sidebar while running, pause and cancellation before a dependent step started. Tests used disposable state. The privacy regression now checks the actual fixture secrets without treating a macOS `/private/` path as leaked context.

**Task location in chat** — The [project header](README.md#multiple-projects) shows the source branch and task commit distance. Open it for the verified task path, task branch, source and commit IDs. [Local comparisons](../../scripts/resident-location.mjs) use the recorded source where available. GitHub checks are explicit and read-only. Scoped results include the check time and can also come from a verified update to an existing PR. Opening chat does not fetch, synchronize, publish or start a model turn.

Node 24.13.1 passed 161 agent tests, 71 other tests, typecheck, targeted ESLint, production build and desktop packaging. The installed app retained all task IDs, Folder only and the skill catalog. Browser checks at 375, 900 and 1280 pixels switched between a detached task one commit behind and a current managed task, using a disposable repository, temporary database and simulated GitHub CLI.

**Personal skills and existing PR updates** — [Personal native chats](README.md#personal-skills) expose a filtered skill library and explicit skill mentions. Only instructions and supported helper files enter the private session. Plugin execution and additional connections remain disabled. [One operator approval](README.md#update-an-existing-pull-request) can cover one direct task and a tested update to a matching existing feature PR. The model cannot select or authorize the destination. No merge, deployment, checkout mutation or automatic retry follows. Keep host and worker versions aligned. Live CLI validation remains Step 6.

Node 24.13.1 passed 157 agent tests and 71 other tests, typecheck, targeted ESLint, production build and desktop packaging. Desktop and mobile checks used a fake skill and temporary project. PR tests used simulated GitHub responses and a disposable Git remote. The installed app retained task IDs, Folder only and discovered the personal skill catalog. Live model use and a live worker push remain unverified.
**Task history follow-up** — [Task history](README.md#unified-sessions-and-intervention) keeps live tasks, pins, the current selection and one recent completion in the expanded sidebar. Search all approved projects or open the project picker from chat. Pin, rename, archive and restore persist across restarts. Archive preserves task data and worktrees. General remains the default conversation per project. Browser checks with 200 named tasks across two disposable projects covered desktop and mobile navigation, filters, pinning, renaming, archiving, restoration and opening a reply in another project. Node 24.13.1 passed 147 agent tests and 71 other tests, typecheck, targeted ESLint, the production build and desktop packaging.

**Task visibility follow-up** — [Task navigation and logs](README.md#unified-sessions-and-intervention) add cross-project task links, live progress, local Native Codex event history and full replies in Activity. Task tools hold takeover, workspace changes, thread reset and eligible helper delegation. Empty expired holds require one explicit Resume chat action. Pending work retains the original takeover safeguards. Install the UI and worker together. No live Step 6 validation was performed.

Node 24.13.1 passed 144 agent tests and 71 other tests, typecheck, targeted ESLint, the production build and desktop packaging. Desktop and mobile browser checks used two disposable projects and simulated Codex sessions to verify task switching, live logs, completed replies and idle hold recovery.

**5.6.6 handoff** — [Reviewed Forge assignments](README.md#reviewed-forge-assignments) use one explicitly reviewed brief per local Commando task. A completed proposal grants no authority. The SQLite assignment, native task, queued turn and attempt link commit together. The worker checks Forge’s own project, route and permissions again. For writes, the original Folder only grant must remain valid. Generic Delegate stays separate. Upgrade the UI, server and worker together.

Node 24.13.1 passed 140 agent tests and 71 other tests, TypeScript, targeted lint, production build and desktop packaging. Simulated desktop and mobile assignments verified edited briefs, private memory isolation, read-only and Folder only access, results and return links. The shared project setup dialog grants no access.

**5.6.5 handoff** — [Context-aware routing](README.md#automatic-routing) shares deterministic rules between the composer and queue. Local status stays out of provider context. Standalone greetings use low effort. Direct follow-ups use the selected checkpoint and latest completed exchange. The server checks for stale context and preserves workspace and delivery reviews. Native Codex compares visible models on the verified account by effort support, pins the selected model for resume and retry, and fails closed on an incompatible selection. Upgrade the UI, server and worker together for the new follow-up expectation and nullable turn columns.

Node 24.13.1 passed 132 agent tests, 71 other tests, TypeScript, targeted ESLint, production build and desktop packaging. Desktop and mobile browser checks verified greeting, debugging, follow-up and local status routing with simulated providers. Explicit negative instructions such as “do not push” remain distinct from requests to deliver. Real account availability, cost and quality remain for Step 6.

**5.6.4 workspace handoff** — [Workspace actions](README.md#review-workspace-actions) pin the approved checkout’s branch on creation, including linked feature checkouts. Review direct patches, remote sync and each delivery step independently. Cleanup preserves ignored dependency directories and verifies the merge parents. Upgrade the UI, server and worker together. Existing detached tasks stay detached.

Folder only blocks host exceptions. Inside the disposable worktree the write grant includes deletion. No per-file prompt protects uncommitted task files. See the personal skills follow-up for the current native behavior. Executable plugin integrations remain disabled. Outside folder-only mode, approving a host command also trusts its dependencies.

Node 24 passed 121 agent tests and 71 other tests, typecheck, targeted lint, production build and desktop packaging. Isolated browser checks at 1280 and 375 pixels exercised cancellation and applying a patch. Remote delivery used simulated GitHub responses. Live delivery remains unverified.

**Earlier 5.6.4 progress** — [Project trust and command review](README.md#trusted-projects-and-command-review) are available for local Native Codex workspace writes. Grants are bound to the agent, repository identity, permissions and CLI account. The sandbox stays on for routine work. A command outside the sandbox needs one explicit decision and can access host files and the network, including through nested scripts. Review those scripts before approving. The worker requires the user reviewer and declines unsupported requests. This does not automate host-level loopback tests or provide individual checks on every file operation inside a writable worktree.

Node 24.13.1 passed all 103 agent tests, full npm test, typecheck, targeted lint, production build and packaging. Six pre-existing tracing warnings remain. Codex 0.180.0 accepted manual review offline. Chrome desktop and mobile verified project trust, command approval, restart, automatic follow-up, denial, revocation and checkpoint recovery on a simulated provider. No live model calls.

**Folder-only access** — A local native write grant can be narrowed to the task worktree and minimal runtime files. Choose **Trusted → Limit commands to this folder** for each agent and repository. The worker disables escalation and command networking, checks the named profile and keeps it on resume. TCP-based tests still require a separate isolated environment. Codex 0.180.0 accepted the profile offline. A disposable Mac checkout passed a Node test and the Next Webpack build, with adjacent folder and shared temporary file reads denied. Native resume used a simulated provider. Node 24 passed all 104 agent tests, full npm test, typecheck, lint, default production build and packaging. Verified desktop and mobile with a mock command escalation. Forge’s separate delivery patch remains under review.

**Command review follow-up** — The waiting turn now shows **Needs approval** and a **Review command** button in Chat and Activity. Intervening while an approval is pending warns that taking control denies it. Verified in packaged Chrome views at 1280 and 375 px using fake native requests, including cancelling takeover, approving once and denying. Node 24 passed all 103 agent tests, full npm test, typecheck, targeted lint, the production build and packaging.

**5.6.3 handoff** — [Unified sessions](README.md#unified-sessions-and-intervention) adds a desktop roster and direct task navigation. SQLite stores task holds, revisioned controller leases and handoff events. A running turn settles before takeover. Controller turns can pass held requests while preserving actual execution order in history and checkpoints. A disconnected controller leaves dispatch on hold until explicit reclaim. Existing provider limits, approvals and Ghostty operations remain in place. Upgrade web and worker together.

Review fixed a stale lease check at dispatch and removed generated delegation briefs from the roster. Node 24.13.1 passed seven session tests, all 98 agent tests, full npm test, typecheck, targeted lint, the default Turbopack production build and packaging. Six existing upload and ship warnings remain. Chrome verified a packaged session in two tabs at 1280 and 375 px, including opening, exclusive control, disconnect, lease expiry, reclaim and return. Simulated state only. Forge’s original detached worktree retains its uncommitted draft. Start new development in a new task from the reviewed branch.

**Next action** — wait for explicit approval before Step 6 live validation. Keep PR #12 open.

**Native login follow-up** — Codex 0.180.0 requires the experimental API capability for external ChatGPT tokens. Reproduced the initialization rejection offline with synthetic credentials. The updated worker passed sign-in and reached workspace discovery, which requires network access. Added distinct, sanitized compatibility and account errors and checked the routed workspace ID when present. A simulated retry from the previous desktop build completed on the new bundle and was verified on desktop and mobile. Node 24 passed 76 agent tests, full npm test, TypeScript, targeted lint and production build. No automatic prompt replay.

**Native resume follow-up** — Codex 0.180.0 writes a trust marker for the main Git checkout when starting a workspace-write thread in a linked tree. Reproduced offline without a model turn. The worker isolates only a single matching entry and rejects unrelated configuration. Node 24 passed 91 agent tests, full npm test, typecheck, targeted lint and production build. In the packaged app, a desktop retry of a previously blocked simulated turn resumed the same thread and updated the checkpoint. Mobile Activity confirmed the resume. No live task replay.

**5.6.2.5 handoff** — [Workspace readiness](README.md#engineering-workspace-readiness) runs on the next approved write. Node 24.13.1 passed 90 agent tests, full npm test, TypeScript, targeted lint, production build and desktop packaging. The build retained six upload and ship tracing warnings. In a disposable repository initialized from `ccb5014`, a task created with the previous bundle advanced to the new local baseline on the same path, copied independent dependencies, ran Next 16.5.0 and a Node test, and resumed a simulated Codex thread. Chrome desktop and mobile verified the saved checkpoint. Codex 0.180.0 accepted the tool registration and Node shell configuration offline. Live Forge was not dispatched.

**Memory pressure follow-up** — local and outbound persistent workers allow one new start per second during elevated macOS pressure, respecting the concurrency ceiling. Critical pressure holds new starts. Active runs continue. Mission scheduling is unchanged. Node 24 passed 75 agent tests, full npm test, typecheck, targeted lint and production build. Packaged desktop and mobile layouts showed a simulated task queued at critical pressure and running at elevated pressure without resubmission.

**5.6.2 follow-up** — Forge’s first workspace write stopped before model submission because Agent Deck tracks a Motion MCP configuration. [Worktree preparation](../../scripts/resident-worktree.mjs) now isolates the pristine tracked config on creation and retry. Tests cover fake native tasks with project MCP config, clean Git status, changed files and symlink preservation. Reproduced the block with the old desktop worker and a temporary Git repository. Chrome desktop approved a retry on the new bundle with a simulated provider and mobile verified the result. Node 24 passed 73 agent tests, full npm test, typecheck, targeted lint and production build. The original prompt was left for operator retry.

**5.6.2 handoff** — [Multiple projects](README.md#multiple-projects) uses the existing canonical profile folder as primary and stores additional grants in [resident_projects](../../scripts/resident-projects.mjs). Only direct local Native session tasks can run in parallel on one agent. [Project tests](../../scripts/test-resident-projects.mjs) use a fake App Server and disposable Git repositories for concurrent writes, interruption, restart, checkpoint recovery, isolation, stale settings, revoked grants and capacity. Chrome at 1280×810 and 375×810 verified switching, separate drafts and simulated replies. Desktop added a project and mobile revoked it. The temporary worker used simulated memory capacity. Node 24.13.1 passed 72 agent tests, full npm test, typecheck, targeted ESLint and production build. The installed app was left unchanged.

**5.6.1 handoff** — the opt-in [Native session runner](README.md#codex-sessions) uses [stdio](../../scripts/resident-native.mjs) and [per-task bindings](../../scripts/resident-threads.mjs). Existing tasks and clients default to Fresh CLI. Codex 0.180.0 schema, initialization and sandbox responses were inspected with temporary homes, denied network and no model turn. File-backed login and turn execution were simulated. Native supports no automatic credential refresh, keychain login or interactive approval yet. The [fixture](../../scripts/fixtures/fake-app-server.mjs) exercises account drift, quota holds, cancellation, compaction and explicit checkpoint recovery. Node 24 checks covered 65 agent tests, npm test, TypeScript, targeted lint and production build. Desktop and mobile Chrome verified native creation, resume and checkpoint reset using a fake CLI and simulated memory availability.

**Step 5.5 handoff** — stop the old server and detached worker, back up state and reload every tab after updating. In **Persistent agents → Agent settings → Profile**, new local Codex profiles default to Personal with read-only files and restricted MCP. Existing profiles and queued jobs retain restricted access. The queue pins permissions, model and effort. Changes cancel affected direct turns. Local writes require per-turn approval and persist under the task’s **Worktree** button. Review retained files before retrying an interrupted job. Delivery remains separate.

**Verification** — Node 24.13.1, isolated homes, SQLite, Git repositories, simulated providers and loopback MCP. All 56 agent tests, npm test, TypeScript, targeted ESLint and the production build passed. Two fake Codex runs changed and tested independent JavaScript files while the source stayed clean. Tests covered migration, stale routing, cancellation, recovery, revocation, rejected external tools and outbound restrictions. Chrome at 1280×810 and 375×810 covered the profile, approval and cancellation, retry, Activity, local status, retained diff and read-only follow-up. The UI used simulated available memory after macOS reported pressure. The production mobile view also saved an independent MCP selection, and stale API requests received HTTP 409. The standalone Team smoke test passed. The separate Mission smoke test timed out with high host pressure and zero permitted launches. All six Mission tests then passed using simulated healthy CPU and memory in a temporary standalone copy. No capacity rules changed in source. The build retains six existing tracing warnings in upload and ship.

**Limits** — Codex 0.180.0 was checked offline with synthetic settings. Fresh CLI imports model and reasoning defaults only. Local Markdown skills and instructions can still be discovered in either mode. Plugins and hooks remain disabled. Inherit supports reviewed, host-allowlisted loopback `read_status` only. No unrestricted MCP or side-effecting calls. The worktree preview is filtered and bounded. No live login, real model, actual quota comparison, deployment, app replacement or customer workflow was exercised.

Steps 1–5 are implemented in source. Open **Persistent agents → Runtime settings**. Fresh workspaces default to Codex and CLI only. Existing API agents retain prior access on upgrade. Server checks apply to profile saves, sends, groups, retries and schedules, with a second check at worker claim. Settings persist in SQLite. Step 5.5 adds the supported personal defaults described above.

The worker checks memory before each batch and starts at most two runs per second. A shared SQLite startup reservation and worker lease prevent extra tabs from increasing capacity. Local native tasks can run concurrently. Other runs keep the agent-wide lock and rooms preserve reply order. Recognized quota failures hold queued work for that provider across restarts. The failed attempt still requires manual retry. The ceiling applies to one installation’s database. See the [operations guide](README.md#turn-lifecycle) for thresholds and recovery.

Step 2 verification used isolated data and simulated providers. The [load test](../../scripts/test-resident-load.mjs) held ten fake Codex processes in a single cloud checkout, cancelled one and admitted an eleventh. Runtime tests cover low memory, pauses, retries, daily limits, provider recovery, upgrade compatibility and worker contention. The full test suite, TypeScript, targeted ESLint, production build and desktop and mobile cloud-preview browser checks passed. No paid calls, live deployment or Mac app replacement. Restart older workers when upgrading.

Step 3 adds [project-scoped tasks and memory](README.md#tasks-and-memory). Each conversation has General plus named tasks. The first completed prompt can seed an objective. The most recent completed reply supplies a source and excerpt. Progress, evidence, pending decisions and next actions are editable. Direct replies can be saved as sourced facts, corrected or deleted. Existing histories migrate to the current project’s General task because old turns lack a workspace identifier. Stop older workers before upgrading.

Task tests cover a 31-turn gap, changing models, interrupted work, retries, migration, stale edits, project changes and room privacy. Desktop and mobile cloud-preview checks used temporary databases, mock Codex and simulated memory availability. The installed Codex resume help did not establish equivalent read-only sandbox and memory isolation. Keep fresh CLI calls until those guarantees can be verified for a specific task, workspace, provider and permission set.

Step 4 adds [automatic routing](README.md#automatic-routing) and per-task Codex reasoning. The same deterministic rules drive the composer preview and server decision. Queued work and retries retain their runtime. Local checkpoint lookups never invoke a provider or become the latest answer. Provider changes require manual profile selection. Use the guide’s aggregate query and local ratings for real quality, duration and token comparisons when live use is authorized. Simulated tests cannot establish actual quota savings or quality.

Step 4 verification used Node 24.13.1, temporary SQLite databases, CLI stubs and loopback HTTP. All 29 agent tests, npm test, TypeScript, targeted ESLint and production build passed. Chrome checks at 1200×870 and 375×700 covered direct and mixed rooms, local status, preserving drafts, reasoning overrides, ratings and blocked writes. Turbopack still warns about filesystem tracing in upload and ship. Restart the web service and worker together and reload old tabs after upgrading.

Step 5 adds [explicit delegation](README.md#delegating-a-task), [independent host selection](README.md#choose-a-host) and an optional [supervised outbound worker](README.md#supervised-outbound-worker). One installation owns each queue. A reviewed brief can start up to three pending helper tasks in the same workspace, one level deep. Progress and retry links persist. The operator reviews results before bringing them back. The worker polls the web service on loopback under a separate account. The two [systemd units](systemd/) are templates.

Step 5 verification used Node 24.13.1, isolated temporary state and simulated providers. All 42 agent tests, npm test, TypeScript, targeted ESLint and the production build passed. Tests cover simulated sleep and lease expiry, service restart, network loss, independent jobs, cancellation, quota, revoked tokens, duplicate delivery, project isolation and delegation limits. Chrome at 1230×830 and 375×700 covered host links, approval, billing warnings, live progress, parent/child navigation and draft preservation. Separate production web and outbound runner processes on loopback used fake Codex. Restarting the web service preserved the queue. Token rotation rejected the old worker, and the replacement continued after lease expiry. No real model calls, deployments, Mac app replacement or changes to client workflows.

**Operational follow-up** — no private host was selected or provisioned. The Linux service manager, real reboot, private network identity and persistent volume still require verification on the chosen host with deployment approval. Keep one trusted operator per installation. Review real routing results only when live use is authorized. The standalone build is the documented launch path for the new services. Existing Turbopack tracing warnings concern upload and ship.
