# Tiers

| Tier | Label | Typical work | Default runner |
|---|---|---|---|
| Frontier | `tier:frontier` | Architecture, planning, hard bugs, cross-cutting change | Main session on the strongest model |
| Mid | `tier:mid` | Implementation with clear acceptance criteria | `implementer` |
| Bulk | `tier:bulk` | Tests for existing code, boilerplate, docs, renames | `bulk-runner` |

## Choosing a tier
- Needs a decision that is not written down: frontier.
- Clear criteria, real logic: mid.
- Could be described as a pattern to repeat: bulk.
- Unsure: pick the higher tier. A failed cheap run costs more than it
  saves.

## Escalation
A runner that fails the check twice stops and the task moves one tier
up. Record the escalation in the PR so tier choices improve over time.

## Review
Reviews work best from a different model family than the author. Use
`scripts/review-diff.sh` to send a diff to any OpenAI-compatible
endpoint, or review locally with another tool.

## Routing and private repositories
- Prefer Requesty (EU endpoint `https://router.eu.requesty.ai`) for
  routing. See `docs/AI-STACK.md` for the recommended tier → model
  mapping and context hygiene.
- Send code only to endpoints whose data handling you have checked.
- If you need EU processing, use the EU gateway and region-pinned model
  names, and verify each one.
- Keep personal routing, keys and subscription choices out of the repo
  (environment, `CLAUDE.local.md`, or account-level skills).
