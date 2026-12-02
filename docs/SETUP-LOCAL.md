# Local setup

## Once per machine
1. Install git and `jq`. For `TASK_SOURCE=github` the GitHub CLI
   (`gh auth login`), for `gitlab` the GitLab CLI (`glab auth login`).
   `files` needs neither.
2. Install Claude Code (or another agent that reads `AGENTS.md`) and
   sign in.
3. Optional: other agent CLIs for cross-model review.
4. For `scripts/review-diff.sh` and for pointing tools at the router,
   export in your shell profile (prefer the Requesty EU endpoint):
   ```sh
   export ROUTER_BASE_URL="https://router.eu.requesty.ai/v1"
   export ROUTER_API_KEY="<key>"
   export REVIEW_MODEL="<model-or-policy>"
   ```
   Never put these in the repo. See `docs/AI-STACK.md`.

## Once per clone
1. `make check` should pass on `main`.
2. Personal notes for agents go in `CLAUDE.local.md` (gitignored).
3. Optional local gate: `git config core.hooksPath .githooks` runs
   `make check` before every push that adds new commits.

## Daily flow
1. See what is ready: `scripts/task.sh list`.
2. One task at a time: start a fresh session and say
   `Work on task <id>`. The agent claims it.
3. Several tasks in parallel: `scripts/worktree.sh <id>` for each. It
   claims the task and creates `../<repo>-wt/<id>` on branch
   `task/<id>`. Start one session per worktree.
4. Continue a claimed task in a new session:
   `scripts/worktree.sh <id> resume`.
5. Review: the reviewer agent, or `scripts/review-diff.sh` for a
   second-model opinion.
6. Merge when the check is green and blocking findings are fixed.
   Without a remote, merge the branch into `main` yourself.
7. Clean up: `git worktree remove ../<repo>-wt/<id>` and delete the
   merged branch.

## Files mode in short
- Plan: ask for the plan-tasks skill. It writes `tasks/NNNN-name.md`
  files and `tasks/PLAN.md` on a `plan/<topic>` branch. Merge it.
- `scripts/task.sh list` shows each task as `open`, `blocked` (a
  dependency is not done), or `claimed` (branch `task/<id>` exists).
- The task branch writes the handoff into its task file and sets
  `status: done`, so `main` shows the task done once it is merged.

## Habits that keep cost down
- New session per task. Do not continue yesterday's thread.
- Start the session on the model the tier calls for (see
  `docs/AI-STACK.md`).
- Let the explorer search. Do not dump files or logs into the session.
- Write a handoff before ending the session so knowledge is not trapped
  in the conversation.
