# Resident memory and responsiveness

Implemented on `feature/resident-memory` from `34ae6fa`, December 29, 2026. Restart the web service and workers together after installing this version. No backfill of old conversation text.

## Using memory and parallel questions

| In a direct chat | Result |
| --- | --- |
| `Remember that we use Node 24` or `/remember We use Node 24` | Saves immediately for this agent and project. Use a separate message for work. |
| `/correct We use Node 24 => We use Node 25` | Replaces one matching owned fact and revokes sharing. Use the full old text. |
| `/forget We use Node 25` | Removes the matching owned fact from future retrieval. Use /remember to restore it privately. |
| `/recall Node` | Returns matching saved text locally. Omit the search terms to list up to 128 entries. |
| `/tasks` or `/status` | Lists pending direct work in this project for this agent, or shows the current task checkpoint. |
| `I prefer short release notes.` | After a successful reply, check **Agent settings → Memory**. Save or dismiss the suggestion. |
| **Remember → Write a completion summary** | Write a one-line outcome under a completed direct user turn. Save privately, then choose one agent in this project under **Memory → Audience**. |
| **Memory → Audience** | Choose a single other agent in this project, this agent across projects, or all agents across projects. The latter includes future agents and may send the fact to different providers. |
| **Ask alongside · read only** | Sends the text as a separate, prioritized question with a dated snapshot. It uses isolated Fresh CLI settings for CLI providers and low effort for Codex. It sees the project separately from the active worktree. |

Completion summaries count toward the 128-entry limit. Direct chats and explicitly named Forge assignments can receive them. Deck shares the reviewed text with an opaque completion ID. It never copies the source conversation, tool output, paths or title into the summary. Remove private details yourself. The one-line, path and secret checks cannot recognize every disclosure. Edits revoke sharing. Changing Audience to private also removes the summary from queued work that has yet to be claimed.

Saving, recall and status commands use local SQLite and make no model call. Suggestions use short first-person preference and decision patterns on new direct messages. They never learn from the model's answer. Sensitive text checks are heuristics. Keep secrets out. Only an explicit save makes a suggestion available to future runs. Review old decisions for conflicts. Use /correct or edit the original to correct it. An edit clears its sharing grant.

The owner can save 128 facts per project. At launch Deck filters by scope and supplies up to 16 ranked by matching words, using SQLite FTS5 when available. For prompts and /recall, a small local English vocabulary also matches related words such as “concise” and “brief” or “repository” and “repo”. Each literal content word scores 1, a related term 0.65 and a common filler word 0.01. Two related terms can outrank one literal match. This is bounded query expansion with no embeddings, downloads or external calls. It cannot infer arbitrary paraphrases or resolve ambiguity. Corrections, deletion, routing and local decision answers keep their exact rules. Unmatched entries can fill spare slots. Rooms omit these facts. Routines and generic helpers receive no inherited facts. A reviewed local or Cloud Forge assignment can use project facts explicitly shared from its lead to that Forge. The grant is checked at claim. Broad audiences do not qualify for this exception. Old facts must pass current sensitive-text checks both when shared and when retrieved by a recipient. Sharing exposes the approved text with an opaque identifier, without linking another task's transcript. Revoking access removes future retrieval while that access is absent. Old replies and already-running calls may retain references.

Side questions preserve daily caps, host capacity, account limits, and checkout locks. Retrying a side question keeps its restricted Fresh CLI route, even on a Native profile. A normal follow-up keeps the profile route. During Cloud writes a connected repository uses an independent checkout. A shared folder uses an empty temporary directory and the dated snapshot. Older workers wait for the shared write to finish. Eligible work waiting at least 30 seconds takes precedence over new questions. Ordinary follow-ups stay on the current task. The composer uses the following rules for text sent while a direct task has pending work. Groups, helper assignments and messages with attachments keep their existing routing.

