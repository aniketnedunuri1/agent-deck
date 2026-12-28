# Step 5.5 implementation prompt

Implement **personal Codex configuration, workspace writes and MCP permissions** for Agent Deck persistent agents. Complete Step 5.5 only. The goal is to let me work with my usual Codex preferences from a persistent chat, approve an isolated code change and return to that same task later. Keep using background CLI processes without opening Ghostty windows.

## Start here

Read [AGENTS.md](../../AGENTS.md), [PLAN.md](PLAN.md), [README.md](README.md) and the relevant installed guides in `node_modules/next/dist/docs/` before writing code. Use Node 24. Use subagents where helpful.

PR #11 merged into `main`. Check Git status, fetch the latest `main` and use a clean follow-up worktree based on it. If this brief exists only in the original checkout, carry over just the Step 5.5 documentation edits in these four files. Leave all other work in place. Preserve desktop sessions, Team tasks, Missions, Claude Code, compatible chat and the current local and outbound worker modes.

## What to build

Add **Tools & Permissions** to each Codex agent profile. Show the effective choices in the composer and Activity, including any restrictions imposed by the host or task.

| Control | Behavior |
| --- | --- |
| Personal / Isolated | Personal uses supported preferences from the local worker account. Isolated keeps the existing restricted launch behavior. Preserve the existing CLI login in both modes. |
| Read only / Workspace write | Read only remains the default. Workspace write lets the operator approve edits and tests for a specific task in an isolated Git worktree. |
| Restricted / Inherit personal MCP | Restricted is the default. Inherit lets the operator review and enable personal MCP servers for this agent. File access and external tool access are independent. |

Recommend Personal for new local interactive agents. Keep existing profiles and pending jobs isolated, read-only and restricted on upgrade. Keep cloud workers, routines, rooms and delegated helpers restricted by default. A direct-chat grant must never silently carry into another execution context.

### Personal settings and tools

- Inspect the installed CLI version, help and capabilities. Start with [the runner](../../scripts/agent-runner.mjs), [provider](../../scripts/resident-provider.mjs) and [routing rules](../../scripts/resident-routing.mjs). Verify model, effort, instructions, skills, plugins and MCP behavior individually. Document unsupported combinations.
- Preserve explicit model and reasoning choices. Show when a personal default applies and when an Agent Deck override wins. Keep local status lookups free of model calls. Never silently switch providers, redirect to a separately billed endpoint or enable a paid fallback.
- Enforce restrictions independently of personal and project configuration, hooks, plugins and MCP servers. Simply dropping `--ignore-user-config` is insufficient. If the installed CLI cannot enforce a combination, disable it with a clear explanation. Keep credentials and raw configuration out of prompts, databases, logs, browser responses and outbound job payloads.
- Review tool access by server and action. Require explicit approval before external side effects such as sending messages or changing remote records. If per-action approval cannot be enforced, keep those tools disabled. Read-only filesystem access alone does not restrict MCP side effects.

### Writes and continuity

- Reuse [Mission worktree isolation](../../scripts/mission-worker.mjs) and approval boundaries. Let me request a change directly in chat, review the target repository and task, and approve the work before it starts. Preserve the original checkout and unrelated edits. Never enable writes in a shared checkout.
- Link the worktree, base revision, diff, checks and recovery state to the durable task. Keep follow-ups on the correct project and worktree across restarts. Preserve recoverable edits on interruption or cancellation. Keep publish, push, merge and deployment behind separate approval.
- Validate and persist the effective non-secret permissions with each queued turn. Recheck at claim and execution, including retries and [outbound jobs](../../scripts/resident-outbound.mjs). Stop stale or revoked grants before invoking a provider. A retry cannot acquire broader permissions. Preserve existing concurrency, ordering, quota, memory and privacy guarantees.

## Verify and deliver

Use temporary `DECK_RESIDENTS_DIR`, `HOME`, `CODEX_HOME` and Git repositories. Use fake CLIs and loopback MCP fixtures. Do not touch real histories, personal configuration, live integrations or customer workflows. No real model calls, purchases, provisioning, app replacement or deployment.

- Test upgrades, explicit overrides, stale tabs, queued permission changes, revocation, unsupported flags, project configuration, blocked external actions and secret redaction. Prove a permitted mock MCP read succeeds and a disallowed write never reaches the server.
- Demonstrate two independent write tasks cannot affect each other or the original checkout. Test cancellation, restart, retry and follow-ups. Check desktop and mobile controls and verify that existing read-only behavior remains available.
- Run `npm run test:agents`, `npm test`, `npx tsc --noEmit`, targeted ESLint and `npm run build`. Update the operations guide and **Resume here** with evidence and limitations. Mark only verified checklist items complete.
- Commit and push only the scoped changes to the follow-up branch. Use one follow-up PR into `main` and verify its head SHA. Leave it open for review. Report the PR, checks and any remaining gaps. Stop before Step 6.
