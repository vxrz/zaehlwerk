# 8. Modules are day-cells of their own, and route answers protect them

- Date: 2026-12-05
- Issue: #44

## Context
The dashboard groups pages by module: the leading segments of a route
template, for example `/processes` for `/processes/:id/runs`.

Summing the visible route rows of a module is wrong in two ways:
- **It undercounts.** Hidden routes are missing, and distinct visitors
  do not add up across routes.
- **It leaks.** Once a module total is known, it minus the visible routes
  gives a hidden route, whenever that route's complementary partner sits
  in another module.

The issue asked for a `module` column in `rollup_day`. But the table's
primary key lists every dimension column. A new key column therefore
needs a table rebuild on SQLite and a key change on PostgreSQL, which is
not an additive migration.

## Decision
- **Modules are counted at day close.** Day close writes module day-cells
  with exact distinct visitors, and the query layer checks k on them like
  any other cell.
- **`module` is a member that stands for `kind` = `view`, like `route`.**
  - Its groupings always contain `kind` and never `name`.
  - Its value is stored in the `name` column. The `grouping` string tells
    the two apart (`kind,module` and `kind,name`), so the primary key stays
    unique and no migration is needed.
  - A question with `module` together with `route`, `name` or `kind` is
    refused with `invalid_question`. Within one module the route says
    everything the module does.
- **Module lines in route answers.** When day-cells group by `name`,
  route templates of the same module, with the same other values, form a
  complementary-suppression line. A route hidden in a module therefore
  hides a second route of that module. The module total minus its visible
  routes is then the sum of at least two hidden routes.
- **The value is computed from the route.** Take segments up to the
  depth, and stop at a parameter or wildcard. This is the same rule in day
  close (for stored module cells) and in the query layer (for module lines
  and hour cells).
- **A changed depth applies from the next day close.** Closed days keep
  their modules. A question spanning the change can show modules of both
  depths, each counted only on its own days.

## Alternatives considered
- **A `module` column with a rebuilt table.** It is the cleanest schema,
  but a host's large `rollup_day` would be rewritten in place, and each
  later SDK would need the same rebuild.
- **Summing route rows in the query layer.** It undercounts visitors, and
  k would be checked on routes instead of on the module.
- **Computing module cells from the hourly rollups.** `internal-betrvg`
  keeps none, and there are no exact distinct visitors there.
- **No module lines.** Then the module answer and the route answer
  together reveal a route below k (scenario Z05-module).
- **Marking days closed at another depth as `partial`.** This would mean
  storing the depth per day for a configuration that changes rarely.
  Every number shown is still a correct, k-checked count.

## Consequences
- Route answers depend on `modules.depth`. A deeper module setting can
  hide more routes.
- Module answers from days closed at an earlier depth are not protected by
  today's module lines. The spec lists this under the known limit.
- A reader of the raw table has to read `name` through `grouping`. The
  schema README states the contract.
