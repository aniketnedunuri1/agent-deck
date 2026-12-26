# Agent Deck in about 90 seconds

## 01 • Overview

Agent Deck is a multi-agent orchestrator for coding on your Mac. You can follow agents you already have running, pair a builder with a reviewer, or give a whole group of agents one goal.

## 02 • Sessions

Say you’ve got seven terminals open. Agent Deck looks at running processes, local chat logs and Ghostty tabs to show what needs attention. For Codex and Claude Code, you can read the conversation and reply right from the dashboard when the tab is linked.

## 03 • Team tasks

For a small change, I can have Claude Code build it and Codex review it. The builder edits my project directly. For a UI task, I can have Agent Deck open Chrome, check desktop and mobile layouts, and save screenshots.

## 04 • Harness

So who runs all this? The harness is the code around the agents. It starts a fresh command-line process for each role, sends the instructions and project notes, and reads back activity and results. Builders can edit files. Planners and reviewers get read-only access.

## 05 • Mission

Imagine adding a price filter to a store. I approve a plan, then two builders can tackle the API and the form in separate copies of the code. They can share details on the Mission board. Once both changes land on the Mission branch, a third builder connects them.

## 06 • Review

Agent Deck can compare checks before and after the changes. A fresh reviewer inspects the combined result. I can request another pass or approve it locally. I still decide whether to push the branch, open a pull request and merge it.
