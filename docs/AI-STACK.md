# AI stack and routing

Personal routing, keys and subscription choices stay out of the repository. Put them in the environment, account-level skills, or `CLAUDE.local.md` (gitignored). This file records the preferred shape so new clones and agents stay consistent.

## Preferred router

- **Requesty** (especially the EU endpoint) over OpenRouter.
- EU processing and residency: `https://router.eu.requesty.ai` (Anthropic-compatible) or `https://router.eu.requesty.ai/v1` (OpenAI-compatible).
- For full EU residency also pin EU-region model deployments (e.g. Bedrock / Vertex EU names) when the policy or model selector allows it. The gateway endpoint alone only keeps Requesty’s processing in the EU.
- OpenRouter is acceptable as a fallback; do not make it the default.

## Tier → model mapping (defaults)

| Tier | Label | Typical model / policy | Notes |
|------|-------|------------------------|-------|
| Frontier | `tier:frontier` | Strongest available (Opus / Fable class) or a Requesty Auto policy | Architecture, hard bugs, cross-cutting, final review of risky changes. Use sparingly. |
| Mid | `tier:mid` | Sonnet 5.5 class or equivalent Requesty policy | Well-specified implementation, most feature work. |
| Bulk | `tier:bulk` | Haiku 5.5, DeepSeek V4.1 Flash, or cheap policy | Tests for existing code, boilerplate, renames, docs, mechanical edits. |

The `model:` field in `.claude/agents/*.md` is a local default. Override it with a Requesty policy name, an EU-pinned model, or a local config when you want different routing.

## Context hygiene (protects limits and cost)

- One task per session. Start a fresh session (or clear) for the next task.
- Let the `explorer` agent search. Do not dump large file trees or logs into the main session.
- Write handoffs with `scripts/task.sh note` (or the handoff skill) before ending a session so knowledge lives in the repo, not only in the conversation.
- Keep `AGENTS.md` / `CLAUDE.md` lean. Project-specific notes go in `CLAUDE.local.md`.
- Prefer short, targeted sessions over extremely long Opus-only runs.

## Tools

- **Claude Code** (local or cloud): point `ANTHROPIC_BASE_URL` (or the equivalent) at the Requesty EU host and use the tier agents / skills already in this template.
- **OpenCode**: same base URL / key; the template’s `AGENTS.md` and skills remain readable.
- **Cursor** (or similar IDE assistants): configure the custom OpenAI-compatible endpoint to `https://router.eu.requesty.ai/v1` and select models/policies that match the tier of the current task.
- Cross-model review: `scripts/review-diff.sh` with `ROUTER_BASE_URL` set to the Requesty EU endpoint.

## What stays personal

API keys, exact policy names, subscription tier decisions, and any employer-specific routing rules. Update this file only when the preferred shape of the stack changes for everyone using the template.
