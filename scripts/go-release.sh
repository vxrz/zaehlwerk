#!/usr/bin/env bash
# Releases the Go module (decision 0010, docs/RELEASING.md#go-module).
#
#   scripts/go-release.sh prepare <version>   on a maintainer's machine
#   scripts/go-release.sh verify <tag>        in the release workflow
#
# The Go module proxy serves a module straight from its tag, and the
# generated files (profiles, migrations, dashboard bundle) are not on
# `main`. So `prepare` builds them and makes a commit that is `main` plus
# those files, on no branch, and tags it `go/v<version>`: the module is in
# the subdirectory go/, so its tags carry that prefix. It pushes nothing.
# `verify` checks, from the tag alone, that the tag is what `prepare` makes.
#
# go/release_script_test.go runs both steps on a small repository.
set -euo pipefail
cd "$(dirname "$0")/.."

main_ref=origin/main
assets=go/internal/assets/files
module=github.com/vxrz/zaehlwerk/go
semver='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z][0-9A-Za-z.-]*)?$'

die() {
  echo "go-release: $*" >&2
  exit 1
}

# The version in go/zaehlwerk.go, which the compliance description reports.
source_version() {
  sed -n 's/^const Version = "\(.*\)"$/\1/p' go/zaehlwerk.go
}

# The files of the module that must be on the tag, one per line.
asset_list() {
  find "$assets" -type f ! -name .gitkeep | sort
}

case "${1:-}" in
prepare)
  version="${2:-}"
  [[ "$version" =~ $semver ]] || die "usage: $0 prepare <version>, for example 0.1.0 or 0.2.0-rc.1"
  tag="go/v$version"
  [ -z "$(git status --porcelain)" ] || die "the working tree is not clean"
  git fetch -q origin main
  git merge-base --is-ancestor HEAD "$main_ref" ||
    die "HEAD is not on $main_ref: merge the version change first and check out main"
  [ "$(source_version)" = "$version" ] ||
    die "go/zaehlwerk.go has Version \"$(source_version)\", not \"$version\": change it in a pull request first"
  if git rev-parse -q --verify "refs/tags/$tag" >/dev/null ||
    git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null 2>&1; then
    die "the tag $tag exists"
  fi
  [ -d ts/node_modules ] || die "run 'npm ci' in ts/ first (the generated files come from the TypeScript tooling)"
  ./scripts/sdk-assets.sh
  [ -n "$(asset_list)" ] || die "no generated files in $assets"
  (cd go && go vet ./... && go test ./...)

  # A commit of HEAD's tree plus the generated files, made in a temporary
  # index: no branch moves and the working tree stays as it is.
  index="$(mktemp -u)"
  trap 'rm -f "$index"' EXIT
  GIT_INDEX_FILE="$index" git read-tree HEAD
  GIT_INDEX_FILE="$index" git add -f -- "$assets"
  tree="$(GIT_INDEX_FILE="$index" git write-tree)"
  commit="$(git commit-tree "$tree" -p HEAD -m "release: zaehlwerk (Go) $version

The commit of $(git rev-parse --short HEAD) plus the generated files in
$assets, which the Go module proxy needs and main does not carry.")"
  git tag -a "$tag" -m "zaehlwerk (Go) $version" "$commit"
  echo "Tagged $tag at $commit (parent $(git rev-parse --short HEAD), on no branch)."
  echo "Look at it:   git show --stat $tag"
  echo "Release it:   git push origin $tag"
  echo "Not wanted:   git tag -d $tag"
  ;;

verify)
  tag="${2:-}"
  [[ "$tag" == go/v* ]] || die "usage: $0 verify go/v<version>"
  version="${tag#go/v}"
  [[ "$version" =~ $semver ]] || die "$tag is not a version tag"
  [ "$(git rev-parse HEAD)" = "$(git rev-parse "$tag^{commit}")" ] || die "HEAD is not the commit of $tag"
  [ "$(source_version)" = "$version" ] ||
    die "the tag $tag does not match Version \"$(source_version)\" in go/zaehlwerk.go"
  grep -q "^module $module\$" go/go.mod || die "go/go.mod does not declare module $module"
  ! grep -q '^replace' go/go.mod || die "go/go.mod has a replace directive"

  # One parent, on main, and the commit adds only generated files.
  [ "$(git rev-list --parents -n 1 HEAD | wc -w)" = 2 ] || die "the tagged commit must have exactly one parent"
  git merge-base --is-ancestor HEAD^ "$main_ref" || die "the parent of the tagged commit is not on $main_ref"
  changed="$(git diff --name-only HEAD^ HEAD)"
  [ -n "$changed" ] || die "the tagged commit adds no generated files"
  outside="$(printf '%s\n' "$changed" | grep -v "^$assets/" || true)"
  [ -z "$outside" ] || die "the tagged commit changes files other than the generated ones: $outside"

  # The committed files are what the build makes today.
  [ -d ts/node_modules ] || die "run 'npm ci' in ts/ first"
  committed="$(git ls-files "$assets" | grep -v '/\.gitkeep$' | sort)"
  ./scripts/sdk-assets.sh
  [ "$committed" = "$(asset_list)" ] || die "the committed generated files differ from a fresh build (file list)"
  git diff --exit-code --stat -- "$assets" || die "the committed generated files differ from a fresh build"

  # What `go get` fetches is the module directory of the tag, nothing else:
  # build a program against exactly that.
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  git archive HEAD go | tar -x -C "$work"
  mkdir "$work/consumer"
  cp go/go.sum "$work/consumer/go.sum"
  go_line="$(sed -n 's/^go \(.*\)$/\1/p' go/go.mod)"
  [ -n "$go_line" ] || die "go/go.mod has no go line"
  cat >"$work/consumer/go.mod" <<EOF
module consumer.example

go $go_line

require $module v0.0.0

replace $module => ../go
EOF
  cat >"$work/consumer/main.go" <<'EOF'
package main

import (
	"fmt"
	"os"

	zaehlwerk "github.com/vxrz/zaehlwerk/go"
)

func main() {
	if _, err := zaehlwerk.LoadProfiles(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println(zaehlwerk.Version)
}
EOF
  got="$(cd "$work/consumer" && GOFLAGS=-mod=mod go run .)"
  [ "$got" = "$version" ] || die "a program built from the tag reports version \"$got\", not \"$version\""
  echo "go-release: $tag is a valid release of $module $version."
  ;;

*)
  die "usage: $0 prepare <version> | verify go/v<version>"
  ;;
esac
