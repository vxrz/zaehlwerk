# 11. Built-in profiles are named by use case; `internal-betrvg` stays as an alias

- Date: 2026-12-07
- Issue: #106

## Context
The built-in profiles are `public-site`, `product` and `internal-betrvg`.
The first two say who they are for. The third names a German law (the
Works Constitution Act, BetrVG), although the profile is useful wherever
a tool is used by employees. Many places have works councils or
employee-monitoring rules too. The name makes Zählwerk look like a tool
for Germany only.

Hosts already run on `internal-betrvg`. Steward is one of them. Their
configuration names the id. A custom profile's `extends` can name it.
Their compliance annex shows it, and the annex's fingerprint covers the
compliance description that contains it. A works council may have
signed off on that fingerprint.

## Decision
- **New id `workforce`** for the profile "Tools used by employees". Its
  values are exactly those of `internal-betrvg`. `public-site` and
  `product` keep their names.
- **`internal-betrvg` stays as an alias** of `workforce`. Aliases are
  data in `spec/profiles.yaml` (`aliases: { internal-betrvg: workforce }`),
  so no SDK hard-codes them.
  - An alias is accepted wherever a built-in id is: the `profile`
    setting and a custom profile's `extends`.
  - It resolves to the same rules. A custom profile's `id` may not be an
    alias either.
  - The TypeScript SDK's `loadProfiles()` and `parseProfiles()` return
    the alias as a key that holds the same profile. Its type `ProfileId`
    still includes the alias, so code typed against it keeps compiling;
    `CanonicalProfileId` names the three ids without it.
- **The compliance description keeps the id the host wrote.** A host on
  `internal-betrvg` gets a description, and so a fingerprint, that is
  byte for byte the one it had before. A host that switches to
  `workforce` gets a new fingerprint, because the id in the description
  changed. Nothing else changes. The change is not breaking.
- **The alias is not deprecated at runtime.** There is no warning,
  because a warning on every start would only push hosts to change a
  fingerprint they have agreed on. Docs and examples use `workforce` and
  call `internal-betrvg` its earlier name. Removing the alias would need
  a major release and a decision of its own.
- **Legal framing stays.** The spec still explains why the profile meets
  BetrVG § 87(1) No. 6. That is one jurisdiction's reason for the
  profile's values, not its name. Legal packs (#107) move such text into
  per-jurisdiction documents.

## Alternatives considered
- Rename without an alias: every existing host would break at start-up,
  and every agreed fingerprint would change.
- Show the new id in the description for alias users: that would change
  their fingerprints silently on upgrade.
- Other names: `internal` (says nothing about employees), `employee-tool`
  (longer, and awkward in prose) and `works-council` (again names one
  legal institution). `workforce` names the people the profile protects.

## Consequences
- Two ids describe the same rules. Docs say so wherever they list
  profiles.
- The compliance cases keep `defaults.internal-betrvg.json`,
  `steward.internal-betrvg.json` and `custom.small-team.json` (which
  extends `internal-betrvg`) unchanged, as proof that the alias keeps
  its fingerprint in every SDK. `defaults.workforce.json` is new.
- Older decisions and plans keep the name they were written with.
