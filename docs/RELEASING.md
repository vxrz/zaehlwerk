# Releasing

This page covers the npm package (below) and, after it, the
[Go module](#go-module).

The npm package `zaehlwerk` (`ts/packages/zaehlwerk`) is published by
`.github/workflows/release.yml` when a version tag `v<version>` is
pushed. The workflow runs the full check, then builds and publishes the
package from a clean install, with npm provenance, through npm trusted
publishing: no npm token is stored anywhere. Nobody publishes a version
from a laptop.

`@zaehlwerk/dashboard` is not published: its bundle ships inside
`zaehlwerk`.

## Versions

- Semantic versioning. Before 1.0, a breaking change raises the minor
  version (`0.1.0` → `0.2.0`), anything else the patch version.
- A version with a suffix (`0.2.0-rc.1`) is a pre-release. It is
  published under the dist-tag `next`, so `npm install zaehlwerk` does
  not pick it up.
- The version lives in `ts/packages/zaehlwerk/package.json`, in the
  workspace entry of `ts/package-lock.json` and in the exported
  `VERSION` (`src/version.ts`). The workflow refuses a tag
  that does not match it.

## One-time set-up

Done once by a maintainer, in this order.

### 1. GitHub repository

1. **Make it public.** Provenance is only published for public
   repositories, and users must be able to read the source that a
   release was built from. Before switching (Settings → General →
   Danger zone → Change visibility):
   - check that no secret is in the history, for example with
     `gitleaks git` over the full history of a fresh clone;
   - read open issues and pull requests for anything private.
2. **Protect `main`** (Settings → Rules → Rulesets → New branch
   ruleset, target the default branch): require a pull request, require
   the status check `check`, block force pushes and deletion.
3. **Protect version tags** (New tag ruleset, target `v*`): restrict
   creation, updates and deletion to maintainers (add yourself to the
   bypass list). Only a maintainer can then start a release, and the
   workflow refuses a tag whose commit is not on `main`.
4. **Create the environment `npm`** (Settings → Environments → New
   environment):
   - Deployment branches and tags: _Selected branches and tags_, add the
     tag rule `v*`.
   - Required reviewers: yourself. Each release then waits for your
     approval before anything is published. Optional, but recommended.

5. **Turn on security reporting** (Settings → Code security):
   private vulnerability reporting, which `CONTRIBUTING.md` points
   to, and Dependabot alerts.

### 2. npm account

1. Sign in to npmjs.com (or create an account) and turn on two-factor
   authentication for sign-in and writes.
2. Check that the name is still free: `npm view zaehlwerk` answers
   `404 Not Found`.

### 3. Reserve the name, then trust the workflow

npm can only trust a publisher for a package that already exists. A
token is no way round this: npm asks a token publish from a workflow
for a one-time password (`EOTP`), even when the token may bypass
two-factor authentication. So the name is reserved by hand with an
empty placeholder, and every real version, the first one included, is
published by the workflow with provenance.

1. On your machine, publish the placeholder `0.0.0`. npm asks for your
   one-time password or opens the browser to confirm:

   ```sh
   mkdir zw-placeholder && cd zw-placeholder
   cat > package.json <<'EOF'
   {
     "name": "zaehlwerk",
     "version": "0.0.0",
     "description": "Placeholder that reserves the name. Use zaehlwerk 0.1.0 or later.",
     "license": "Apache-2.0",
     "repository": { "type": "git", "url": "git+https://github.com/vxrz/zaehlwerk.git" }
   }
   EOF
   printf '# zaehlwerk\n\nPlaceholder. Use 0.1.0 or later: https://github.com/vxrz/zaehlwerk\n' > README.md
   npm login
   npm publish --access public
   ```

2. On npmjs.com, the package `zaehlwerk` → Settings → Trusted
   publisher → GitHub Actions:
   - organisation or user: `vxrz`;
   - repository: `zaehlwerk`;
   - workflow file: `release.yml`;
   - environment: `npm`;
   - allowed: `npm publish` only. The workflow sets the dist-tag as
     part of the publish. Move a dist-tag later by hand, with your
     one-time password (`npm dist-tag add zaehlwerk@<version> latest`).
3. In the package's Settings, Publishing access: require two-factor
   authentication and disallow tokens. Trusted publishing is not
   affected. From now on only the release workflow, from this
   repository and the `npm` environment, can publish.
4. Release the first version as described under _Each release_ below.
   If `main` already has that version, skip its step 1 and tag `main`.
   Then mark the placeholder as outdated:
   `npm deprecate zaehlwerk@0.0.0 "Placeholder, use 0.1.0 or later"`.

## Each release

1. On a branch, set the new version and update the lockfile entry:

   ```sh
   cd ts
   npm version 0.2.0 -w zaehlwerk --no-git-tag-version
   ```

   Set the same version in `VERSION` in
   `packages/zaehlwerk/src/version.ts`; a test compares the two. Check
   that `git diff` shows only these three changes:
   `packages/zaehlwerk/package.json`, `package-lock.json` and
   `src/version.ts`. Open a pull request and merge it once `check`
   is green.

2. Tag the merge commit on `main` and push the tag:

   ```sh
   git fetch origin main
   git tag -a v0.2.0 -m "zaehlwerk 0.2.0" origin/main
   git push origin v0.2.0
   ```

3. Approve the `npm` deployment in the workflow run, if a reviewer is
   required.

4. Check the result. npm can take a few minutes to list a new version.
   - `npm view zaehlwerk@0.2.0` shows the version and the dist-tag;
   - the package page on npmjs.com shows the provenance badge, linking
     to this workflow run and commit;
   - in an empty directory, `npm install zaehlwerk@0.2.0 && npm audit
     signatures` reports a verified attestation.

5. Write the release notes on GitHub (Releases → Draft a new release,
   pick the tag).

## When something goes wrong

- **The workflow failed before publishing** (check, tag mismatch, tag
  not on `main`, npm too old): nothing was published, so the version is
  still free. Fix the cause on `main`, delete the tag (the tag ruleset
  needs your bypass for that) and tag the fixed commit with the same
  version.
- **The publish step failed** (`E404`, `ENEEDAUTH`, `EOTP`): npm did
  not accept the workflow as a trusted publisher. Check that the
  trusted publisher on npmjs.com names exactly this repository,
  `release.yml` and `npm`. Nothing was published; once fixed, re-run
  the failed job of the same run (Re-run failed jobs), without a new
  tag.
- **A broken version was published:** never unpublish it; others may
  already depend on it. Publish a fixed version, then mark the broken
  one with `npm deprecate zaehlwerk@<version> "<reason>"`.
- **Never reuse a version number.** npm refuses it, even after an
  unpublish.

## Go module

The Go module `github.com/vxrz/zaehlwerk/go` (`go/`) is released by
pushing a tag `go/v<version>`, for example `go/v0.1.0`. Nobody uploads
anything: the Go module proxy (proxy.golang.org) fetches the module from
the tag the first time someone asks for that version, and the checksum
database records it. The workflow `.github/workflows/release-go.yml`
runs on the tag, runs the full check and verifies the tag; it **publishes
nothing**, holds no token and uses no environment.

### Tags and the module path

`go/go.mod` declares `module github.com/vxrz/zaehlwerk/go`. A module in
a subdirectory of its repository is versioned with tags that begin with
that directory, so the tag is `go/vX.Y.Z`, and a plain `vX.Y.Z` (which
is the npm package's) is not a version of this module. The path ends in
`/go`, not in `/v2`, which is right for every `0.x` and `1.x` version; a
`2.0.0` would need the module path `.../go/v2` and the tag `go/v2.0.0`.
A pre-release is `go/v0.2.0-rc.1`: `go get` does not pick it unless it is
named.

### Versions

- Semantic versioning. Before 1.0, a breaking change raises the minor
  version, anything else the patch version.
- Go has its own version, independent of npm (decision 0010). It lives
  in `Version` in `go/zaehlwerk.go`, which the compliance description
  reports as `software`; a test checks that it is a semantic version,
  and the script and the workflow refuse a tag that differs from it. On
  `main` it ends in `-dev` between releases.

### The tag carries the generated files

The proxy serves the module straight from the tag, and `main` has no
build output: the profiles, the migrations and the dashboard bundle in
`go/internal/assets/files/` are generated (`scripts/sdk-assets.sh`) and
gitignored. So a release tag points to a commit that is `main` plus
those files, on no branch (decision 0010). `scripts/go-release.sh
prepare` makes it without moving any branch, and the workflow's
`verify` step checks that the tag is exactly that:

- the tag is `go/v<Version>`, `go.mod` declares the module path and has
  no `replace`;
- the commit has one parent, which is on `main`, and it changes nothing
  but files under `go/internal/assets/files/`;
- those files are the ones a fresh build makes;
- a program that imports the module, built from `git archive` of the tag
  with nothing else generated, runs and reports the version;
- `go test -race ./...` passes, after the full check (with PostgreSQL).

### One-time set-up

Done once by a maintainer, after the GitHub steps under _One-time
set-up_ above (public repository, protected `main`).

1. **Protect the Go tags.** Add `go/v*` to the tag ruleset, so only a
   maintainer can create one, and restrict updates and deletion: once
   the proxy has fetched a tag, it keeps that content for good.
2. Nothing else: there is no registry account, token or environment.

### Each release

1. On a branch, set `Version` in `go/zaehlwerk.go` to the new version
   (`0.2.0`), update the docs that name it, run `make check`, open a pull
   request and merge it once `check` is green.
2. On a clean checkout of that `main`, with `npm ci` done in `ts/`, make
   the tag:

   ```sh
   git checkout main && git pull
   scripts/go-release.sh prepare 0.2.0
   git show --stat go/v0.2.0    # the commit adds only the generated files
   ```

   The script refuses unless the tree is clean, `HEAD` is on
   `origin/main`, `Version` equals the argument and the tag is free. It
   builds the generated files, runs `go vet` and `go test`, and creates
   the commit and the annotated tag locally. It pushes nothing. If you
   do not want the tag after all: `git tag -d go/v0.2.0`.
3. Push the tag, and only the tag:

   ```sh
   git push origin go/v0.2.0
   ```

4. Watch the workflow `release-go`. It is green when the check passed
   and the tag verified. Until then, do not ask the proxy for the
   version: that is what makes it permanent.
5. Make the proxy fetch the version, and check the result:

   ```sh
   GOPROXY=https://proxy.golang.org go list -m github.com/vxrz/zaehlwerk/go@v0.2.0
   ```

   In an empty directory, `go mod init example.test/try`, `go get
   github.com/vxrz/zaehlwerk/go@v0.2.0`, and build a program that calls
   `zaehlwerk.LoadProfiles()`. pkg.go.dev may take a while to list it.
6. Write the release notes on GitHub (Releases → Draft a new release,
   pick the tag).

### When something goes wrong

- **The workflow failed and nobody has asked the proxy for the tag:**
  delete the tag locally and on the remote (the tag ruleset needs your
  bypass), fix the cause on `main` and make the tag again with the same
  version.
- **A bad version was fetched:** never move or reuse the tag; the proxy
  keeps the first content, and `go` refuses a version whose checksum
  changed. Release the next version with `retract v0.2.0 // reason` in
  `go/go.mod`.
- **Never reuse a version number.**

## Downstream

Steward installs only releases at least 14 days old. Its integration can
depend on a version 14 days after that version is published, not
before.
