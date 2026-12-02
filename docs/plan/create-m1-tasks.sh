#!/usr/bin/env bash
# Creates the M1 tasks as tracker issues through scripts/task.sh.
# Run once, after scripts/setup-labels.sh. Each file in docs/plan/m1/
# starts with "tier: <tier>" and "title: <title>", then the body.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
for f in docs/plan/m1/*.md; do
  tier="$(sed -n 's/^tier: //p' "$f" | head -n 1)"
  title="$(sed -n 's/^title: //p' "$f" | head -n 1)"
  tail -n +4 "$f" | scripts/task.sh new "$tier" "$title"
done
