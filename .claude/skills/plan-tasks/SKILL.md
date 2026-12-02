---
name: plan-tasks
description: Breaks a feature or goal into small tasks (issues or task files) with acceptance criteria and a tier. Use when asked to plan, scope, break down or prepare work. Does not write code.
---

# Plan tasks

1. Understand the goal. Use an exploration summary for the affected
   code instead of reading everything.
2. Split the work into tasks that each fit one session and one PR of
   under about 400 changed lines.
3. For each task write:
    - **Title:** short and imperative.
    - **Goal:** one sentence.
    - **Acceptance criteria:** checkable statements.
    - **Out of scope:** what not to touch.
    - **Depends on:** other task ids, if any.
4. Give each task exactly one tier (see `docs/TIERS.md`).
   When unsure between two tiers, pick the higher one.
5. Prefer tasks that touch different files, so they can run in
   parallel without conflicts.
6. Show the tasks in a suggested order and stop. Create them only when
   asked, with `scripts/task.sh new <tier> "<title>"` and the body on
   stdin.
7. With `TASK_SOURCE=files`: set `depends: [..]` in each new file,
   write the order into `tasks/PLAN.md`, and commit both on a
   `plan/<topic>` branch for a PR. Tasks become claimable once merged.

Do not write code.
