# Agent instructions

## Project
Zählwerk is an embedded, privacy-first usage-analytics library: events
are stored in the host application's own SQLite or PostgreSQL database
and shown to its administrators in a built-in dashboard. Privacy is a
profile enforced in the query layer, including `workforce` (formerly
`internal-betrvg`) for tools used by employees. TypeScript first
(Steward is the acceptance case), then Python, Go and C#/.NET.

- **Spec (source of truth): `spec/SPEC.md`.** Read only the section your
  task names; do not load the whole spec unless the task is a spec change.
- Profiles: `spec/profiles.yaml`; scenarios: `spec/scenarios/`
- Architecture: `docs/ARCHITECTURE.md`
- Decisions: `docs/decisions/`
- Milestone plan: `docs/plan/`
- Tier guide: `docs/TIERS.md`
- AI stack and routing: `docs/AI-STACK.md`
- Task source: `TASK_SOURCE` in `.agent-config` (github)

## Commands
- Check (tests and lint, must pass before any PR): `make check`
- Tasks: `scripts/task.sh list|show|new|claim|release|note|done`
- Parallel local work: `scripts/worktree.sh <task-id> [resume]`
- TypeScript only: `cd ts && npm test`

## Conventions
- **Spec first.** Behaviour changes start in `spec/SPEC.md` and a
  scenario, then code. Privacy rules live in `spec/profiles.yaml`, never
  hard-coded per SDK.
- **Privacy is not negotiable.** Never store IP addresses, user agents,
  raw URLs or user ids where the profile forbids it; never add a code
  path that bypasses the query layer. A privacy scenario that fails is a
  blocking finding.
- **Portable SQL only:** `?` placeholders, no stored procedures, times
  as integer milliseconds UTC, configurable table prefix.
- No required runtime dependencies: Zählwerk has its own executor
  interface, migrator and job runner; Laufzettel is an optional
  integration (`zaehlwerk/laufzettel`, decision 0004).
- One framework-agnostic core; framework adapters stay thin and hold no
  behaviour (decision 0005).
- TypeScript: Node.js 24+, ESM, `strict`, vitest, ESLint, Prettier.
- Layout: `spec/`, `ts/` (workspace: core with adapters, dashboard),
  `python/`, `go/` and `dotnet/` (the SDK ports, decision 0010), `docs/`.

## Tasks
A task is one unit of work for one session and one branch. With
`TASK_SOURCE=github` or `gitlab` it is an issue; with `files` it is a
file `tasks/NNNN-name.md`. Every task has a goal, acceptance criteria,
out of scope, dependencies and exactly one tier.

- Do all task operations through `scripts/task.sh`. If `gh` or `glab`
  is unavailable, for example in a cloud session, do the same steps
  with the built-in tools.
- Files mode: `tasks/PLAN.md` holds goal and order and only planning
  work changes it. A task branch changes only its own task file: the
  `## Handoff` section and `status: done`.

## Definition of done
A task is done when all of these hold:
- Every acceptance criterion is met.
- New behaviour has tests. A bug fix has a test that failed before.
- `make check` passes.
- The diff was reviewed and blocking findings are fixed.
- Nothing outside the task's scope changed.
- Docs are updated if behaviour or architecture changed.
- A handoff note is written (`scripts/task.sh note <id>`).
- Files mode: the task file says `status: done` (`scripts/task.sh done <id>`).
- A PR or MR references the task. Without a remote, the branch is
  left ready for a human to merge.

## Task routing
Tasks carry exactly one tier.

- `tier:bulk`: mechanical work. Delegate to the bulk runner.
- `tier:mid`: well-specified implementation. Delegate to the implementer.
- `tier:frontier`: design, hard bugs, cross-cutting change. The main
  session handles it.
- No label: ask before starting.

Always search the codebase through the explorer instead of reading many
files in the main session. After implementation, get a review of the
diff before opening the PR. If a runner fails the check twice, stop and
escalate one tier up, and say so in the PR.

Prefer the routing and context hygiene described in `docs/AI-STACK.md`
(Requesty EU endpoint, tier-appropriate models, one task per session,
handoffs before ending).

## Parallel work rules

### Scope
- One task, one branch, one agent, one PR.
- Do only what the task asks. Unrelated problems become a new task.
- If the task is unclear or too big for one session, stop and write a
  note on it. Do not guess.

### Claiming work
- Claim with `scripts/task.sh claim <id>`. If it fails, the task is
  taken: pick another. Never work on a task someone else has claimed.
- The claim is the branch `task/<id>`. It is created atomically, both
  locally and on the remote, so parallel worktrees and cloud sessions
  cannot take the same task.

### Branches and worktrees
- `scripts/task.sh claim` creates `task/<id>` from the latest `main`.
- Never commit to `main`. Never force-push.
- Local parallel work uses one worktree per task
  (`scripts/worktree.sh <id>`), and one agent session per worktree.
- Rebase on `main` before opening the PR. If the rebase conflicts in
  files outside the task's scope, stop and report.

### Shared files
Change these only when the task requires it: lockfiles, CI config,
`AGENTS.md`, `CLAUDE.md`, `.claude/`, `.agent-config`, `scripts/`,
`tasks/PLAN.md`.
Never reformat files you are not changing. New dependencies need one
line of justification in the PR.

### Tests
- `make check` must pass before any PR.
- New behaviour needs a test. A bug fix needs a test that failed before.
- Never delete, skip or weaken a test to get green. If a test looks
  wrong, say so in the PR.

### Commits and PRs
- Small commits with conventional messages.
- Use the PR template. Keep PRs under about 400 changed lines.

### Review
- Every PR is reviewed by an agent or person that did not write it.
  Without a remote, review the branch the same way before merging.
- Reviewers report findings. They do not push to the author's branch.
- Start each review comment with the reviewing model's name.

### When to stop
- The check fails twice after real attempts.
- The task needs a decision that is not in the issue.
- You would need to touch files that belong to another open PR.

Stop, write a handoff note with what you found, and run
`scripts/task.sh release <id>`. A branch with commits keeps the claim
so the next session can resume it.

### Handoff
When a task ends, write what was done, what is left and any open
questions with `scripts/task.sh note <id>`. Update
`docs/ARCHITECTURE.md` only if the architecture changed.

## Never
- Commit secrets, credentials or private hostnames.
- Commit generated files or build output.
