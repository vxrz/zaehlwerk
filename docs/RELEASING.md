# Releasing

The npm package `zaehlwerk` (`ts/packages/zaehlwerk`) is published by
`.github/workflows/release.yml` when a version tag `v<version>` is
pushed. The workflow runs the full check, then builds and publishes the
package from a clean install, with npm provenance, through npm trusted
publishing: no npm token is stored anywhere. Nobody publishes a version
from a laptop. After the publish, a second job creates the GitHub
Release for the tag and attaches a software bill of materials (see
_Software bill of materials_ below).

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

5. Check the GitHub Release the workflow created for the tag: it
   carries the generated notes and the SBOM `zaehlwerk-v0.2.0.cdx.json`
   (a pre-release version is marked as a pre-release). Edit the notes
   on GitHub (Releases → the tag → Edit).

## Software bill of materials

Each release has a CycloneDX SBOM, `zaehlwerk-<tag>.cdx.json`, attached
to its GitHub Release. The job `github-release` writes it from the tag's
clean install with `npm sbom --sbom-format cyclonedx --omit dev -w
zaehlwerk`, so it lists the runtime dependencies of `zaehlwerk`. The
package has none of its own: the database drivers and framework
adapters are optional peer dependencies of the host, and the dashboard
bundle is built into the package. The subject of the SBOM
(`metadata.component`) is the package `zaehlwerk@<version>`: npm names
the private workspace root instead, and
`ts/packages/zaehlwerk/scripts/sbom-subject.js` (tested) rewrites that
right after `npm sbom`. npm has no flag for it. `npm sbom` also needs a
version on the workspace root, which is why `ts/package.json` has
`"version": "0.0.0"`; keep it. The job has the permission
`contents: write` and nothing else. The job `publish` keeps `contents:
read` and `id-token: write`.

The job runs after `publish`. If it fails, the version is already on
npm; re-run the failed job (Re-run failed jobs) to create the release,
or upload the file again.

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
- **The `github-release` job failed** after a successful publish: the
  package is on npm and only the GitHub Release is missing. Re-run the
  failed job; it creates the release, or uploads the SBOM again to one
  that exists.
- **A broken version was published:** never unpublish it; others may
  already depend on it. Publish a fixed version, then mark the broken
  one with `npm deprecate zaehlwerk@<version> "<reason>"`.
- **Never reuse a version number.** npm refuses it, even after an
  unpublish.

## Downstream

Steward installs only releases at least 14 days old. Its integration can
depend on a version 14 days after that version is published, not
before.
