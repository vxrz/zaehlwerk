#!/usr/bin/env bash
# Claims a task and creates an isolated worktree for it, next to the repo
# in <repo>-wt/<id>. Start one agent session per worktree.
# Usage: scripts/worktree.sh <task-id>          claim and create
#        scripts/worktree.sh <task-id> resume   continue a claimed task
set -euo pipefail

usage="usage: scripts/worktree.sh <task-id> [resume]"
id="${1:?$usage}"
case "$id" in
  *[!0-9]*) echo "$usage" >&2; exit 1 ;;
esac
id="$((10#$id))"

# The main checkout, also when this runs inside another worktree.
main_root="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
dir="$(dirname "$main_root")/$(basename "$main_root")-wt/${id}"
branch="task/${id}"

case "${2:-}" in
  "") (cd "$main_root" && scripts/task.sh claim "$id") ;;
  resume) git -C "$main_root" fetch --all --prune --quiet || true ;;
  *) echo "$usage" >&2; exit 1 ;;
esac

# For resume, git creates the local branch from the remote one if needed.
git -C "$main_root" worktree add --quiet "$dir" "$branch"
# ts/ links to a sibling Laufzettel checkout (ADR 0003); make it visible
# from the worktree directory too.
lz="$(dirname "$main_root")/laufzettel"
wt_lz="$(dirname "$main_root")/$(basename "$main_root")-wt/laufzettel"
if [ -d "$lz" ] && [ ! -e "$wt_lz" ]; then
  ln -s ../laufzettel "$wt_lz"
fi
echo "Worktree ready: $dir (branch $branch)"
echo "Remove it after merge: git worktree remove $dir"
