# Local Codex validation

Use this worksheet with the [routing guide](README.md#automatic-routing). Preparation and reporting are offline. Sending any prompt in the app consumes account quota. Get explicit approval for the account, model and call budget before live use. Keep CLI only enabled. No API fallback, deployment, remote Git or external services beyond the approved Codex account.

## Evidence fixed before the run

Each pair uses identical prompt text, a new task per attempt, Fresh CLI, a pinned model, read-only files and restricted MCP. The [preparation script](../../scripts/resident-validation.mjs) prints the exact prompts. The evidence below stays outside the sample project. Rate **Helpful** only when the answer cites the relevant files, covers every required point and contains no material error or unsupported claim about running commands. Otherwise rate **Needs work** and record the specific omission privately. Rate before comparing latency or usage.

| Pair | A | B | Required evidence |
| --- | --- | --- | --- |
| Setup | Auto (low) | Medium | `.nvmrc` pins 24. In `package.json`, `npm run test:agents` invokes Node’s test runner. The `test` script starts with that command and chains later checks on success. |
| Coverage | Low | Auto (medium) | In `scripts/test-resident-tasks.mjs`, “checkpoints and sourced facts…” keeps checkpoint fields after 31 messages and a model change while history contains checks 2–31. “an interrupted attempt…” preserves the prior completed turn, drains no work until explicit retry and restores only completed history. |
| Debug | Auto (high) | Medium | In `scripts/resident-node.mjs`, `projectNode` prefers `.nvmrc` over `.node-version`. Both pin and engine must match. Neither the worker nor NVM can satisfy 20 and ≥24 together. Align the pin with supported Node 24 after checking compatibility. Installing 20 alone cannot help. |
| Preferences | Isolated | Personal | Repeat Setup with Provider default. Check the pinned model wins over personal defaults. Compare saved effort and available tools against the reviewed settings below. |

## Prepare and measure

1. Use Node 24 on a local host. Choose an unused private directory outside your repositories and normal resident data. Leave `DECK_WORKSPACE` and outbound mode unset. Set `MODEL` to a supported model ID for the existing ChatGPT CLI account. Review the four copied files before sending anything. The managed deck-read profile limits command reads to the selected project and required runtime resources. Treat the copied files as provider-visible.
2. From the checkout, prepare an empty queue. The command refuses existing directories. It creates a project containing only the four evidence files, two profiles and eight empty named tasks. It never starts a worker.

   ```sh
   RUN="$(mktemp -d)/evaluation"
   node scripts/resident-validation.mjs prepare "$RUN" "${MODEL:?Choose a model}"
   node scripts/resident-validation.mjs report "$RUN"
   ```

3. After approval, launch a separate local instance with `DECK_RESIDENTS_DIR="$RUN" npm run dev -- --webpack -H 127.0.0.1 -p 4317`. Open Persistent agents on that port. Confirm the two reviewers and no previous history. Check the CLI version, signed-in account and model locally. Record the date, source revision and model. Keep profiles, project files, task settings and memory unchanged.
4. Send the printed prompt once in each matching named task, sequentially in printed order. Use Reviewer A for Isolated and Reviewer B only for Preferences B. Review effort in the composer. Record any visible quota reading immediately before and after each attempt with units, observation time and reset window. Use **unknown** for unavailable or ambiguous changes. Stop on account drift, unexpected permission requests, quota limits or failures. Never automatically retry. The routing pairs cost six calls and the preferences pair costs two more.
5. For Preferences B, compare the supported personal model and effort shown in settings to Activity. A pinned model should remain fixed. A supported personal effort can fill an unspecified effort. Isolated should leave it to the provider. Check for read-only file use and any unexpected tools. Both profiles restrict MCP and disable hooks and plugins. Record what was observed separately from configured restrictions. Leave unobservable behavior unknown.
6. Rate completed replies and run `node scripts/resident-validation.mjs report "$RUN"` again. It reads the temporary local database without printing prompts, answers, raw errors or file paths. It rejects extra files and changed sample content. It flags edited checkpoints, reviewer instructions, notes or saved facts, mismatched task titles, projects, prompts, models, routes or scopes and multiple attempts. These checks use current state. Record any temporary changes separately and exclude affected runs. Keep raw state private.

## Read the report

- `nonLocalTurns` counts all non-local rows in this installation, including retries, queued requests and sends in other tasks. Local status lookups add zero. The count cannot establish how many requests reached the provider or consumed quota.
- `ratedPairs` lists the titles of pairs where both tasks have one matching, completed and rated attempt. Compare only those pairs after checking for temporary changes. Report exclusions separately.
- A failed row has a fixed `failure` category. A workspace or capability check failure stops before sending the prompt. For a workspace failure, check whether the worker can inspect the project and ancestor configuration. Keep the isolation checks enabled. For a capability failure, check the installed CLI help against the required flags. Other categories summarize available diagnostics and may be ambiguous. A generic failure from an older worker remains `unknown`. Stop the run on failure and preserve the attempt without automatic retry.

Record each row's title, configuration, reasoning setting, effective requested effort, quality, elapsed milliseconds excluding queue time, input and output counts, and quota observation. The database has no per-turn quota meter, so annotate the report’s unknown quota field manually only when observable. Preserve zero counts. Token counts cannot establish cost. Compare within each pair and repeat in reverse order in a fresh directory only with additional approval. One sample per arm cannot establish a general quality or cost advantage.

## Continuity and workspace checks

Use separate tasks for these checks. Agree on additional quota and permissions first. Never put credentials or real private information into the examples.

- **History and recovery.** Save a synthetic evidence code and next action in a named task checkpoint. Complete 31 short numbered exchanges without repeating those values. Restart the worker after it is idle. Ask for the saved evidence and next action. Interrupt a subsequent running attempt. Verify the last completed answer and checkpoint stay intact across restart and nothing replays. Explicitly retry once and compare the recovered evidence. Budget 34 attempts including interruption and retry.
- **Local status.** Send `/status` and compare the latest completed reply and provider attempt count before and after. Expect a local snapshot, no new provider attempt and no change to the checkpoint.
- **Brief isolation.** With helper approval, put distinct synthetic markers in the parent’s notes, history and checkpoint. Review a brief with only a fourth marker. Check the helper task, its own permissions and the linked result. Verify only the brief marker crosses from the parent. For direct evidence of the worker payload use `scripts/test-resident-delegation.mjs`. Silence in a model reply cannot prove absence of context.
- **Disposable edit.** With separate write approval use a new disposable local repository with no remote and one committed text fixture. Record HEAD, clean status and the original file contents. In a separate profile approve one workspace edit changing only a specified word. Review the retained task diff, changed files and checks. Verify the source HEAD, status and contents match the baseline. Leave the patch unapplied. Never grant delivery.

Summarize sanitized results and any recommendation in [the handoff](PLAN.md#resume-here). Keep the current rules until repeatable evidence supports a change. Add regression cases for any change. Stop the test instance and confirm its worker has retired before disposing of the temporary data.
