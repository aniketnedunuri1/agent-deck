<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Persistent agent delivery

Steps 1–5 of [the persistent agent plan](docs/residents/PLAN.md) merged in [PR #11](https://github.com/aniketnedunuri1/agent-deck/pull/11). [Step 5.5](docs/residents/STEP-5.5.md) is implemented on `feature/resident-permissions` in [PR #12](https://github.com/aniketnedunuri1/agent-deck/pull/12). Continue [Step 5.6](docs/residents/PLAN.md#step-56--native-codex-sessions-and-multi-project-agents) on that branch and PR before Steps 6–9. After every completed step, run the plan’s checks, update the handoff, commit only the changes for that step and push before starting the next step. Verify the active PR shows the new commit. Leave unrelated work untouched. Do not open a separate PR per step or merge a PR unless explicitly requested.
