#!/usr/bin/env bash
# One interface to tasks, whichever backend holds them.
#
# Usage: scripts/task.sh <command> [args]
#   list                  open tasks: id, tier, state, title
#   show <id>             print a task with its notes
#   new <tier> <title>    create a task; body on stdin, else the template
#   claim <id>            claim a task and create branch task/<id>
#   release <id>          give back a claim that has no commits yet
#   note <id>             add a handoff note; text on stdin
#   done <id>             mark done (files; trackers close via the PR/MR)
#
# The backend is TASK_SOURCE in .agent-config: github, gitlab or files.
# A claim is always the branch task/<id>. Creating it is atomic locally
# and on the remote, so parallel worktrees and sessions cannot share it.
set -euo pipefail

die() { echo "task.sh: $*" >&2; exit 1; }

root="$(git rev-parse --show-toplevel)"
cd "$root"

config() {
  local value=""
  if [ -f .agent-config ]; then
    value="$(sed -n "s/^$1=//p" .agent-config | tail -n 1 | tr -d '[:space:]')"
  fi
  printf '%s' "${value:-$2}"
}

TASK_SOURCE="${TASK_SOURCE:-$(config TASK_SOURCE github)}"
MAIN_BRANCH="${MAIN_BRANCH:-$(config MAIN_BRANCH main)}"
REMOTE="${REMOTE:-$(config REMOTE origin)}"
IN_PROGRESS="in progress"

case "$TASK_SOURCE" in
  github) command -v gh >/dev/null || die "gh is not installed (TASK_SOURCE=github)" ;;
  gitlab)
    command -v glab >/dev/null || die "glab is not installed (TASK_SOURCE=gitlab)"
    command -v jq >/dev/null || die "jq is not installed"
    ;;
  files) ;;
  *) die "unknown TASK_SOURCE '$TASK_SOURCE' (use github, gitlab or files)" ;;
esac

# --- helpers ---------------------------------------------------------------

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0" >&2
  exit 1
}

norm_id() {
  case "${1:-}" in
    '' | *[!0-9]*) die "task id must be a number, got '${1:-}'" ;;
  esac
  echo "$((10#$1))"
}

row() { printf '%-6s %-14s %-8s %s\n' "$@"; }

has_remote() { git remote get-url "$REMOTE" >/dev/null 2>&1; }

ref_exists() { git rev-parse --verify --quiet "$1" >/dev/null; }

refresh() {
  if has_remote && ! git fetch --quiet --prune "$REMOTE" 2>/dev/null; then
    echo "task.sh: could not fetch $REMOTE, using local state" >&2
  fi
}

# The newer of local and remote main, so unpushed local merges count.
base_ref() {
  local local_ref="refs/heads/$MAIN_BRANCH" remote_ref="refs/remotes/$REMOTE/$MAIN_BRANCH"
  if ref_exists "$remote_ref"; then
    if ref_exists "$local_ref" && git merge-base --is-ancestor "$remote_ref" "$local_ref"; then
      echo "$local_ref"
    else
      echo "$remote_ref"
    fi
  elif ref_exists "$local_ref"; then
    echo "$local_ref"
  else
    die "branch $MAIN_BRANCH not found"
  fi
}

# Existing refs of the claim branch task/<id>, local and remote.
branch_refs() {
  local ref
  for ref in "refs/heads/task/$1" "refs/remotes/$REMOTE/task/$1"; do
    if ref_exists "$ref"; then echo "$ref"; fi
  done
}

require_task_branch() {
  [ "$(git branch --show-current)" = "task/$1" ] || die "switch to branch task/$1 first"
}

# --- files backend ---------------------------------------------------------

files_at() {
  git ls-tree --name-only "$1" tasks/ 2>/dev/null | grep -E '^tasks/[0-9]+-[^/]*\.md$' || true
}

id_of() {
  local n="${1#tasks/}"
  n="${n%%-*}"
  case "$n" in
    '' | *[!0-9]*) echo -1 ;;
    *) echo "$((10#$n))" ;;
  esac
}

