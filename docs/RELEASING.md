# Releasing

This page covers the npm package (below) and, after it, the
[NuGet packages](#nuget-packages).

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

## Downstream

Steward installs only releases at least 14 days old. Its integration can
depend on a version 14 days after that version is published, not
before.

## NuGet packages

The NuGet packages `Zaehlwerk` and `Zaehlwerk.AspNetCore` (`dotnet/`) are
published together by `.github/workflows/release-dotnet.yml` when a tag
`dotnet/v<version>` is pushed (for example `dotnet/v0.1.0`). The workflow
runs the full check, builds the generated files from a clean install, builds
both packages, checks them, and pushes them with NuGet trusted publishing: no
API key is stored anywhere. Nobody publishes a version from a laptop. The tag
is the only trigger, and the environment `nuget` can add an approval step, as
`npm` does.

### Versions

- Semantic versioning; `0.2.0-rc.1` is a pre-release, which NuGet does not
  pick unless asked. Before 1.0, a breaking change raises the minor version.
- One number for both packages, in `dotnet/Directory.Build.props` and in
  `SdkInfo.Version` (`dotnet/src/Zaehlwerk/SdkInfo.cs`); a test compares the
  two, and the workflow refuses a tag that does not match the props. The
  adapter declares that version as the lowest core it accepts (a NuGet
  dependency version means "this or newer"), and both are released together.
- The version appears in the compliance description's `software` field; the
  tests replace it before they compare.

### What the build checks

`scripts/dotnet-pack.sh` (run by `make check` and by the workflow) builds
both packages and fails unless:

- `Zaehlwerk` has no dependency and no framework reference, and its assembly
  carries the embedded generated files (profiles, migrations for both
  databases, the dashboard bundle);
- `Zaehlwerk.AspNetCore` requires `Zaehlwerk` at least at the same version and depends on
  nothing else, has the framework reference `Microsoft.AspNetCore.App`, and
  holds its assembly.

To look at the files yourself: `scripts/sdk-assets.sh`, then
`scripts/dotnet-pack.sh dist/nuget` (the directory is not committed).

### One-time set-up

Done once by a maintainer, after the GitHub steps under _One-time set-up_
above (public repository, protected `main`).

1. **Protect the .NET tags.** Add `dotnet/v*` to the tag ruleset.
2. **Create the environment `nuget`** (Settings → Environments → New
   environment): deployment tags `dotnet/v*`, and yourself as required
   reviewer if you want an approval before each release. Add the variable
   `NUGET_USER` (a variable, not a secret): your nuget.org profile name.
3. **nuget.org account:** sign in with two-factor authentication. Check that
   the ids `Zaehlwerk` and `Zaehlwerk.AspNetCore` are free
   (`https://www.nuget.org/packages/Zaehlwerk` answers `404`), and reserve
   the prefix `Zaehlwerk.` if nuget.org offers it for your account.
4. **Trusted publishing policy** (nuget.org → your account → Trusted
   Publishing). Add one policy naming: repository owner `vxrz`, repository
   `zaehlwerk`, workflow file `release-dotnet.yml`, environment `nuget`.
   The workflow exchanges its OIDC token for an API key that expires within
   about an hour (`NuGet/login`).
5. **Pin the login action.** The workflow uses `NuGet/login@v1`, which could
   not be pinned to a commit SHA when the workflow was written (no network
   access to look it up). Before the first release, replace `@v1` with the
   SHA of the release you reviewed, as the other actions are, and delete the
   `TODO(release)` comment. Until then the first step of the
   publish job (`Refuse unpinned actions`) fails the run before anything is
   published, because it rejects every `uses:` that is not a 40-hex SHA.

**Not verified when this was written.** That nuget.org accepts a trusted
publishing policy for a package id that does not exist yet, and the exact
fields of the policy form, could not be checked from the session that wrote
this page. If the policy form needs an existing package, publish a
placeholder `0.0.0` of each id by hand first (as for npm above), then add
the policy. If trusted publishing is not available for your account, fall back
to an API key: create it on nuget.org limited to these two ids and to the
push scope with a short expiry, store it as a secret **of the environment
`nuget`** only (never of the repository, never in a file), and replace the
login step by `NUGET_API_KEY: ${{ secrets.NUGET_API_KEY }}` in the publish
step. Rotate it before it expires and remove it once a policy works.

### Each release

1. On a branch, set the new version in `dotnet/Directory.Build.props` and in
   `SdkInfo.Version`, and run `make check`. Open a pull request and merge it
   once `check` is green.
2. Tag the merge commit on `main` and push the tag:

   ```sh
   git fetch origin main
   git tag -a dotnet/v0.1.0 -m "Zaehlwerk (.NET) 0.1.0" origin/main
   git push origin dotnet/v0.1.0
   ```

3. Approve the `nuget` deployment in the workflow run, if a reviewer is
   required.
4. Check the result. nuget.org indexes a new version after a few minutes.
   In an empty directory:

   ```sh
   dotnet new web -n zwcheck && cd zwcheck
   dotnet add package Zaehlwerk.AspNetCore --version 0.1.0
   dotnet build
   ```

   It must restore both packages and build. Then check the repository
   commit: `dotnet nuget verify` is not enough for unsigned packages, so open
   each package page on nuget.org and read its _Source repository_ commit
   (the packages carry it in their metadata): it must be the tagged commit.
   A version that nuget.org shows with a different commit, or that has no
   workflow run behind it, did not go through the workflow: treat it as
   broken and unlist it.
5. Write the release notes on GitHub (Releases → Draft a new release, pick
   the tag).

### When something goes wrong

- **The workflow failed before publishing** (check, tag mismatch, tag not on
  `main`, build check): nothing was pushed, so the version is still free. Fix
  the cause on `main`, delete the tag (needs your bypass) and tag the fixed
  commit with the same version.
- **The login or the push failed with an authorization error:** nuget.org
  does not trust the workflow. Check that the policy names exactly this
  repository, `release-dotnet.yml` and `nuget`, and that `NUGET_USER` is
  right. Once fixed, re-run the failed job of the same run.
- **Only the core was pushed:** re-run the failed job; `--skip-duplicate`
  skips what is already there and pushes the adapter.
- **A broken version was pushed:** nuget.org never allows a version to be
  used again, even after a delete. Unlist it and release a fixed one.
