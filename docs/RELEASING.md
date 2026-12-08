# Releasing

This page covers the npm package (below) and, after it, the
[Python package](#python-package). Go is released separately (GO6).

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

## Python package

The PyPI package `zaehlwerk` (`python/`) is published by
`.github/workflows/release-python.yml` when a tag `python/v<version>`
is pushed (for example `python/v0.1.0`). The workflow runs the full
check, builds the generated files from a clean install, builds the
sdist and the wheel, checks them, and uploads them with PyPI trusted
publishing: no token is stored. Nobody publishes a version from a
laptop. The tag is the only trigger, and the environment `pypi` can
add an approval step, as `npm` does.

### Versions

- Semantic versioning, written as PEP 440: `0.2.0`, and `0.2.0rc1`
  for a pre-release. PyPI does not install a pre-release unless asked
  (`pip install --pre`). Before 1.0, a breaking change raises the minor
  version.
- Python has its own version, independent of npm (decision 0010). It
  lives in `python/pyproject.toml` and in `__version__`
  (`python/src/zaehlwerk/__init__.py`); a test compares the two, and
  the workflow refuses a tag that does not match `pyproject.toml`.
- The version appears in the compliance description's `software` field;
  the tests replace it before they compare, so raising it changes no
  snapshot.

### What the build checks

`scripts/python-dist.sh` (run by `make check` and by the workflow) builds
the sdist and the wheel and fails unless:

- the wheel has the adapters, `py.typed` and the generated files
  (`profiles.json`, the migrations for both databases, the dashboard
  bundle), and no tests;
- the sdist has the same generated files, `pyproject.toml` and the
  licence;
- the package declares no required dependency (decision 0010), and the
  extras are `postgres`, `fastapi`, `starlette`, `django` and `flask`;
- the wheel installs in an empty environment, serves the dashboard and
  names the missing extra when an adapter's framework is not installed.

To look at the files yourself: `scripts/sdk-assets.sh`, then
`scripts/python-dist.sh dist` (the directory is not committed).

### One-time set-up

Done once by a maintainer, after the GitHub steps under _One-time
set-up_ above (public repository, protected `main`).

1. **Protect the Python tags.** Add `python/v*` to the tag ruleset, so
   only a maintainer can start a release.
2. **Create the environment `pypi`** (Settings → Environments → New
   environment): deployment tags `python/v*`, and yourself as required
   reviewer if you want an approval before each release.
3. **PyPI account:** sign in to pypi.org with two-factor authentication.
   Check that the name is free: `https://pypi.org/project/zaehlwerk/`
   answers `404`.
4. **Trusted publisher.** PyPI can trust a publisher for a project that
   does not exist yet, so no placeholder is needed. On pypi.org →
   Your account → Publishing → Add a new pending publisher:
   - project name: `zaehlwerk`;
   - owner: `vxrz`, repository: `zaehlwerk`;
   - workflow file: `release-python.yml`;
   - environment: `pypi`.

   The first successful workflow run creates the project and turns the
   pending publisher into a normal one.

### Each release

1. On a branch, set the new version in `python/pyproject.toml` and in
   `__version__`, and run `make check`. Refresh the lock file only if the dependencies changed
   (`cd python && uv lock`). Open a pull request and merge it once
   `check` is green.
2. Tag the merge commit on `main` and push the tag:

   ```sh
   git fetch origin main
   git tag -a python/v0.1.0 -m "zaehlwerk (Python) 0.1.0" origin/main
   git push origin python/v0.1.0
   ```

3. Approve the `pypi` deployment in the workflow run, if a reviewer is
   required.
4. Check the result. In an empty virtual environment,
   `pip install zaehlwerk==0.1.0` works, and
   `python -c "import zaehlwerk; print(zaehlwerk.__version__)"` prints
   the version. The release page on pypi.org shows the files.
   Then check the attestation: `uv publish` uploads one per file with
   trusted publishing (the workflow does not pass `--no-attestations`).
   On pypi.org, open the release's _Download files_ tab and each file's
   _view details_: it must show the provenance, naming this repository,
   `release-python.yml`, the environment `pypi` and the tagged commit,
   linking to the workflow run. A file with no provenance means the
   upload did not go through the workflow: treat the release as broken
   and yank it.
5. Write the release notes on GitHub (Releases → Draft a new release,
   pick the tag).

### When something goes wrong

- **The workflow failed before publishing** (check, tag mismatch, tag
  not on `main`, build check): nothing was uploaded, so the version is
  still free. Fix the cause on `main`, delete the tag (needs your
  bypass) and tag the fixed commit with the same version.
- **The publish step failed** with a trusted-publishing error: PyPI does
  not trust the workflow. Check that the publisher on pypi.org names
  exactly this repository, `release-python.yml` and `pypi`. Once fixed,
  re-run the failed job of the same run.
- **A broken version was uploaded:** PyPI never allows a file name to be
  used again, even after a delete. Yank the version on pypi.org
  (installers then skip it unless pinned) and release a fixed one.