file_at() {
  local f
  while IFS= read -r f; do
    if [ -n "$f" ] && [ "$(id_of "$f")" = "$2" ]; then echo "$f"; return; fi
  done < <(files_at "$1")
}

wt_file() {
  local f
  for f in tasks/[0-9]*-*.md; do
    if [ -e "$f" ] && [ "$(id_of "$f")" = "$1" ]; then echo "$f"; return; fi
  done
}

field() {
  printf '%s\n' "$1" | awk -v k="$2" '
    NR == 1 && $0 == "---" { fm = 1; next }
    fm && $0 == "---" { fm = 0 }
    fm && !found && index($0, k ": ") == 1 { print substr($0, length(k) + 3); found = 1 }'
}

title_of() { printf '%s\n' "$1" | awk '/^# / && !found { print substr($0, 3); found = 1 }'; }

depends_of() { field "$1" depends | tr -c '0-9' ' '; }

files_list() {
  local base f text id dep state statuses=" "
  base="$(base_ref)"
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    statuses="$statuses$(id_of "$f"):$(field "$(git show "$base:$f")" status) "
  done < <(files_at "$base")
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    text="$(git show "$base:$f")"
    [ "$(field "$text" status)" != "done" ] || continue
    id="$(id_of "$f")"
    state=open
    for dep in $(depends_of "$text"); do
      case "$statuses" in
        *" $((10#$dep)):done "*) ;;
        *) state=blocked ;;
      esac
    done
    if [ -n "$(branch_refs "$id")" ]; then state=claimed; fi
    row "$id" "tier:$(field "$text" tier)" "$state" "$(title_of "$text")"
  done < <(files_at "$base")
}

files_claimable() {
  local base="$1" id="$2" f text dep
  f="$(file_at "$base" "$id")"
  [ -n "$f" ] || die "task $id not found on $MAIN_BRANCH"
  text="$(git show "$base:$f")"
  [ "$(field "$text" status)" = open ] || die "task $id is not open"
  for dep in $(depends_of "$text"); do
    dep="$((10#$dep))"
    f="$(file_at "$base" "$dep")"
    if [ -z "$f" ] || [ "$(field "$(git show "$base:$f")" status)" != "done" ]; then
      die "task $id depends on task $dep, which is not done"
    fi
  done
}

files_new() {
  local tier="$1" title="$2" body="$3" base f n max=0 id slug file nl=$'\n'
  refresh
  base="$(base_ref)"
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    n="$(id_of "$f")"
    if [ "$n" -gt "$max" ]; then max="$n"; fi
  done < <(files_at "$base"; for f in tasks/[0-9]*-*.md; do if [ -e "$f" ]; then echo "$f"; fi; done)
  id=$((max + 1))
  slug="$(printf '%s' "$title" | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9' '-' | cut -c 1-40 | sed 's/^-*//; s/-*$//')"
  file="tasks/$(printf '%04d' "$id")-${slug:-task}.md"
  body="$(printf '%s\n' "$body" | sed '/./,$!d')"
  mkdir -p tasks
  {
    printf -- '---\nid: %d\ntier: %s\nstatus: open\ndepends: []\n---\n\n# %s\n\n%s\n' "$id" "$tier" "$title" "$body"
    case "$nl$body" in
      *"$nl## Handoff"*) ;;
      *) printf '\n## Handoff\n' ;;
    esac
  } > "$file"
  echo "Created $file. It becomes claimable once merged into $MAIN_BRANCH."
}

# --- tracker backends ------------------------------------------------------

