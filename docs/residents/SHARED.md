# One private Agent Deck

Open the same private HTTPS address on the Mac and phone. Both use the Mac dashboard. Open a regular chat under **Active sessions** to resume its exact saved task and project. On a phone the conversation fills the screen. Use **Close** (×) to return to the list. The pencil renames a card on both devices. Closing a card from the list preserves its conversation. Reopen it from **All sessions**. **Run log** shows cloud activity, task controls, saved memory, retry and agent settings.

In the Mac app, **Open terminal** focuses the associated Ghostty tab. Imported chats match the original title and project. If prompted, choose the correct tab or open the shared chat. Existing local CLI tabs remain local. Shift-click **Open terminal** for the shared chat even when an original tab exists. A cloud task opens a Ghostty client connected to that exact shared task. Enter sends a message, `/read` switches to read-only, `/edit` restores the host default and `/quit` exits the client. Closing the tab leaves the cloud job running.

Select **New task**, choose an existing project or **New project**, then select **Start chat** or enter a first message and select **Run task**. For recurring work, open **Persistent agents** from the sidebar (the top left menu on phones). Pick the project, then the agent or **New agent**. The project catalog, roster and tasks refresh automatically from the server on both devices. The agent’s task links and history reopen saved work. Active persistent tasks also appear under **Agent sessions** above the grouped regular chats. The headline count includes both. Select a task to open the matching agent, folder and conversation. Selecting another project for a persistent agent keeps its instructions and opens that project's own tasks and facts. Private notes and routines stay with its primary project.

**Shared chat** is the default destination. **Recent** groups General Workspace, GitHub projects, other folders and any archived entries. New chats start in General Workspace. Choose a repository explicitly for code work. Opening an existing conversation restores its own project and execution host. To switch devices, reopen the conversation. Use the host controls only to move execution.

Expand the project line in the chat header for the server catalog path and the last worker check. The catalog path for a GitHub project is separate from its isolated checkout. The base is the configured default. The working branch, HEAD and changed file count come from worker checks during runs and handoffs. They can become stale after other edits. Unknown means that no usable observation is available. A disconnected project retains its conversation. Restore the original connection before continuing.

**Browse** opens the same explicit import as **New project**. Switching to a Ghostty tab or window on the Mac uses the native folder picker and local providers. Those sessions stay on that Mac. **Reviewer** in a shared chat requests two read-only runs using the selected provider. After the first succeeds, a fresh session checks its answer in the same conversation. A failed or stopped builder, a new message before completion or a changed route can skip the review. For local automated checks and browser QA use **Team on this Mac**.

The green meter beside the session status estimates space left for recent chat. The cloud worker starts fresh and brings forward up to 30 whole exchanges within 8 MiB. This meter measures saved chat carried forward, independent of model tokens. A full history window rolls forward automatically. Earlier messages remain saved. Checkpoints and facts are separate. Local Codex sessions use the CLI’s reported context window when available. The purple bar under a companion shows evolution progress.

In a shared Codex chat, paste, drop or choose up to four images totaling 8 MB. Images leave the device only when you send the message. The queue retains them for a failed or stopped turn so it can be retried. A successful turn keeps an attachment count and clears its image payload. Images do not enter later turns. Local shipping still requires the original Mac checkout and verified changes. A shared chat cannot ship changes from an unrelated local session.

Select a character or the book icon to open **Companion Dex**. Completed regular turns and confirmed milestones count toward the same companion on both devices for each project and provider. The server deduplicates hashed milestone references by type. A one-time import of an existing Mac companion can supply its ID, counts, timezone and milestone hashes through `seedCompanions` in an operator transaction. Check the mapping first. Once seeded, imported exchanges are excluded from new XP. Working in a local terminal does not update shared XP.

The server owns the files, queue and history. An import is a one-time move into this workflow. The original Mac folder stays untouched and later local edits are not synchronized. Use the shared Deck for ongoing work. Browser imports accept up to 10,000 files and 48 MiB of content, skip common secret paths, build outputs and .gitignore matches, and omit Git history, symlinks, modes and empty directories. Check the file list for sensitive material. For larger projects or a full checkout, place a trusted server-side folder directly under the catalog before opening Deck. Use a unique, permanent name of up to 80 characters. Do not replace it with a different project.

