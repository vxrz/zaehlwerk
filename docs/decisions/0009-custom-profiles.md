# 9. Hosts define their own profiles; the built-in ones are examples

- Date: 2026-12-07
- Issue: #99

## Context
A host could pick only `public-site`, `product` or `internal-betrvg`.
Every rule hangs off these three ids: the defaults and floors in
`spec/profiles.yaml`, the config refusals and the compliance documents.
A host with other needs, such as a k of 3 or hourly figures for a tool
used by employees, could not express them. The three profiles are
meant as a starting point for easy onboarding, not as the only choices.

At the same time, some of Zählwerk's privacy comes from how it is
built, not from a setting. Making those configurable would make the
compliance documents untrue for some installations.

## Decision
- **Two layers.**
  - *Technical guarantees* hold under every profile and are not profile
    fields:
    - nothing is stored on the device;
    - the identity, IP address, user agent, raw URL and query string are
      never stored;
    - the visitor hash uses a daily salt that day close deletes;
    - no view shows one person;
    - every request for data passes `authorize`;
    - k is at least 1.
    `device_storage` (`none`) and `per_person_views` (`false`) stay in the
    profile data for the generated documents, and any other value is
    refused.
  - *Profile fields* are everything else in `spec/profiles.yaml`. A
    custom profile may set each of them in either direction.
- **Definition.** `profile` is a built-in id or an object
  `{ id, for, extends?, ...fields }`.
  - `id` is lowercase letters, digits and `-` (at most 32), and must not
    be a built-in id.
  - `for` says who the profile is meant for, in the operator's words: one
    line, at most 120 characters, because the annex quotes it.
  - `extends` names a built-in profile that fills in every field not
    given. Nested fields merge key by key, and lists replace.
  - Without `extends`, every field is required.
  - Unknown fields are refused, so a typo cannot pass silently, and so
    are keys such as `__proto__`.
- **Consistency.** Every profile, built-in or custom, must agree with
  itself:
  - `k.default >= k.min >= 1`;
  - `visitor.identity` is not empty and has no repeats;
  - daily rollups are on, because answers come from them;
  - hourly rollups need `time_resolution: hour`, and raw events kept for
    days: under `day_close`, day close could delete raw events the hourly
    rollup has not read yet;
  - an enabled rollup keeps at least one month, and raw events at least
    one day or until `day_close`;
  - `country.default` needs `country.allowed`;
  - a required or exportable access log must be enabled.

  A violation stops startup with `invalid_config`, naming the field
  (`profile.k.default`).
- **Settings and profiles.** "No setting can weaken the active profile"
  stays. A custom profile moves the floor itself, so the floor is written
  in one place, and the compliance documents can quote it.
- **Compliance.**
  - The description's `profile` holds `custom: true` and `extends` for a
    custom profile. Everything the profile decides already appears in the
    other sections of the description, so the fingerprint covers it.
  - The annex names the profile and its `for` text as given, and says that
    the operator defined it.
  - The legal framing in the spec, including the works-council reasoning
    of `internal-betrvg`, describes the built-in profiles only.

## Alternatives considered
- Settings for every field on top of the three profiles: this would mix
  floors and choices, and "no setting can weaken the profile" would lose
  its meaning.
- Only `extends` with stronger values: this does not cover hosts that need
  less than a built-in profile, for example `internal-betrvg` with k 3.
- Profiles loaded from a host YAML file: the runtime reads no YAML, and
  an object in the configuration is typed and validated in one place.

## Consequences
- A host can match its own agreement exactly, and the generated annex
  states the result.
- The built-in profiles now also pass the consistency rules, so an error
  in `spec/profiles.yaml` is caught when it is loaded.
- Answers and meta report the custom id. `Answer.profile` widens from the
  three ids to a string.
- Every SDK needs the same resolution and rules. The conformance cases and
  a scenario with custom profiles prove them.
