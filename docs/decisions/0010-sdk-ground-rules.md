# 10. Ground rules for the Python and Go SDKs

- Date: 2026-12-07
- Issue: #133

## Context
TypeScript is the only SDK. v0.3 starts the Python and Go ports. Both
must compute the same numbers as TypeScript, read the same tables and
show the same dashboard, without a second copy of any rule. Before the
first port starts, a few things must be fixed once: where the code
lives, what the packages are called, which runtimes and databases they
support, how the generated files (`profiles.json`, the migrations and
the dashboard bundle) reach each package, and what an SDK must pass
before it is called done.

## Decision
- **Layout.** `python/` holds one Python project and `go/` holds one Go
  module, next to `ts/`. Each is self-contained: its own build file, its
  own tests and its own lint settings.
- **Names.**
  - Python: the PyPI distribution and the import package are both
    `zaehlwerk`. Source layout: `python/src/zaehlwerk/`.
  - Go: the module path is `github.com/vxrz/zaehlwerk/go`. Its root
    package is named `zaehlwerk`. Framework adapters are subpackages,
    for example `github.com/vxrz/zaehlwerk/go/chi`. Release tags are
    `go/vX.Y.Z`, as Go requires for a module in a subdirectory.
- **Versions.** Each SDK has its own version number. Python and Go start
  at 0.1.0. `docs/guide/sdks.md` says which scenarios each SDK passes,
  so a version number never has to promise feature parity. The
  compliance description's `software` field already names the SDK and
  its version.
- **Minimum runtimes.** Python 3.11. Go 1.26. Both are the oldest
  releases still supported upstream when this was written. They are
  declared in `requires-python` and in the `go` line of `go.mod`; ruff and
  mypy target 3.11. CI runs newer releases (whatever `uv` picks and the
  `toolchain` line of `go.mod`), so the minimums themselves are not run in
  CI yet. A minimum is raised only in a minor release and only when the
  old one reaches end of life.
- **Runtime dependencies: none.** This is the same rule as TypeScript.
  The host passes in its own database connection.
  - Python: the core is synchronous and talks to the database through a
    small executor interface over DB-API 2. The SDK ships two executors:
    `sqlite3` from the standard library and psycopg 3 for PostgreSQL.
    psycopg is imported only when that executor is used, and the
    optional extra `zaehlwerk[postgres]` installs it. Adapters for
    async frameworks run the core in a worker thread.
  - Go: the executor wraps a `database/sql` `*sql.DB`, so any driver
    works. It rewrites `?` to `$n` for PostgreSQL. The tests use
    `modernc.org/sqlite`, which needs no cgo, and pgx's `stdlib`.
    These are test-only imports, so a host's build never compiles them.
  - Development and test tools are allowed: pytest, ruff, mypy and
    PyYAML for Python; `gopkg.in/yaml.v3` in Go tests. YAML is parsed
    only by the scenario runners, never at runtime. New ones follow the
    rule of a release at least 14 days old.
- **Generated files reach each package through one script.**
  `scripts/sdk-assets.sh` builds them from the single sources with the
  TypeScript tooling:
  - `profiles.json` is parsed from `spec/profiles.yaml` (the same script
    the npm package uses);
  - the SQL migrations come from `spec/schema/`;
  - the dashboard bundle is built from `ts/packages/dashboard`.

  The script copies them into `python/src/zaehlwerk/_assets/` and
  `go/internal/assets/files/`. Both directories are gitignored except
  for a placeholder. The Python wheel includes them when it is built.
  The Go package embeds them with `go:embed`. No SDK parses YAML at
  runtime or keeps its own copy of a rule.
- **Go releases carry their generated files on the tag only.** The Go
  module proxy serves a module straight from its tag. So the Go release
  (GO6) tags a commit that sits on no branch: it is `main` plus the
  generated asset files. `main` itself never contains build output.
- **What an SDK must pass.**
  - Every file in `spec/scenarios/`, on SQLite and, when
    `ZW_TEST_PG_URL` is set, on PostgreSQL.
  - Every case in `spec/compliance/`, byte for byte.
  - Its own adapter tests.

  A scenario that the SDK cannot pass yet goes on a named pending list
  in its runner, with the issue that will fix it. A listed scenario that
  starts passing fails the run, so the list stays true. An SDK counts as
  complete when its pending list is empty.
- **One gate.** `make check` runs the Python checks (ruff, mypy,
  pytest) and the Go checks (gofmt, go vet, go test) when the project
  directory and its toolchain are present. It says when it skips one.
  CI has the toolchains, so CI never skips.

## Alternatives considered
- One version number for all SDKs: this would claim parity that a
  port reaches only later.
- Committing `profiles.json` and the dashboard bundle: these are
  generated files, and copies drift.
- A runtime YAML parser in Python and Go: it would be a runtime
  dependency.
- Serving the dashboard bundle from a CDN: this would break
  self-hosting and the dashboard's strict CSP.
- A Go module at the repository root, as Laufzettel does: `go:embed`
  cannot reach `spec/` from a package directory anyway, and a root
  module would pull every Go tool over the TypeScript tree.
- An async Python core: it would need an async driver as the only path,
  and Streamlit and scripts are synchronous.

## Consequences
- Testing Python or Go needs Node, because Node builds the generated
  files. Node is already required to develop in this repository.
- The import path ends in `/go` while the package is named
  `zaehlwerk`. Go tools then write an explicit import name; the
  documentation shows it.
- Releasing Go needs one scripted step: commit the assets off-branch and
  tag that commit. GO6 writes it.

## Amendments

- **Amended 2026-12-08 (#145): where the Go adapters live.** The Names
  rule above says framework adapters are subpackages, for example
  `go/chi`. The `net/http` adapter is in the root package instead
  (`Middleware`, `RouteFromPattern`, `RouteFromChi`, `SetRoute`,
  `WithRoute`), and chi and echo use it. Why: it needs no dependency, so
  a subpackage would only add an import path; chi and echo are `net/http`
  routers that the module can serve without importing them, because the
  host passes the route in. An adapter that would need a third-party
  router goes into its own nested module, so that the core module never
  requires a framework. The scripted release step is
  `scripts/go-release.sh`.