With `DECK_SHARED_EDITS=1` on the web service, direct regular and persistent Codex chats default to **Allow edits** for the selected shared folder, including new projects. Uncheck it to send one read-only message. Without that setting, Codex starts read-only and **Allow edits** opens a review for one message. Reviewer pairs remain read-only. Edits can be visible even if the run stops or fails. Keep backups. Writes wait for other work on the project. Groups, helpers and routines remain read-only. Claude requires its own installed, authenticated CLI on the worker. Compatible endpoints are chat only.

Closing either client leaves the supervised worker running. A new turn uses the task checkpoint, saved facts and recent replies. Drafts stay on the device. The worker checks schedules and recovers pending jobs on restart. An interrupted attempt requires review before retry. Existing Mac terminal processes, local native sessions, desktop tools, Missions and Team tasks still require the Mac. Changes in a separate terminal or in the local history window do not sync back into a shared chat. Use **Deck → Mac tools and local history** for those.

## Enable on one existing private host

See the [deployment files and recovery paths](../../infra/README.md) for the shared service overrides, Tailscale routes and Mac login item. On installations with a worker bind mount, include its source directory in backups.

1. Follow the [supervised worker guide](README.md#supervised-outbound-worker) with Node 24. Drain the queue, stop both services and back up SQLite, project files and service configuration. Keep the original canonical `DECK_WORKSPACE` and `DECK_RESIDENTS_DIR` paths. Changing the former selects a different database. If upgrading a prototype with a separate working folder, mount the authoritative folder at the original path for the worker and remove any per-task routing override. Never replace an existing checkout without reviewing differences.
2. Use a dedicated, persistent sibling directory outside the app, credentials, queue and default workspace. For the shared deployment create the `deck-projects` group and use `install -d -o deck -g deck-projects -m 2750 /srv/deck-projects` on a new host. Ensure the web account can create files with the runner group (use an inherited setgid group and membership in a dedicated shared project group for both accounts). The runner needs traversal of the catalog and read/write inside individual project folders only. Do not grant the web process access to the runner's home. Give the worker write access to the primary checkout if edits are wanted there.
3. Use the same environment in **both** systemd units, including the outbound flag on the runner. Set the optional display name on the web service. The web service uses the original authenticated loopback configuration.

```ini
[Service]
Environment=DECK_OUTBOUND_WORKER=1 DECK_PROJECTS_DIR=/srv/deck-projects
Environment="DECK_PROJECT_NAME=General Workspace"
```

For the sample worker use a drop-in to replace the original read-only checkout mount with the intended writable directories. Keep ProtectSystem, private credentials and the separate accounts. The worker entry point is `scripts/resident-outbound.mjs`.

```ini
[Service]
ReadOnlyPaths=
ReadWritePaths=/srv/project /srv/deck-projects
```

4. Build from a clean release directory on Linux, copy static assets and public files into the standalone bundle, reload systemd and start the web and worker units. Serve only through the private identity proxy. Verify unauthenticated requests fail, both clients show the same roster and the worker reports online. Shared mode disables the old web-account tmux API. Replace previous dashboard shortcuts with the canonical origin. Back up all project directories along with SQLite. To roll back, drain and stop both units, retain any new data separately, and restore the release, mounts, service config and matching backup together.
5. On the Mac place the private HTTPS origin alone in `~/Library/Application Support/Agent Deck/shared-url` or launch with `DECK_SHARED_URL`. Relaunch the updated app. The packaged Mac renderer runs at loopback /shared. Its relay uses only the configured Tailscale origin for the roster, chat, project and companion APIs. Native folder selection stays in the local renderer. The phone uses the private URL through Tailscale. Update the desktop package alongside web UI releases. A connection failure never switches to a separate local queue.

### Display settings and recovery

For an existing server, set the web service’s `DECK_PROJECT_NAME` explicitly to `General Workspace` during an approved rollout. Keep all storage paths, mounts, agent primary folders and grants intact. On a routed installation, `node scripts/resident-pair.mjs projects` lists stable IDs. After review, set the optional web setting `DECK_ARCHIVED_PROJECT_IDS` to a comma-separated list of non-primary project IDs. This moves those entries into Archived in both pickers. Search, task links and access remain unchanged. Remove an ID to restore its group. Test projects stay visible by default.

Before updating, follow the staged backup procedure below and include private Git storage and both sides of the worker mount. Record IDs, grants, labels and visibility. Update the web service and workers together. The additive `checkout_observations` table holds last-seen Git metadata by task and route revision. Existing conversations need no rewrite. For rollback restore the previous display settings and restart the web service. If reverting binaries, drain and retain compatible routing and checkout tables, private checkouts and new turns. Never restore an old database over active history.

## Optional one-time history import

Use only after permission to transfer the selected private conversations. Use the current database schema, stop writes and schedules at the source, and back up both installations first. Use private files outside project and release directories.

- Map each selected canonical Mac project path to its exact raw catalog name in a JSON object (the configured primary name or folder basename, before GitHub label formatting). Include the primary project of each selected agent. Run `node scripts/shared-history.mjs export MAC_DB PROJECT_MAP OUTPUT`. This includes direct task prompts, answers, notes, roles, progress and facts. Review the private output before transfer. It may contain sensitive conversation text.
- Transfer only the approved bundle over a private channel. Explicitly map existing Mac agent IDs to matching cloud IDs in a second JSON object, or use `{}` for new agents. With both cloud services stopped, run `node scripts/shared-history.mjs import BUNDLE AGENT_PAIRS` as the web account with its environment. Import once per source agent with all desired projects. Repeating the import skips that agent. The import preserves the existing cloud profile and adds missing notes. The Mac General conversation becomes a separate task when cloud General already exists.
- Check the imported tasks and facts before restarting, then remove temporary export files. Credentials, grants, native threads, worktrees, rooms, live terminal sessions and schedules are excluded. Recreate desired routines once on the shared host. Never leave the same routine running in two places.

Run `npm run test:agents` and, after `npm run build`, `npm run test:shared` with Chrome or CHROME_BIN. The latter uses separate desktop and mobile browser contexts, an isolated database and a simulated provider.

## Opt-in Local and Cloud routing

Leave `DECK_HOST_ROUTING` unset for the existing cloud-only deployment. Use the upgraded web service and protocol 2 loopback worker together. Drain before upgrading. In an isolated shared installation set `DECK_HOST_ROUTING=1` on the web service. The private Tailscale proxy must strip spoofed identity headers, inject the configured login and be the only way to reach the loopback web service. The Mac endpoint also requires its own revocable device token. The browser and renderer relay cannot enroll a device.

From the server account with the service environment, run `node scripts/resident-pair.mjs projects`. Choose only approved project IDs. Use `node scripts/resident-pair.mjs enroll ABSOLUTE_TOKEN_FILE PROJECT_ID...` with the new file named mac-token inside the private queue data directory. Record the returned device ID. Transfer that file privately to the selected Mac, outside all project roots. Keep it mode 0600. The database keeps a digest. Never paste it into a browser or chat. One paired Mac is supported. Run `node scripts/resident-pair.mjs revoke DEVICE` to disable it immediately. Existing assignments stay pinned to that device. A different device never inherits its queue.

Use `DECK_DRAIN=1` on the web service to stop new claims while heartbeats and results continue. After an interruption, check `node scripts/resident-pair.mjs holds`. Confirm the old process and its children have stopped, inspect the actual checkout and preserve any changes. Only then use `node scripts/resident-pair.mjs confirm-stopped-and-reviewed TURN ATTEMPT`. This releases a lock without retrying. Stop pending Local turns explicitly before disabling routing. Retain upgraded queue readers, all SQLite tables and unfinished work. Do not run an older binary on a queue with Local assignments. The feature flag rollback keeps those conversations visible.

### Automatic Commando assignments on Cloud

In a Cloud task, send a new implementation request to Commando with **Allow edits** enabled. The composer shows whether Forge is available. With shared edits and host routing enabled, Commando first inspects the checkout read-only. A single valid `forge-brief` in that reply queues one Forge run with the original request, the brief and project facts explicitly shared from Commando to that Forge. During implementation, Ask alongside uses a separate repository checkout or a snapshot without project files on shared folders. Forge edits and tests in the same checkout and replies in the same conversation. Both runs count toward their respective limits. Git delivery remains separate.

Commando should answer questions directly. Turn off edits to guarantee a read-only reply. Automatic assignment requires agent control and a single active Cloud Codex agent named Forge with access to the same project. Without that route, the composer shows that Commando handles requests directly. A stopped plan, newer message during planning, invalid brief or changed access can prevent assignment. Check the conversation for the Forge run before sending another request. To retry a stopped handoff, review any interrupted write first and send a new message.

### Follow a Cloud run

Open **View log** in direct chat. The timer shows elapsed time since the worker claimed the run. Agent Deck has no fixed duration limit for resident turns. Use Stop to cancel a run. Named checks show the latest observed result for each check. Counts appear when the command returns recognizable test totals. Redirected output, compound commands and unclassified events can lack results. Brief updates appear when Codex explicitly marks them as commentary.

During a repository edit, the worker samples Git about every eight seconds and at exit. Expand the source list for up to 40 filtered files compared with HEAD, including earlier work. An Updated line marks a change in the sampled diff. New files show names only. Tracked previews show up to 12 changed lines, can be incomplete and may contain source text. Sensitive patterns are filtered, but keep secrets out of source. Review the full checkout before publishing. Historical runs have no backfilled progress.

### Resume an interrupted edit

Drain active work before upgrading the web service, outbound worker and paired Mac worker together. The web service installs the `write_attempts` table, `write_blocks` view and updated claim trigger on first open.

A failed edit can release automatically when the worker confirms the writer never launched or stopped with an unchanged workspace. A dirty Git checkout stays paused for review. An isolated Cloud checkout pauses tasks using that checkout. Shared folders and Mac edits still pause the project. Transfers and publication still require all project holds to be resolved.

Open the interrupted task on desktop or mobile and select **Review & resume**. Inspect the files on the indicated host, especially for older stopped runs without a final file count. **Keep changes & resume** preserves the files and releases that attempt without replaying the prompt. Queued requests can start immediately. Choose **Keep paused** to review them first.

If a worker disappears or cannot confirm it stopped, use the host operator procedure above. Never assume a lost connection means the process exited.

### Run the paired Mac worker

Use Node 24 and the same release on the Mac. From the Mac account, run the following with values you have reviewed. The configuration and token files must be private and outside every mapped folder. Use a new configuration path. The project ID comes from the server enrollment. The folder is the exact canonical Mac path, including a non-Git folder if desired. Repeat the last four arguments for additional projects.

```sh
node scripts/resident-mac.mjs grant "$CONFIG" "$PRIVATE_ORIGIN" "$DEVICE_ID" "$TOKEN_FILE" "$PROJECT_ID" "$FOLDER" read codex
node scripts/resident-mac.mjs run "$CONFIG"
```

Use `write` only to make reviewed Codex edits available in that exact folder. Specify `codex,claude` only if both providers should be available. Claude remains read-only. Local edits require a per-message decision. The runner verifies the folder identity, grant file, device and installed provider before work. Changing the file or losing the lease stops the process. Supervise the run command independently of the renderer and restart it after a lease loss. Allow the old lease to expire before restarting. A Mac without a running worker cannot take Local work.

In the Mac app, choose **New task → Local** for a project without a Mac grant. The folder defaults to your last successful Ghostty launch from Deck. If that folder is unavailable, Deck suggests the most recently active local session folder that still exists. Check the path and choose **Start chat** to open Ghostty with or without a first message. To change the folder, use **Recent**, **Browse** or type a path.

The Mac dashboard opens the matching chat as soon as it detects the agent in Ghostty. Look for **Local** under **Active sessions**. You can follow the transcript, reply to the linked terminal and check companion progress here. If the chat doesn’t open, check the new Ghostty tab for a startup prompt or error. If the tab is unlinked, confirm the correct tab in the chat before sending.

This standalone session stays on the Mac. It does not create a shared chat, grant access, connect a repository or import files. Switching back to **Cloud** in New task restores the shared project selection and its own **Recent** list. The draft stays in the dialog, so review it before sending.

For a paired project, **Local** in a shared chat still uses the paired worker. You can always use the destination menu to open a separate Ghostty tab or window. Phones, web browsers and shared agent creation require a project grant for Local execution. The task header shows the location. A managed Local task opens its interactive shared Ghostty client. The Mac sends provider messages, activity and answers to the shared queue. It does not upload a folder. Do not ask a provider to include sensitive files in a reply.

### Explicit repository access

Keep the repository list unset to disable GitHub connections. On both upgraded services set `DECK_REPOSITORIES` to a JSON list of approved public metadata such as `[{"id":1234,"name":"fixture/example","branch":"main"}]`. Use immutable GitHub numeric IDs. In **New project**, select the exact repository, review the server storage notice and confirm. Selecting a local folder or running an unconnected task never calls GitHub. Existing imports keep their independent behavior.

Only on the private worker, set `DECK_APP_CLIENT`, `DECK_APP_INSTALLATION` and `DECK_APP_KEY` (owner-only absolute private key path) for a narrowly installed GitHub App. Source access requests Contents read for one repository and verifies the ID, full name and default branch. See [GitHub installation access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app). Keep `DECK_GIT_ROOT` mode 0700 on persistent disk outside projects, state and credentials. The first Cloud turn creates the private cache. Later tasks fetch the branch. Each task has independent files and private Git metadata. Continuations retain the working files and original branch. Disconnect from the agent settings menu in Run log to stop work and block new runs. This preserves every workspace for review. Remove upstream grants separately in GitHub. No automatic cleanup.

For multiple repository owners, set `DECK_GITHUB_APPS` on the private worker. Include **every** owner, including the existing one. Use one entry per owner with string IDs and absolute key paths visible inside the worker. For example, two private Apps can use the following worker setting.

```sh
DECK_GITHUB_APPS='[{"owner":"example-person","client":"Iv1.example1","installation":"101","key":"/run/deck-person.pem"},{"owner":"example-company","client":"Iv1.example2","installation":"202","key":"/run/deck-company.pem"}]'
```

Keep each key owner-only and outside all projects, Git storage and task containers. Give each App access only to approved repositories. The worker derives the owner from the approved full repository name and ignores case. Duplicate owners, invalid entries and missing owners block authorization. Unset the variable to restore single-installation mode. An App entry alone grants no Deck project access or publishing rights. Upgrade each participating worker before enabling the setting and verify the existing owner's access before adding projects.


Use a dedicated non-root Linux worker with a protected Docker service, `/usr/bin/docker`, a locally provisioned `DECK_RUNNER_IMAGE` pinned by sha256 ID and `DECK_RUNNER_NETWORK` set to a restricted provider-egress network named deck-* or none for offline tests. Match the provider CLI versions inside and outside the image. The worker needs permission to create isolated containers. Keep the Docker socket and GitHub credentials outside container mounts. Each CLI gets a new read-only container with a task mount, private scratch space and only the selected provider login. Avoid team-wide credentials. Review egress controls and image compatibility on a disposable installation before production. No credentials, images or networks are provisioned by the application.

For offline isolation verification run `node scripts/test-repository-sandbox.mjs /path/to/docker` with a cached node:24-bookworm image. This probe uses temporary files, disables networking and replaces the provider with a Node assertion.

### Move a managed task

Choose the other location in the header. Empty tasks can switch directly. For a conversation with work, use an explicitly connected repository and **Pause and review**. Stop or finish pending turns first. Both workers need the approved repository metadata and separate GitHub App authorization for Git operations. Mac handoff requires a matching origin in the approved folder. Repository access is independent of folder editing access.

Review the files, source commits and temporary branch. **Publish snapshot and move** sends the listed changes in a single commit based on the published common ancestor. Unpublished history stays on the source. Cancel if any file is unrelated. Sensitive, binary, linked and oversized changes may block a transfer. **Use published revision** leaves source changes alone and fetches the default branch, including when the Mac is offline. If the Mac already has the requested commit, Deck keeps the working folder as it is. Otherwise, an explicit return can fast-forward the currently checked-out local branch (including a feature branch) while preserving unrelated staged edits, unstaged edits, untracked files and ignored files. Local edits remain visible to the managed chat. If incoming paths overlap local work, the branch has diverged or a conflict is unresolved, review the checkout on the Mac before retrying. Deck never switches branches, force-resets or stashes it.

A lost response after publication leaves the project on hold. Verify the previous process has stopped before choosing recovery. Recovery checks the exact remote branch tree and parent without publishing again. Both clients keep the original task identity. The route changes only after destination verification. Earlier workspaces and temporary branches remain available for review. Finish or cancel transfers before a rollback.

### Deliver reviewed changes

Publishing is off by default. On the server and participating workers, `DECK_PUBLISH_REPOSITORIES` is a comma-separated list of numeric GitHub repository IDs. This separately gates temporary handoff branches and delivery. Grant only the required App permissions for contents, pull requests, checks and statuses. Do not give the App a branch protection bypass. `DECK_MAIN_REPOSITORIES` is a separate opt-in subset for direct pushes to an unprotected main branch.

For a connected repository choose **Deliver changes**. **Review diff** sends the filtered changes from the source worker to the private Deck for inspection. Review the diff, latest recorded test results, source and destination. Missing test evidence is displayed as unknown. **Commit snapshot** creates a separate branch with a single commit, preserving the current index and checkout. **Push branch** and **Create pull request** are separate decisions. Refresh checks before confirming a merge. A changed base, moving branch, blocked PR or changed workspace requires review. Direct main additionally requires typing `push main`. The App checks branch policy, and the remote enforces its own rules.

In an existing connected Cloud chat, send one of these exact commands as a separate message after work stops. Each command authorizes the listed steps on the current task. The worker snapshots all eligible changes without an additional prompt. Use **Deliver changes** instead to inspect a diff first.

| Chat command | Action |
| --- | --- |
| `/git push branch` | Commit the current changes and push a new Deck review branch. |
| `/git push main` | Commit and push to the unprotected default branch named `main` when explicitly enabled. |
| `/git pr` | Push a review branch and open a pull request against the default branch, or open one for this task’s pushed branch. |
| `/git merge` | Recheck and merge this task’s open PR if GitHub reports it ready. |
| `/git pr merge` | Create the PR and attempt a checked merge once. If checks or reviews are pending, send `/git merge` again when ready. |

A command leaves the project paused while its review branch or PR is open. Use **End review** to resume without merging. The worker refuses stale or changed destinations. After a successful push to main or merge, start a new task for the latest default branch. Ordinary prose, prompts from other agents and repository files do not authorize these operations.

Set `DECK_GIT_AUTHOR` on the Cloud worker to the GitHub numeric user ID and login joined by `+` (for example `123+octocat`). This sets the author on new cloud snapshot and transfer commits using the GitHub no-reply address. Agent Deck remains the Git committer. The App pushes and performs pull request actions. GitHub controls the resulting merge commit. Leaving this setting unset preserves the default author.

Use **Check remote result** after a lost push response. No action is silently repeated. A successful publication does not update an existing Mac checkout. End review to release the project without discarding files, branches or published commits. The private queue keeps a decision log in publish_events with task, actor, worker, destination, decision, commit and result. The diff is excluded from that log.

### Staged rollout and recovery

1. Drain the existing installation and keep a consistent backup of the database and working files. Upgrade the service and loopback worker together with routing off. Check existing chats, providers and pending work before enabling device claims. Never restore an older backup over newer data.
2. Use a disposable installation first. Start the protocol 2 services, enable routing and pair one test Mac. Reload older clients before creating agents. Old clients can still read history and send to unchanged Cloud tasks. A task that has moved requires its current route revision.
3. To add a project later, run `node scripts/resident-pair.mjs grant DEVICE PROJECT_ID` on the server. Stop the Mac worker, create a new private configuration with all intended mappings and restart after lease expiry. Both approvals are necessary. An idle Local chat can connect an approved repository from the Cloud selector if its server project is empty. Review the repository name and branch. This grants source access across the project. Cancelling the subsequent move keeps that connection. Existing server imports stay separate.
4. For rollback set `DECK_DRAIN=1` first. Finish or cancel pending work, review holds and resolve incomplete transfers before disabling routing. A failed or stopped write can leave files behind even if no reply arrived. Reconcile it on the assigned host. Keep the upgraded readers and durable data. Connected repositories require the upgraded worker and their original grants. Re-enable routing to resume their work.
5. Before wider rollout, obtain explicit approval for a disposable repository, deployment, live provider use and physical device testing. Confirm a Cloud continuation from a real phone during Mac sleep, a waiting Local turn, one execution on wake, a clean approved return to Mac and unchanged companion state. Check unrelated folders remain inaccessible and repeat recovery with interrupted work.

For an offline upgrade check, use `node scripts/test-resident-upgrade.mjs /path/to/clean-ba100d2` with a trusted, dependency-installed tree of the previous release. The script generates a temporary database. Automated browser checks simulate both clients and provider responses. Worker disconnection exercises waiting and lease expiry. Actual sleep and provider logins still need physical acceptance.
