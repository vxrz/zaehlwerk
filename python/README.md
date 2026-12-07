# zaehlwerk (Python)

The Python SDK of Zählwerk. It is being ported from the TypeScript SDK.
Today it validates configuration and writes the compliance description;
it has no ingestion, storage or queries yet. The ground rules are in
[decision 0010](../docs/decisions/0010-sdk-ground-rules.md), and the
status is in [SDKs and conformance](../docs/guide/sdks.md).

## Use

A configuration is a mapping with the spec's setting names (`tablePrefix`,
`eventsWithoutPerson`, ...), so an error names the same setting in every
SDK. `database` may be left out when only describing.

```python
from zaehlwerk import describe_configuration, render_compliance

description = describe_configuration({"profile": "product", "app": "shop", "k": 10})
print(render_compliance(description, locale="de"))  # or "en"
```

- `describe_configuration(config)` returns the compliance description as a
  dict, with the fingerprint. It validates like startup, opens nothing and
  calls no callback. `to_json` (from `zaehlwerk.compliance`) writes it
  exactly as `JSON.stringify` does, so it matches `spec/compliance/`.
- `render_compliance(description, locale="en" | "de")` returns the annex
  as Markdown, with the same text as the TypeScript SDK.
- `load_profiles()` reads the generated `profiles.json`; `parse_profiles`
  validates a document. Both return `Profiles`. An optional top-level
  `aliases` mapping (alias to id) is accepted, and an alias works wherever
  an id does. The description shows the name the host wrote.
- Errors: `ZaehlwerkConfigError` (`code == "invalid_config"`, `.setting`)
  for a bad configuration, and `ProfileError` (`.path`, `.expected`) for a
  bad profile document.
- `profile` is a built-in id or a custom profile mapping
  `{"id", "for", "extends", ...}` ([decision 0009](../docs/decisions/0009-custom-profiles.md)).
  A function (`authorize`, `identify`, `country`, a `views` rule, a
  `collector.routes` rule) is any callable. A route to exclude is a string
  or a compiled `re.Pattern`.

## Develop

```sh
../scripts/sdk-assets.sh   # profiles.json, migrations, dashboard bundle
uv sync
uv run ruff check && uv run ruff format --check
uv run mypy
uv run pytest
```

`make check` at the repository root runs these steps when `uv` is installed.
The tests run every case in `spec/compliance/` and compare the annex with
the TypeScript snapshots.
