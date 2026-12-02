#!/usr/bin/env bash
# Sends the current branch's diff to a second model for review, through
# any OpenAI-compatible endpoint, and prints the findings.
#
# Usage: scripts/review-diff.sh [base-branch]
# Needs: ROUTER_BASE_URL, REVIEW_MODEL, and ROUTER_API_KEY unless a
#        proxy adds the key for you (as a cloud network secret does).
set -euo pipefail

base="${1:-main}"
: "${ROUTER_BASE_URL:?set ROUTER_BASE_URL, e.g. https://router.example/v1}"
: "${REVIEW_MODEL:?set REVIEW_MODEL}"
key="${ROUTER_API_KEY:-placeholder}"
max_bytes="${REVIEW_MAX_BYTES:-200000}"

root="$(git rev-parse --show-toplevel)"
diff="$(git -C "$root" diff "${base}...HEAD")"

if [ -z "$diff" ]; then
  echo "No changes against ${base}." >&2
  exit 0
fi
if [ "${#diff}" -gt "$max_bytes" ]; then
  echo "Diff is larger than ${max_bytes} bytes. Split the PR or raise REVIEW_MAX_BYTES." >&2
  exit 1
fi

# The checklist skill without its frontmatter.
checklist="$(awk 'f>=2{print} /^---$/{f++}' "$root/.claude/skills/review-checklist/SKILL.md")"

payload="$(jq -n \
  --arg model "$REVIEW_MODEL" \
  --arg system "You are a code reviewer. Follow this checklist exactly.

$checklist" \
  --arg diff "$diff" \
  '{model: $model,
    messages: [
      {role: "system", content: $system},
      {role: "user", content: ("Review this diff:\n\n" + $diff)}
    ]}')"

response="$(printf '%s' "$payload" | curl -sS --fail-with-body \
  "${ROUTER_BASE_URL%/}/chat/completions" \
  -H "Authorization: Bearer ${key}" \
  -H "Content-Type: application/json" \
  --data-binary @-)"

echo "Review by ${REVIEW_MODEL}"
echo
printf '%s' "$response" | jq -r '.choices[0].message.content // error("unexpected response")'