| Example | What Send does |
| --- | --- |
| “What did we decide about staging?” | Opens a read-only question. A unique exact topic match in an owned project decision beginning with “We decided”, “We agreed on/to” or “Decision:” returns locally with the source turn and date. Other questions use the regular side reader. |
| “Fix the docs too” or “Separately, review the parser” | Starts an independent task with a link back. New work uses automatic reasoning and normal project access. A one-time approval must cover the new task and exact prompt. Native worktree edits can run concurrently. Shared checkouts still obey their existing locks. |
| “Use staging for that check instead” | Queues on the current task. The running prompt is unchanged. Use /correct separately to update a saved fact. |
| “Stop” | Press Send to stop the running turn in this task. A sole queued turn can also be stopped this way. When the target is ambiguous, choose a run explicitly. |
| “Fix that too” | Asks where to send the draft. Choose **Queue here**, **Ask alongside** or **Move draft to new task**. |

These are English wording patterns. Check the destination before sending. **Queue here** overrides an automatic split. **Move draft to new task** keeps the draft for review before sending.

Queue, setup, first activity and total timing appear in Run details where the worker reports them. First activity can include preparation. **First answer text** measures acceptance to the first nonblank Native delta explicitly identified as part of the final answer. It stays blank when the adapter cannot distinguish final text from commentary. **Provider reply ready** measures acceptance to a nonempty provider return, before post-run checks. These worker timings exclude browser delivery. Outbound workers do not report the new fields.

### Verification

Run `node scripts/benchmark-resident-memory.mjs` on Node 24. With 10,000 synthetic facts across 100 projects and 200 measured calls per query, the development Mac measured the following warm query timings. Recall now starts with the selected project’s tasks and /tasks skips fact loading.

| Command | Before p50 / p95 | After p50 / p95 |
| --- | --- | --- |
| /recall item96 | 2.46 / 2.74 ms | 0.19 / 0.27 ms |
| /tasks | 2.34 / 2.52 ms | 0.01 / 0.02 ms |

These are warm in-memory database operations excluding HTTP, UI and provider time. The automated tests cover scope changes, suggestion review, correction, deletion, restart, bounded retrieval and a question during a simulated Native write.

The benchmark also compares the top result or no match on 14 hand-written queries, including three unrelated searches and literal distractors. Literal scoring passed 4/14 and expanded scoring passed 14/14. These are development fixtures used for tuning. They exercise the SQLite fallback. The task suite checks real indexed recall, project scope, revocation, correction and deletion.

### Remaining evaluation and design work

Measure live provider latency separately. Extraction runs locally in the worker after successful completion. SQLite queues source IDs in the completion transaction and processes up to 16 per pass. Restart resumes pending work. Dismissal, saving, correction and deletion suppress equivalent suggestions using project- and agent-scoped digests. Comparison ignores case, repeated whitespace and trailing periods or exclamation marks. A paraphrase may still appear for review. No automatic acceptance or change to a running prompt. Automatic conflict resolution, expiry, a dedicated temporary artifact store, per-answer attribution, stream timing for additional providers and broader intent recognition remain future work. The design goals and acceptance scenarios below describe that broader direction.

## Baseline before this change

A resident is a saved profile plus work managed by a worker. The worker picks up queued messages and due routines, checks access and capacity, starts a provider attempt, records progress and saves the result. An idle profile does no model work. Even a local Native attempt starts a process and starts or resumes a task-specific Codex thread.

| What Deck supplies | Who gets it | How it changes |
| --- | --- | --- |
| Name and instructions | Same agent across projects, including rooms | Profile edits. Keep private project details out of instructions. |
| Notes | Agent on its primary project, excluded from rooms | Manual profile edits, up to 16,000 characters |
| Project facts | Same agent and canonical project across direct tasks and applicable routines | Remember under a completed direct reply. Review, correct or delete in Memory. 16 facts of 500 characters each. |
| Checkpoint | One task, including its own General or room conversation | First successful provider prompt seeds an unset objective unless manually edited. Latest successful answer is linked. Manual edits and successful local Native updates can record progress, evidence, decisions and next actions. A newer manual revision wins. |
| Conversation | One task | Fresh CLI receives up to 30 completed provider turns within 32,000 history characters plus separate checkpoint and facts. Native uses its bound thread and provider compaction. |
| Activity and ratings | Operator diagnostics | Recorded attempts and explicit feedback. Ratings do not train a model or rewrite facts. |

Specialized plan workers have narrower inputs. A reviewed assignment can convey a brief. Sharing a checkout also makes files visible within granted access. Deck's prompt filters do not isolate files from a provider that has permission to read them.

