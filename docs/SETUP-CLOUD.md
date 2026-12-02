# Cloud setup (Claude Code on the web)

Each cloud session is a fresh VM with a fresh clone, so every session
is isolated by default. Only committed files are available.

## Once
1. Connect GitHub and grant access to this repository.
2. Create a personal environment. Keep it personal: anyone who can use
   an environment can read its setup script.
3. Paste the contents of `scripts/cloud-setup.sh` into the environment's
   setup script and adjust it for your toolchain.
4. If you use `scripts/review-diff.sh` in the cloud, add your router's
   host and key as a network secret, and set `ROUTER_BASE_URL` and
   `REVIEW_MODEL` as environment variables. Prefer the Requesty EU
   endpoint (`https://router.eu.requesty.ai` or `.../v1`). The key
   itself should not be an environment variable. See `docs/AI-STACK.md`.
5. Private skills that should not be public belong on your account,
   not in this repository.

## Per task
1. Start a session on this repo, on the model the tier calls for.
2. Prompt: `Work on task <id>.`
3. One task per session. For parallel work, start several sessions.
   Claims are remote branches, so sessions cannot take the same task.
4. Review the PR, merge, archive the session.

## Task source in the cloud
- `github`: if `gh` is missing, the agent uses the built-in GitHub
  tools for the same steps.
- `files`: works without any tracker access, since tasks are committed.
- `gitlab`: needs `glab` and a token in the environment; check that your
  cloud provider can reach your GitLab host.

## Limits to remember
- No interactive shell. The agent runs all commands.
- User-level config from your machine is not available.
- Use one repository per session.
- Check how parallel sessions count against your plan before fanning
  out widely. Prefer the cheaper tiers and short sessions to stay
  inside limits (see `docs/AI-STACK.md`).
