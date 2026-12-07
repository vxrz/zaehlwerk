# Compliance description cases

Each file is one configuration and the description every SDK must
produce for it (`spec/SPEC.md`, "Compliance description").

- `config` is the configuration as a host passes it. The string
  `"<function>"` stands for a host function (`authorize`, `identify`,
  `country`, a `views` rule, a `collector.routes` rule); a runner
  replaces it with any function, which must not be called.
- `description` is the expected result without `software`, which
  differs between SDKs and versions. The runner compares it byte for
  byte after `JSON.stringify` with no indentation, so key order matters
  too.

A change to `spec/profiles.yaml` or to a default changes these files and
their fingerprints in the same pull request.