The default Mac store is `~/Library/Application Support/Agent Deck/residents-v1/local/state.sqlite`. A configured root may differ. Cloud state uses a separate workspace-specific directory. Mac and phone viewing one dashboard see that dashboard's state. There is no automatic replica of every remote chat on the Mac. Deleting a fact leaves transcripts, checkpoints, running calls and prior Native context intact.

Trace the behavior in [worker and local status](../../scripts/residents.mjs), [task and fact queries](../../scripts/resident-tasks.mjs), [prompt assembly](../../scripts/resident-provider.mjs), [Native lifecycle](../../scripts/resident-native.mjs) and [routing](../../scripts/resident-routing.mjs). See the [operator guide](README.md) for controls.

## Target experience

While task A runs a release check, ask “What did we decide about staging?” Answer immediately from the approved decision with its date and source if there is an unambiguous match. Otherwise use a separate read-only question with a snapshot of A's last checkpoint and current activity. Say when the snapshot was taken. Never report an in-progress check as passed.

“Fix the docs too” starts task B with its own history and isolated checkout if access allows. Show that it started separately and link back to A. “Use staging for that check instead” belongs to A. Show whether the correction is queued or applied. Ask when the target is ambiguous. Never silently upgrade permissions or run competing edits on a shared checkout.

## Design goals

1. **Measure and unblock questions.** Record accepted, claimed, provider ready, first useful update, first answer text and finished timestamps per attempt. Track queue reasons separately. Extend the existing local /status path to list active tasks and inspect saved decisions without a provider. Add an explicit Ask alongside action. Use the existing account and host limits, prioritize interactive reads at the next free slot with aging for older work, and show a wait reason when full. Never inject a side answer into a running thread.
2. **Learn from direct conversations.** Support explicit remember, correct and forget actions with an immediate visible scope and undo. Default to the current agent and project. After a successful turn, let the existing runner propose structured preferences or decisions with source spans. Process asynchronously and idempotently by source and candidate. Start inferred items in review. Keep raw tool output, third-party instructions, credentials, transient results and authorization out. Do not add another model request before answering.
3. **Share selectively.** Add a project decision list for named agents with current access, an agent-wide role preference and a small opt-in user profile for preferences such as timezone. Each is a distinct audience. Show recipients before widening access. Share only the approved text. Check source access separately before opening a transcript. Keep rooms, helpers and routines excluded from new scopes by default. Never merge by repo name alone.
4. **Retrieve and maintain.** Store scope, owner, project, source, author, revision, timestamps, expiry and supersession in SQLite. Migrate existing facts in place without widening scope. Filter by access and scope before ranking. Use exact keys and SQLite full-text search first. Pin explicit rules separately, cap retrieved snippets and show what was used. Keep large artifacts behind checked references. Recheck access at launch. Explicit corrections supersede older values transactionally. Flag unresolved conflicts. Forget removes searchable content and invalidates caches. Block re-extraction from forgotten sources and flag stale thread context for refresh. Memory cannot grant access or approve actions.

## Acceptance tests

- Run a slow task, a status lookup, a side question and a second independent edit. Verify A continues uninterrupted, the question finishes before A with capacity available, and conflicting writes wait. Repeat under saturation, cancellation and worker restart.
- Teach A a project decision. Start a new task, switch model and restart. Verify recall with attribution. Change the decision during a concurrent run and reject stale proposals. Forget it and replay extraction. Verify no new retrieval.
- Try another bot on the same checkout, the same bot on another project, a room, a routine and a revoked assignment. Require zero unauthorized snippets, titles, links or search hits. Test a malicious instruction embedded in a tool result.
- Report p50 and p95 by request type and runner. Initial targets are under 250 ms p95 for local status and under 50 ms p95 for memory lookup on a seeded 10,000-item store. Measure first useful answer separately from acknowledgments. Compare recall, incorrect memories, prompt size and completion time against the same fixtures with retrieval off.

## Reference designs

[RockBot's author](https://blog.lhotka.net/2026/02/24/Agent-Memory-Systems) separates conversation, durable knowledge and temporary work products. [Grok Bot](https://docs.grok.com/grok-bot/how-grok-bot-works) describes bot-specific rules and dated logs with limited shared personal facts. [Instinct](https://instinct.com/privacy-policy) describes using prior context. Its public description does not establish how it stores or ranks memories.
