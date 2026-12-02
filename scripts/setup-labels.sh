#!/usr/bin/env bash
# Creates the labels this workflow uses. Run once per repository.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
source="${TASK_SOURCE:-$(sed -n 's/^TASK_SOURCE=//p' "$root/.agent-config" 2>/dev/null | tail -n 1 | tr -d '[:space:]')}"

label() { # name color description
  case "$source" in
    github) gh label create "$1" --color "$2" --description "$3" --force ;;
    gitlab) glab label create --name "$1" --color "#$2" --description "$3" || echo "Label '$1' exists or could not be created." >&2 ;;
  esac
}

case "$source" in
  github | gitlab) ;;
  files) echo "TASK_SOURCE=files needs no labels."; exit 0 ;;
  *) echo "Unknown TASK_SOURCE '$source'." >&2; exit 1 ;;
esac

label "tier:frontier" 5319E7 "Design, hard bugs, cross-cutting change"
label "tier:mid"      1D76DB "Implementation with clear criteria"
label "tier:bulk"     0E8A16 "Mechanical work"
label "in progress"   FBCA04 "Claimed by an agent or person"
