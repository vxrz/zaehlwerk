# Security policy

## Reporting a vulnerability

Please do not open a public issue. Report it privately through GitHub:
the repository's **Security** tab → **Report a vulnerability**. Include
the version, the profile, what an attacker can do and how to reproduce
it.

Privacy findings count as vulnerabilities: any way to store, or read
through the query layer, more than the active profile allows (an IP
address, a user agent, a user id or raw URL where the profile forbids
it, a number below k, a row that `suppressed_rows: hide` should leave
out).

## Supported versions

Before 1.0, only the latest `0.x` release gets fixes. A fix is
published as a new version; the affected versions are deprecated on npm.

## What Zählwerk protects against

The [threat model](docs/security/threat-model.md) lists the assets,
actors and trust boundaries, the threats at each boundary with the
control, code and test for each, and the threats that are still open.
Each release has a CycloneDX SBOM attached to its GitHub Release
([releasing](docs/RELEASING.md)).
