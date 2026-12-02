---
name: review-checklist
description: The checklist for reviewing a diff or pull request in this repository. Use whenever reviewing code changes, a branch or a PR, whichever model or tool is doing the review.
---

# Review checklist

Check, in this order:

1. **Criteria:** does the change meet every acceptance criterion in the
   task and the Definition of done in `AGENTS.md`?
2. **Scope:** are there edits unrelated to the task?
3. **Tests:** is new behaviour tested? Were any tests deleted, skipped
   or weakened?
4. **Correctness:** edge cases, error handling, obvious bugs.
5. **Safety:** secrets, credentials, private hostnames, unsafe input
   handling.
6. **Hygiene:** generated files committed, unneeded dependencies,
   reformatting of untouched code.
7. **Docs:** updated if behaviour or architecture changed?

Output a list of findings, each with `file:line`, the problem, and
`blocking` or `minor`. End with `Verdict: ready` or
`Verdict: changes needed`. If the diff is fine, say so briefly and do
not invent findings. Start a posted review comment with the name of
the reviewing model.
