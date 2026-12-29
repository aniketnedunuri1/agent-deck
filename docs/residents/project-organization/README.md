# Organize Agent Deck around General Workspace and GitHub projects

**Implementation handoff · Deployed December 29, 2026**

The shared web service, cloud worker, desktop bundle and paired Mac worker now support the project picker and checkout observations. Existing task and turn records matched the backup after rollout. No historical project was archived. See [shared mode](../SHARED.md#display-settings-and-recovery) for display settings and rollback.

Verification covered the agent suite, lint, production build, desktop and phone browser layouts, and a disposable Local → Cloud → Local handoff with overlapping and unrelated edits. A physical phone sleep/wake test remains outstanding.

Agent Deck is the platform. Its own GitHub repository is one project among many. Give users one obvious place for general conversations and one entry per connected repository. They should be able to tell where an agent is working before sending a message.

**Keep the original workspace separate.** Rename its display label to **General Workspace**. Preserve its files, history and identity. Do not merge its contents into the Agent Deck repository.

## What the user should experience

- **Planning** — Start a new general chat with Commando without selecting a repository. It opens in General Workspace. A request to work on a repository requires an explicit project selection.
- **Coding** — Pick **Agent Deck** under **GitHub projects**, choose Forge, and start a Cloud task. The header identifies the repository, base branch, actual task branch and execution location. Editing and publishing remain separate actions.
- **Continuing work** — Reopen a task from history on a phone or Mac. It opens in its original project. Where both hosts are available, use the existing reviewed handoff to move the task without losing the conversation.
- **Switching projects** — Select a second repository with the same Forge profile. Only that project’s tasks, checkpoints, facts and files appear. Returning to Agent Deck restores its own history.

Keep Forge and Commando as reusable agent identities. Preserve existing primary-folder rules for private notes and routines. Never create a copy of each agent for each project.

## Start with a read-only inventory

Read [AGENTS.md](../../../AGENTS.md), the installed Next.js guides relevant to the change, [shared workflow](../SHARED.md) and [deployment notes](../../../infra/README.md). Check the current branch, open work and live configuration before editing. Treat this document as a design brief, not authorization to deploy, grant access, publish code or delete data.

Refresh the inventory from the shared dashboard, repository grants and paired Mac capabilities. Match stable project IDs and GitHub repository IDs. Read the current default branch from each repository. Mac capabilities describe advertised access. Verify handoffs separately on a disposable project. Keep the inventory and backups outside the repository.

The original workspace may contain code as well as conversations. Preserve all differences from the connected checkout. Even if the display names match, the projects have independent IDs.

## Implementation sequence

### 1. Clarify the project picker

Use the existing `DECK_PROJECT_NAME` display setting where possible. Preserve `DECK_WORKSPACE`, the worker bind mount, database path, primary folders, grants and task IDs. Changing the workspace path can select a different database.

Show **General Workspace** first, then **GitHub projects** with readable labels and a GitHub icon. Show owner/repository when labels collide. Keep other standalone folders accessible. Group approved historical and test entries separately so they do not clutter the main list. Use the same labels in new tasks, persistent chats, history, search and mobile views.

New unscoped conversations default to General Workspace. Opening an existing task must honor its saved project and host. If a connection is revoked or unavailable, explain the problem and preserve the task. Never silently fall back to another folder.

### 2. Review apparent duplicates before archiving

Compare each pair’s project IDs, repository grants, files, pending work, agent assignments, tasks, facts and routines. Produce a review table with a proposed disposition for each entry.

Check for standalone imports whose names resemble connected repositories. Confirm the purpose of any agent-named folders and check test entries for pairing or handoff dependencies before considering archival.

Prefer a reversible archive flag or display preference. Keep archived conversations searchable and openable in their original workspace. Do not redirect old tasks to a connected repository, copy code, change permissions or delete folders as part of display cleanup. Leave uncertain entries visible until reviewed.

### 3. Show where work happens

In the chat header show project, **Local** or **Cloud**, and Git state when available. Put paths, commit IDs, check time and comparison details in an expandable panel. An active task might look like this.

> Forge · Agent Deck · Cloud<br>
> Base `main` · Working branch `deck/task-…` · 3 changed files

Use the worker’s verified checkout for the working branch. A handoff may change the workspace ID. A configured base branch does not prove which branch is checked out. Distinguish **No repository**, **Checkout pending**, **Unknown**, **Offline** and **Disconnected**. Show commit distance only when calculated against a named, recently checked reference. Keep uncommitted changes separate from commit comparisons.

Cloud tasks start from the configured base and keep isolated working files. Preserve existing delivery reviews and explicit publish commands. Do not force agents onto a shared writable branch or automatically push changes.

### 4. Complete Local and Cloud coverage

For the five projects without advertised Mac editing, identify the intended checkout and verify its origin, project ID, permissions and GitHub App access. Record missing or ambiguous mappings for the operator. Obtain approval for each new folder grant and change in access. Keep existing pairings intact.

For empty tasks, show available hosts. For ongoing work, preserve **Pause and review**, snapshot transfer and **Use published revision**. Explain that switching devices can reopen the same cloud task without moving execution. Never imply continuous file synchronization. Test a round trip on a disposable repository before using production projects.

## Where to work

| Concern | Starting points |
| --- | --- |
| Catalog, display name and project identity | [resident-cloud.mjs](../../../scripts/resident-cloud.mjs), [residents.mjs](../../../scripts/residents.mjs), [resident-repositories.mjs](../../../scripts/resident-repositories.mjs) |
| Project selection and shared chat | [shared-sidebar.tsx](../../../src/components/shared-sidebar.tsx), [shared-deck.tsx](../../../src/components/shared-deck.tsx), [residents.tsx](../../../src/components/residents.tsx) |
| Execution and delivery controls | [execution-host.tsx](../../../src/components/execution-host.tsx), [shared-delivery.tsx](../../../src/components/shared-delivery.tsx) |
| Git checkout and task handoff | [resident-git.mjs](../../../scripts/resident-git.mjs), [resident-transfer.mjs](../../../scripts/resident-transfer.mjs), [resident-handoff.mjs](../../../scripts/resident-handoff.mjs) |

## Verification and rollback

Use disposable fixtures and simulated providers. Run the applicable repository checks, including `npm run test:agents`, `npm run lint`, `npm run build`, then `npm run test:shared`. Check both desktop and phone layouts.

- [ ] General Workspace and the GitHub-backed Agent Deck project are visibly distinct. Opening either resolves to its original ID.
- [ ] Compare pre-change and post-change task and turn IDs per project, including archived and imported records. Explain any legitimate new activity. Counts alone cannot detect reassignment.
- [ ] Reopening an older task restores the correct project. Switching Forge or Commando between projects never exposes another project’s facts or files.
- [ ] Test two concurrent tasks, a non-main default, a disconnected repository, an offline Mac, a read-only grant and a missing checkout.
- [ ] Verify Local → Cloud → Local retains task identity and preserves unrelated edits. Verify a conflict stops the transfer safely.
- [ ] Archiving and restoring a fixture changes only its visibility. Verify old task links, search and history after restart.

Before an approved rollout, capture the current labels, mappings and grants. Back up the database and affected files before any migration. Roll back display changes by restoring the previous labels and visibility settings. Preserve new turns and workspaces if rollback is needed.

**Report back** with the verified project map, duplicate decisions, Mac capability gaps, screenshots, tests run, rollback instructions and any remaining approvals. Distinguish local implementation from live deployment.
