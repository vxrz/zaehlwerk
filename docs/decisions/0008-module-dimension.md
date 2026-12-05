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
- **`module` is a dimension that stands for `kind` = `view`, like `route`.**
  - It is stored as the member `module.<depth>`, for example `module.1`.
    Its groupings always contain `kind` and never `name`.
  - Its value is stored in the `name` column. The `grouping` string tells
    the two apart (`kind,module.1` and `kind,name`), so the primary key
    stays unique and no migration is needed.
  - A question with `module` together with `route`, `name` or `kind` is
    refused with `invalid_question`. Within one module the route says
    everything the module does.
- **Module lines in route answers.** When day-cells group by `name`,
  names of the same module, with the same other values, form a
  complementary-suppression line. A route hidden in a module therefore
  hides a second route of that module. The module total minus its visible
  routes is then the sum of at least two hidden routes.
- **The value is computed from the route.** Take segments up to the
  depth, and stop at a parameter or wildcard. This is the same rule in day
  close (for stored module cells) and in the query layer (for module lines
  and hour cells).
- **The depth is part of the member.** A question reads only module cells
  of the configured depth. After a change, days closed before have no
  cells at the new depth:
  - grouped by module, they answer as empty;
  - asked by hour, their hours are suppressed (`below_k`, failing closed).
  Otherwise hour cells, computed from routes at the new depth, would be
  checked against day-cells of the old depth, and an hour total minus a
  day answer could give a hidden module.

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
- **Showing modules of the old depth for older days.** A question
  spanning the change would mix depths. Hour answers would compute modules
  at the new depth but check them against day-cells of the old one, which
  can reveal a hidden module.
- **Storing the depth per closed day.** More bookkeeping, and it would
  have to be written in the same transaction as each day, for a setting
  that changes rarely.

## Consequences
- Route answers depend on `modules.depth`. A deeper module setting can
  hide more routes.
- Changing the depth empties module answers for the days closed before.
  This is the same pre-release trade-off as for `kind`-only cells.
- A reader of the raw table has to read `name` through `grouping`. The
  schema README states the contract.
