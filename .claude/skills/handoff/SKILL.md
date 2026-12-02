---
name: handoff
description: Records the state of work so a fresh session can continue without this conversation. Use when a task is finished, when stopping early, or when a session is about to end.
---

# Handoff

Nothing may live only in this session. Before ending:

1. Write a note with `scripts/task.sh note <id>`, text on stdin. In
   files mode it goes into the task file: commit it on the task branch.
   The note has:
    - **Done:** what was implemented, with the PR link if there is one.
    - **Left:** what remains, as concrete next steps.
    - **Open questions:** decisions someone must make.
    - **Gotchas:** anything that cost time and would again.
2. If a non-obvious choice was made, add a decision record in
   `docs/decisions/` from the template.
3. Update `docs/ARCHITECTURE.md` only if the architecture changed.
4. If stopping early, commit and push your work, then run
   `scripts/task.sh release <id>`. A branch with commits keeps the
   claim, and the next session resumes it.

Keep it short and factual. No narration of the session.
