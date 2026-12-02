@AGENTS.md

## Claude-specific
- Subagents live in `.claude/agents/`, skills in `.claude/skills/`.
- Tier mapping: bulk -> `bulk-runner`, mid -> `implementer`,
  search -> `explorer`, review -> `reviewer`.
- In cloud sessions, use the built-in GitHub tools for issues and PRs
  when `gh` is unavailable, following the same steps as
  `scripts/task.sh`. `TASK_SOURCE=files` needs no tracker access.
- Prefer the Requesty EU endpoint and the habits in `docs/AI-STACK.md`
  so sessions stay short and limits last longer. Personal overrides
  belong in `CLAUDE.local.md`.
