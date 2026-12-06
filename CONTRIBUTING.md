# Contributing

- Work happens in issues and pull requests. One issue, one branch, one PR.
- `make check` must pass. CI runs the same command.
- Rules for humans and agents alike are in `AGENTS.md`.

## AI-assisted work
Agents are used in this project and contributions made with them are
welcome. The author of a pull request is responsible for its content,
whoever or whatever wrote it. Say in the PR which tool or model was
used. Changes to `.claude/`, `AGENTS.md` and CI are reviewed by the
maintainer, because they change how agents behave for everyone.

## Security
Do not open public issues for vulnerabilities, privacy findings
included. Use the repository's private vulnerability reporting; see
[SECURITY.md](SECURITY.md).

## Releases
Maintainers publish to npm by pushing a version tag; the release
workflow does the rest. Steps and one-time set-up:
[docs/RELEASING.md](docs/RELEASING.md).
