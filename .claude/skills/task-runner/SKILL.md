---
name: task-runner
description: The standard procedure for working on a task (GitHub or GitLab issue, or a file in tasks/) from start to pull request. Use whenever asked to work on, implement, fix or pick up an issue, task or task number.
---

# Task runner

1. Read the parallel work rules and the Definition of done in
   `AGENTS.md` if you have not already.
2. Find the task: `scripts/task.sh show <id>`, or pick an `open` one
   from `scripts/task.sh list` if none was given. Read
   `docs/ARCHITECTURE.md`.
3. If you are already on branch `task/<id>` (a worktree made by
   `scripts/worktree.sh`), the task is claimed: continue. Otherwise run
   `scripts/task.sh claim <id>` and `git switch task/<id>`. If the
   claim fails, stop.
4. Route by tier as described in `AGENTS.md`. With no tier, ask before
   starting.
5. Implement only what the task asks.
6. Run `make check` until it passes.
7. Get a review of the diff. Fix blocking findings.
8. Files mode: `scripts/task.sh done <id>` and commit the task file.
9. Write the handoff (see the handoff skill), then push and open a PR
   or MR with the template. Without a remote, leave the branch for a
   human to merge.

Stop conditions are listed in `AGENTS.md` under "When to stop". Work on
one task per session and do not start a second.