tracker_list() {
  local out id tier state title
  case "$TASK_SOURCE" in
    github)
      out="$(gh issue list --state open --limit 200 --json number,title,labels --jq '.[] | [
        .number,
        ([.labels[].name | select(startswith("tier:"))] | first // "-"),
        (if any(.labels[]; .name == "in progress") then "claimed" else "open" end),
        .title] | @tsv')"
      ;;
    gitlab)
      out="$(glab issue list --per-page 100 --output json | jq -r '.[] | [
        .iid,
        ([.labels[] | select(startswith("tier:"))] | first // "-"),
        (if any(.labels[]; . == "in progress") then "claimed" else "open" end),
        .title] | @tsv')"
      ;;
  esac
  [ -n "$out" ] || return 0
  while IFS=$'\t' read -r id tier state title; do
    if [ -n "$(branch_refs "$id")" ]; then state=claimed; fi
    row "$id" "$tier" "$state" "$title"
  done <<< "$out"
}

tracker_claimable() {
  local info
  case "$TASK_SOURCE" in
    github)
      info="$(gh issue view "$1" --json state,labels \
        --jq '[.state, (any(.labels[]; .name == "in progress") | tostring)] | join(" ")')"
      ;;
    gitlab)
      info="$(glab issue view "$1" --output json \
        | jq -r '[(.state | ascii_upcase), (any(.labels[]; . == "in progress") | tostring)] | join(" ")')"
      ;;
  esac
  case "$info" in
    "OPEN false" | "OPENED false") ;;
    OPEN* ) die "task $1 is already claimed (label '$IN_PROGRESS')" ;;
    *) die "task $1 is not open" ;;
  esac
}

tracker_label() {
  case "$TASK_SOURCE" in
    github) gh issue edit "$2" "--$1-label" "$IN_PROGRESS" >/dev/null ;;
    gitlab)
      if [ "$1" = add ]; then
        glab issue update "$2" --label "$IN_PROGRESS" >/dev/null
      else
        glab issue update "$2" --unlabel "$IN_PROGRESS" >/dev/null
      fi
      ;;
  esac
}

# --- commands --------------------------------------------------------------

cmd_list() {
  refresh
  row ID TIER STATE TITLE
  if [ "$TASK_SOURCE" = files ]; then files_list; else tracker_list; fi
}

cmd_show() {
  local id base f
  id="$(norm_id "${1:-}")"
  case "$TASK_SOURCE" in
    github) gh issue view "$id" --comments ;;
    gitlab) glab issue view "$id" --comments ;;
    files)
      if [ "$(git branch --show-current)" = "task/$id" ]; then
        f="$(wt_file "$id")"
        [ -n "$f" ] || die "task $id not found"
        cat "$f"
      else
        refresh
        base="$(base_ref)"
        f="$(file_at "$base" "$id")"
        [ -n "$f" ] || die "task $id not found on $MAIN_BRANCH"
        git show "$base:$f"
      fi
      ;;
  esac
}

template_body() {
  if [ -f tasks/_template.md ]; then
    awk 'fm < 2 { if ($0 == "---") fm++; next } !/^# / && !/^## Handoff/' tasks/_template.md
  else
    printf '\n## Goal\n\n## Acceptance criteria\n- [ ] \n\n## Out of scope\n'
  fi
}

cmd_new() {
  local tier="${1:-}" title body=""
  shift || true
  title="$*"
  case "$tier" in
    bulk | mid | frontier) ;;
    *) die "usage: task.sh new <bulk|mid|frontier> <title>" ;;
  esac
  [ -n "$title" ] || die "usage: task.sh new <bulk|mid|frontier> <title>"
  if [ ! -t 0 ]; then body="$(cat)"; fi
  if [ -z "$body" ]; then body="$(template_body)"; fi
  case "$TASK_SOURCE" in
    github) gh issue create --title "$title" --label "tier:$tier" --body "$body" ;;
    gitlab) glab issue create --title "$title" --label "tier:$tier" --description "$body" --yes ;;
    files) files_new "$tier" "$title" "$body" ;;
  esac
}

