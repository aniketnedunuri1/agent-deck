# Context-aware effort routing

**Deferred design note.** Keep the local rules for now. Revisit this if follow-ups regularly lose the thread or users often override Auto. Start with the examples below before adding another model call.

## What happens after “hi”?

With Codex on **Auto**, “Review the README” gets medium effort and a standalone “hi” gets low. With **Codex medium** pinned on the task, both get medium. Changing effort leaves the conversation in the same task.

The interesting question comes one turn later. If the user says “keep going”, what should the agent resume?

| Message in one direct task | Desired Auto behavior | Why |
| --- | --- | --- |
| Investigate a race condition | High | Start an investigation. |
| Hi | Low | Answer the greeting and retain the investigation as the active work. |
| Go deeper | High | Resume the unresolved investigation, even if the latest reply was a greeting. |
| Explain that in one sentence | Low | Use the findings for a short explanation. |
| Review the README | Medium | Treat this as a new request. |
| Keep going | Medium | Continue the review without inheriting the earlier investigation’s high effort. |

These are **proposed test cases**. Run them in sequence. Testing each message in isolation misses the transition from one subject to another.

## What already works

At [761ba81](https://github.com/aniketnedunuri1/agent-deck/blob/761ba819f3c6fe984f58a2d8a76dee01a3161d14/scripts/resident-routing.mjs), the [router](../../scripts/resident-routing.mjs) recognizes standalone greetings and specific continuations such as “do it” and “keep going”. For a direct follow-up it checks checkpoint fields and excerpts from the latest completed provider exchange. Complex cues select high, otherwise available context selects medium. “Go deeper” falls through to the default. No classifier runs.

The latest exchange can be small talk, and an older objective can still mention a complex problem after the user changes subjects. Either can mislead the next decision. See [Automatic routing](README.md#automatic-routing) for current controls and permission checks.

## First experiment — remember the work

1. **Identify the last substantive exchange.** Within the selected agent, project and direct task, look back through a bounded set of completed turns. Skip standalone greetings, acknowledgments and local lookups. Treat “Hi, review this” as work. Start with existing history so there is no new state to synchronize.
2. **Decide what the user wants now.** A continuation can reuse the earlier work’s complexity. A recap can use the same evidence with less effort. A new request gets a fresh decision. If several actions are plausible, ask which one the user means before acting.
3. **Make the decision visible.** Show a short reason such as “High · continuing race investigation” in the preview and run details. Consider a one-message override that leaves the task setting intact.
4. **Preserve existing boundaries.** Respect pinned effort and provider defaults. Keep the server’s stale-context checks and retry behavior. Never infer consent from a previous turn. A routing hint cannot change permissions, switch projects or approve delivery.

Keep model selection, reasoning effort and context size independent. A short recap may require substantial history. Test smaller context budgets separately for runners that assemble their own transcript. Keep the profile’s provider and model fixed during the effort experiment.

## When would another model help?

“What about the second option?” could refer to a wording change or a database migration. If local rules repeatedly miss cases like this, test a small classifier on ambiguous turns only. It needs no tools, workspace access or persistent agent of its own.

Give it the message, a short task objective and only the relevant excerpts. Ask for a constrained intent, suggested effort and brief reason. Validate the result locally. Fall back to the existing rules on timeout or invalid output. Preserve CLI-only settings and require explicit opt-in before sharing context with an additional service.

Compare the current rules, the history-aware rules and the optional classifier on the same reviewed conversations. Include interruptions, topic changes, ambiguous approvals and queued follow-ups whose context changes before execution. Track incorrect continuations, user corrections, reply quality, time to first response and total calls and tokens including classification. Keep the simpler approach unless the classifier improves outcomes enough to justify the added latency and quota use.

## Further reading

- [OpenRouter Auto Router](https://openrouter.ai/docs/guides/routing/routers/auto-router) combines a fast request assessment with a policy that selects a model and effort. Deck could borrow the assessment step while keeping the user’s model choice.
- [RouteLLM](https://github.com/lm-sys/RouteLLM) shows how to evaluate learned routing between stronger and cheaper models. Its evaluation approach is useful if model switching becomes a separate goal.