cmd_claim() {
  local id b base
  id="$(norm_id "${1:-}")"
  b="task/$id"
  refresh
  base="$(base_ref)"
  if [ -n "$(branch_refs "$id")" ]; then die "task $id is already claimed (branch $b exists)"; fi
  if [ "$TASK_SOURCE" = files ]; then files_claimable "$base" "$id"; else tracker_claimable "$id"; fi
  # Ref creation is atomic: of two parallel local claims, one fails here.
  git branch --no-track "$b" "$base" 2>/dev/null || die "task $id is already claimed (branch $b exists)"
  if has_remote; then
    # An empty lease means: create only if the remote branch does not exist.
    if ! git push --quiet --force-with-lease="refs/heads/$b:" "$REMOTE" "refs/heads/$b:refs/heads/$b"; then
      git branch --quiet -D "$b"
      die "could not create $b on $REMOTE: claimed elsewhere, or the remote is unreachable"
    fi
    git branch --quiet --set-upstream-to="$REMOTE/$b" "$b"
  fi
  tracker_label add "$id"
  echo "Claimed task $id on branch $b"
}

cmd_release() {
  local id b base ref sha
  id="$(norm_id "${1:-}")"
  b="task/$id"
  refresh
  base="$(base_ref)"
  for ref in $(branch_refs "$id"); do
    if [ "$(git rev-list --count "$base..$ref")" -gt 0 ]; then
      echo "Branch $b has commits, so the claim stays. Continue it with: scripts/worktree.sh $id resume"
      return
    fi
  done
  if [ "$(git branch --show-current)" = "$b" ]; then
    die "$b is checked out here; run 'git switch --detach' or remove the worktree first"
  fi
  if ref_exists "refs/heads/$b"; then git branch --quiet -D "$b"; fi
  if has_remote && ref_exists "refs/remotes/$REMOTE/$b"; then
    sha="$(git rev-parse "refs/remotes/$REMOTE/$b")"
    # Deletes only if nobody pushed to the branch since the fetch above.
    git push --quiet --force-with-lease="refs/heads/$b:$sha" "$REMOTE" ":refs/heads/$b"
  fi
  tracker_label remove "$id"
  echo "Released task $id"
}

cmd_note() {
  local id body f
  id="$(norm_id "${1:-}")"
  [ ! -t 0 ] || die "pipe the note text on stdin"
  body="$(cat)"
  [ -n "$body" ] || die "the note is empty"
  case "$TASK_SOURCE" in
    github) gh issue comment "$id" --body "$body" >/dev/null ;;
    gitlab) glab issue note "$id" --message "$body" >/dev/null ;;
    files)
      require_task_branch "$id"
      f="$(wt_file "$id")"
      [ -n "$f" ] || die "task $id not found"
      printf '\n### %s\n\n%s\n' "$(date -u +%Y-%m-%d)" "$body" >> "$f"
      echo "Note added to $f. Commit it on $(git branch --show-current)."
      return
      ;;
  esac
  echo "Note added to task $id"
}

cmd_done() {
  local id f tmp
  id="$(norm_id "${1:-}")"
  if [ "$TASK_SOURCE" != files ]; then
    echo "Task $id closes when the PR or MR that says 'Closes #$id' is merged."
    return
  fi
  require_task_branch "$id"
  f="$(wt_file "$id")"
  [ -n "$f" ] || die "task $id not found"
  tmp="$(mktemp)"
  awk 'NR == 1 && $0 == "---" { fm = 1; print; next }
       fm && $0 == "---" { fm = 0 }
       fm && /^status: / { $0 = "status: done" }
       { print }' "$f" > "$tmp"
  cat "$tmp" > "$f"
  rm -f "$tmp"
  echo "Marked $f as done. Commit it on $(git branch --show-current)."
}

cmd="${1:-}"
shift || true
case "$cmd" in
  list) cmd_list ;;
  show) cmd_show "$@" ;;
  new) cmd_new "$@" ;;
  claim) cmd_claim "$@" ;;
  release) cmd_release "$@" ;;
  note) cmd_note "$@" ;;
  done) cmd_done "$@" ;;
  *) usage ;;
esac
