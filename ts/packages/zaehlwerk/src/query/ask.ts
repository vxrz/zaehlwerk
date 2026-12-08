import { groupProps, groupingRow } from '../jobs/day-close.js';
import { ROLLUP_GRACE_MS } from '../jobs/keys.js';
import type { Profile } from '../profiles.js';
import type { OpenDayGroup, RollupDayRow, RollupDims } from '../store/store.js';
import { QueryRefusal, allowedDimensions, plan } from './plan.js';
import type { Member, Plan } from './plan.js';
import { isModuleMember, moduleOf } from './module.js';
import { compareMembers, suppress } from './suppress.js';
import type { Cell } from './suppress.js';
import type {
  AccessEntry,
  Answer,
  CellValues,
  Question,
  Refusal,
  RefusalCode,
  SuppressionReason,
  QueryConfig,
} from './types.js';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const SEP = '\u0000';
/** Reads of the day so far retried when day close moved meanwhile. */
const OPEN_DAY_ATTEMPTS = 3;

/**
 * How far the day so far is read (decision 0013): raw events before the
 * start of the bucket of the profile's time resolution that `now` minus the
 * rollup grace falls in. Two answers differ by whole hours at most, the
 * hours answered are those the hourly rollup closes, and under
 * `time_resolution: day` today is not answered before it has ended.
 */
export function dayThrough(now: number, profile: Profile): number {
  const unit = profile.time_resolution === 'hour' ? HOUR_MS : DAY_MS;
  return Math.floor((now - ROLLUP_GRACE_MS) / unit) * unit;
}

/**
 * Thrown by `ask` when day close kept moving while a question read the days
 * not closed yet; asking again answers it (decision 0013).
 */
export class QueryBusy extends Error {
  readonly retryable = true;
  constructor() {
    super('day close is running; ask again');
    this.name = 'QueryBusy';
  }
}

export interface Query {
  /** The profile's k as applied to every answer. */
  readonly k: number;
  /** The dimensions questions may use, by the same rules `ask` applies. */
  readonly dimensions: readonly string[];
  /**
   * Answers one question for `actor`. The question is logged and handed to
   * `onAccess` before any answer is returned; if either fails, the error
   * propagates and nothing is answered. A question that cannot be answered
   * now (`QueryBusy`) is logged with the outcome `unavailable`.
   */
  ask(actor: string, question: Question): Promise<Answer | Refusal>;
  /**
   * Records a read of the access log itself (`action` `access_log`) the same
   * way as a question: written to the log when it is on, handed to `onAccess`.
   */
  logRead(
    actor: string,
    shape: unknown,
    outcome?: AccessEntry['outcome'],
  ): Promise<void>;
}

/** Creates the one query function every consumer goes through. */
export function createQuery(config: QueryConfig): Query {
  const { profile, profileId, app, store } = config;
  const k = config.k ?? profile.k.default;
  if (!Number.isInteger(k) || k < profile.k.min)
    throw new Error(
      `k must be an integer of at least ${String(profile.k.min)} for ${profileId}`,
    );
  const accessLog = config.accessLog ?? profile.access_log.enabled;
  if (!accessLog && profile.access_log.required)
    throw new Error(`${profileId} requires the access log`);
  const rules = {
    moduleDepth: config.modules?.depth ?? 1,
    profile,
    propKeys: new Set(Object.values(config.props ?? {}).flat()),
    country:
      profile.country.allowed && (config.country ?? profile.country.default),
  };
  const now = config.now ?? Date.now;

  async function record(
    actor: string,
    question: unknown,
    outcome: AccessEntry['outcome'],
    action: AccessEntry['action'] = 'stats',
  ): Promise<void> {
    const shape = shapeOf(question);
    const entry: AccessEntry = {
      at: now(),
      app,
      actor,
      action,
      question: shape,
      outcome,
    };
    if (accessLog)
      await store.insertAccess({
        at: entry.at,
        app,
        actor,
        action: entry.action,
        question: JSON.stringify(shape),
        outcome,
      });
    await config.onAccess?.(entry);
  }

  return {
    k,
    dimensions: allowedDimensions(rules),
    logRead: (actor, shape, outcome = 'answered') =>
      record(actor, shape, outcome, 'access_log'),
    async ask(actor, question) {
      if (typeof actor !== 'string' || actor === '')
        throw new TypeError('actor must be a non-empty string');
      let p: Plan;
      try {
        p = plan(question, rules);
      } catch (e) {
        if (!(e instanceof QueryRefusal)) throw e;
        await record(actor, question, e.code);
        return refusal(e.code, e.message);
      }
      const at = now();
      const through = dayThrough(at, profile);
      let answer: Body;
      try {
        answer =
          p.granularity === 'hour'
            ? await answerHours(p, k, app, config, through)
            : await answerDays(p, k, app, config, through);
      } catch (e) {
        // Not answered: the audit record must not say it was.
        if (e instanceof QueryBusy)
          await record(actor, question, 'unavailable');
        throw e;
      }
      await record(actor, question, 'answered');
      const rule = config.profile.query.suppressed_rows;
      const counting = iso(through).slice(0, 10);
      const last = p.days[p.days.length - 1] ?? '';
      return {
        profile: profileId,
        suppressed_rows: rule,
        ...(rule === 'hide' ? hideSuppressed(answer, p) : answer),
        ...(last >= counting
          ? { partial_day: { day: counting, through: iso(through) } }
          : {}),
      };
    },
  };
}

function refusal(error: RefusalCode, detail: string): Refusal {
  return { error, detail };
}

/** A JSON-safe copy of the question as asked, or null. */
function shapeOf(question: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(question ?? null)) as unknown;
  } catch {
    return null;
  }
}

type Body = Omit<Answer, 'profile' | 'suppressed_rows'>;

/**
 * `suppressed_rows: hide` (decision 0007): the same suppression, but the
 * fully suppressed rows (`below_k` and `complementary`) are left out, and
 * neither they, their number nor `partial` days can be read from the answer.
 * Rows whose visitors are withheld for the day so far (`partial_day`) stay,
 * with `null` visitors; the answer's `partial_day` says why.
 */
function hideSuppressed(body: Body, p: Plan): Body {
  const key = (cell: CellValues): string =>
    [cell.bucket, ...p.dimensions.map((d) => cell[d])]
      .map((v) => String(v ?? ''))
      .join(SEP);
  const gone = new Set(
    body.suppressed
      .filter((s) => s.reason !== 'partial_day')
      .map((s) => key(s.cell)),
  );
  return {
    k: body.k,
    rows: body.rows.filter((r) => !gone.has(key(r))),
    suppressed: [],
    partial: [],
  };
}

interface DayCell extends Cell {
  day: string;
  key: string;
  /** Read from raw events of a day not ended at `through`: still grows. */
  growing?: boolean;
}

/** A day row; `growing` when it counts a day not ended at `through`. */
type DayRow = RollupDayRow & { growing?: boolean };

/**
 * Reads a member's value from a rollup row; `''` when absent. Day rows
 * store a `module.<depth>` member in `name` (decision 0008); hour rows
 * have the route, so `moduleDepth` is given for them and the module is
 * computed at that depth.
 */
function valueOf(
  row: RollupDims,
  member: Member,
  props: () => unknown,
  moduleDepth?: number,
): string {
  if (isModuleMember(member))
    return moduleDepth === undefined
      ? row.name
      : row.kind === 'view'
        ? moduleOf(row.name, moduleDepth)
        : '';
  if (!member.startsWith('prop.')) return row[member as keyof RollupDims];
  const obj = props();
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return '';
  const key = member.slice('prop.'.length);
  if (!Object.hasOwn(obj, key)) return '';
  const v = (obj as Record<string, unknown>)[key];
  if (v === null || v === undefined) return '';
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/**
 * The row's values for every grouped member (in `p.members` order), or
 * undefined when the row is outside the question's scope (`kind` = `view`
 * for routes). Filters are not applied here: they pick cells only after
 * suppression, so a filter can never reveal a cell the breakdown hides.
 */
function scoped(
  row: RollupDims,
  p: Plan,
  moduleDepth?: number,
): string[] | undefined {
  let parsed: unknown;
  let done = false;
  const props = () => {
    if (!done) {
      done = true;
      try {
        parsed = row.props === '' ? undefined : JSON.parse(row.props);
      } catch {
        parsed = undefined;
      }
    }
    return parsed;
  };
  for (const [m, v] of Object.entries(p.scope) as [Member, string][])
    if (valueOf(row, m, props, moduleDepth) !== v) return undefined;
  return p.members.map((m) => valueOf(row, m, props, moduleDepth));
}

/**
 * Module lines (spec "Day-cells"): when cells group by `name`, the names
 * of one module that share every other value form a line.
 */
function moduleLines(
  cells: readonly Cell[],
  p: Plan,
  depth: number,
): number[][] {
  const at = p.members.indexOf('name');
  if (at < 0) return [];
  const byModule = new Map<string, number[]>();
  cells.forEach((c, i) => {
    const name = c.values[at] ?? '';
    if (name === '') return;
    const key = c.values
      .map((v, j) => (j === at ? moduleOf(name, depth) : v))
      .join(SEP);
    byModule.set(key, [...(byModule.get(key) ?? []), i]);
  });
  return [...byModule.values()].filter((line) => line.length > 1);
}

/** Picks the question's values from member values if the filters match. */
function selector(
  p: Plan,
): (values: readonly string[]) => string[] | undefined {
  const at = (m: Member) => p.members.indexOf(m);
  const filters = (Object.entries(p.filters) as [Member, string][]).map(
    ([m, v]) => [at(m), v] as const,
  );
  const dims = p.columns.map((m) => at(m));
  return (values) => {
    for (const [i, v] of filters) if (values[i] !== v) return undefined;
    return dims.map((i) => values[i] ?? '');
  };
}

function cellOf(p: Plan, values: readonly string[], bucket?: string) {
  const cell: Record<string, string> = {};
  p.dimensions.forEach((d, i) => (cell[d] = values[i] ?? ''));
  if (bucket !== undefined) cell.bucket = bucket;
  return cell;
}

function moduleDepthOf(config: QueryConfig): number {
  return config.modules?.depth ?? 1;
}

function iso(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

function byBucketThenValues(a: CellValues, b: CellValues, p: Plan): number {
  return compareMembers(
    [String(a.bucket ?? ''), ...p.dimensions.map((d) => String(a[d] ?? ''))],
    [String(b.bucket ?? ''), ...p.dimensions.map((d) => String(b[d] ?? ''))],
  );
}

function sortBody(body: Body, p: Plan): void {
  body.rows.sort((a, b) => byBucketThenValues(a, b, p));
  body.suppressed.sort((a, b) => byBucketThenValues(a.cell, b.cell, p));
  body.partial.sort((a, b) => byBucketThenValues(a.cell, b.cell, p));
}

/**
 * Whether a day-cell has no person behind it (spec "Day-cells"): it groups
 * by `name`, its name is in `eventsWithoutPerson`, and it counts no visitor.
 */
function withoutPerson(p: Plan, config: QueryConfig): (c: DayCell) => boolean {
  const at = p.members.indexOf('name');
  const names = new Set(config.eventsWithoutPerson ?? []);
  if (at < 0 || names.size === 0) return () => false;
  return (c) => names.has(c.values[at] ?? '') && (c.visitors ?? 0) === 0;
}

/**
 * The question's grouping on days not closed yet, built from their raw
 * events exactly as day close will build it (decision 0013): same members,
 * same values, exact distinct visitors.
 */
function openDayRows(
  groups: readonly OpenDayGroup[],
  p: Plan,
  config: QueryConfig,
  through: number,
): DayRow[] {
  const hashed = config.profile.visitor.identity.length > 0;
  const depth = moduleDepthOf(config);
  const cells = new Map<string, { row: RollupDayRow; visitors: Set<string> }>();
  for (const g of groups) {
    const r = groupingRow(g, p.members, groupProps(g.props), depth);
    if (r === undefined) continue;
    const key = JSON.stringify([
      g.day,
      r.kind,
      r.name,
      r.props,
      r.referrer_host,
      r.country,
      r.device,
    ]);
    let cell = cells.get(key);
    if (cell === undefined) {
      cell = {
        row: {
          day: g.day,
          kind: r.kind,
          name: r.name,
          props: r.props,
          referrer_host: r.referrer_host,
          country: r.country,
          device: r.device,
          events: 0,
          visitors: null,
        },
        visitors: new Set(),
      };
      cells.set(key, cell);
    }
    cell.row.events += g.events;
    if (g.visitor !== null) cell.visitors.add(g.visitor);
  }
  return [...cells.values()].map((c) => ({
    ...c.row,
    visitors: hashed ? c.visitors.size : null,
    growing: Date.parse(`${c.row.day}T00:00:00Z`) + DAY_MS > through,
  }));
}

/**
 * The day rows of the question's grouping: closed days from `rollup_day`,
 * the days after the last closed one from their raw events read through
 * `through`. If day close moves while reading, the read is repeated, so a
 * day is never counted twice or lost to a purge. When it keeps moving, the
 * rollups are read once more: if day close has by then closed every day
 * the question needs, they answer it; otherwise `QueryBusy` is thrown, so
 * no day is left out silently.
 */
async function dayRows(
  p: Plan,
  app: string,
  config: QueryConfig,
  through: number,
): Promise<DayRow[]> {
  const first = p.days[0] ?? '';
  const last = p.days[p.days.length - 1] ?? first;
  const start = (day: string) => Date.parse(`${day}T00:00:00Z`);
  const { store } = config;
  for (let attempt = 1; ; attempt++) {
    const closed = await store.lastClosedDay();
    const rows = await store.readRollupDay(
      app,
      first,
      last,
      p.members.join(','),
    );
    const from = Math.max(
      start(first),
      closed === undefined ? -Infinity : start(closed) + DAY_MS,
    );
    const to = Math.min(start(last) + DAY_MS, through);
    if (from >= to) return rows;
    const open = await store.readOpenDays(app, from, to);
    if ((await store.lastClosedDay()) === closed)
      return [...rows, ...openDayRows(open, p, config, through)];
    if (attempt >= OPEN_DAY_ATTEMPTS) break;
  }
  const closed = await store.lastClosedDay();
  const rows = await store.readRollupDay(app, first, last, p.members.join(','));
  const from = Math.max(
    start(first),
    closed === undefined ? -Infinity : start(closed) + DAY_MS,
  );
  if (from >= Math.min(start(last) + DAY_MS, through)) return rows;
  throw new QueryBusy();
}

/** Day-cells of every grouped member, with their suppression, per day. */
async function dayCells(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
  through: number,
): Promise<{
  cells: DayCell[];
  hidden: Map<DayCell, SuppressionReason>;
  exempt: Set<DayCell>;
}> {
  const rows = await dayRows(p, app, config, through);
  const perDay = new Map<string, DayCell[]>();
  for (const r of rows) {
    const values = scoped(r, p);
    if (values === undefined) continue;
    const cell: DayCell = {
      day: r.day,
      key: values.join(SEP),
      values,
      visitors: r.visitors,
      events: r.events,
      growing: r.growing === true,
    };
    perDay.set(r.day, [...(perDay.get(r.day) ?? []), cell]);
  }
  const hidden = new Map<DayCell, SuppressionReason>();
  const exempt = new Set<DayCell>();
  const depth = moduleDepthOf(config);
  const noPerson = withoutPerson(p, config);
  for (const cells of perDay.values()) {
    const free = new Set<number>();
    cells.forEach((c, i) => {
      if (noPerson(c)) {
        free.add(i);
        exempt.add(c);
      }
    });
    for (const [i, reason] of suppress(
      cells,
      k,
      undefined,
      moduleLines(cells, p, depth),
      free,
    )) {
      const c = cells[i];
      if (c !== undefined) hidden.set(c, reason);
    }
  }
  return { cells: [...perDay.values()].flat(), hidden, exempt };
}

async function answerDays(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
  through: number,
): Promise<Body> {
  const { cells, hidden } = await dayCells(p, k, app, config, through);
  // The day still being counted answers `events` only: visitors of two
  // answers an hour apart would differ by the new distinct visitors of that
  // hour, which no hour cell shows (decision 0013).
  const select = selector(p);
  const perDayBucket = p.granularity === 'day';
  const groups = new Map<string, { values: string[]; cells: DayCell[] }>();
  for (const c of cells) {
    const values = select(c.values);
    if (values === undefined) continue;
    const g = `${perDayBucket ? c.day : ''}${SEP}${values.join(SEP)}`;
    const group = groups.get(g) ?? { values, cells: [] };
    group.cells.push(c);
    groups.set(g, group);
  }
  const body: Body = { k, rows: [], suppressed: [], partial: [] };
  for (const { values, cells: group } of groups.values()) {
    const head = group[0];
    if (head === undefined) continue;
    const bucket = perDayBucket ? `${head.day}T00:00:00Z` : undefined;
    const cell = cellOf(p, values, bucket);
    const kept = group.filter((c) => !hidden.has(c));
    const row: CellValues = { ...cell };
    if (kept.length === 0) {
      const reason = group.some((c) => hidden.get(c) === 'below_k')
        ? 'below_k'
        : 'complementary';
      body.suppressed.push({ cell, reason });
      for (const m of p.metrics) row[m] = null;
    } else {
      if (kept.length < group.length) body.partial.push({ cell });
      const growing = kept.some((c) => c.growing === true);
      const visitors = growing
        ? null
        : kept.reduce((s, c) => s + (c.visitors ?? 0), 0);
      for (const m of p.metrics)
        row[m] =
          m === 'events' ? kept.reduce((s, c) => s + c.events, 0) : visitors;
      if (growing && p.metrics.some((m) => m !== 'events'))
        body.suppressed.push({ cell, reason: 'partial_day' });
    }
    body.rows.push(row);
  }
  sortBody(body, p);
  return body;
}

async function answerHours(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
  through: number,
): Promise<Body> {
  const first = Date.parse(`${p.days[0] ?? ''}T00:00:00Z`);
  // Hours at or after `through` are not covered by the day so far.
  const end = Math.min(first + p.days.length * DAY_MS, through);
  const rows =
    end > first ? await config.store.readRollupHour(app, first, end) : [];

  // Sum the hourly rows into hour cells of every grouped member.
  const perHour = new Map<number, Map<string, DayCell>>();
  const depth = moduleDepthOf(config);
  for (const r of rows) {
    const values = scoped(r, p, depth);
    if (values === undefined) continue;
    const key = values.join(SEP);
    const hour = perHour.get(r.bucket) ?? new Map<string, DayCell>();
    perHour.set(r.bucket, hour);
    const c = hour.get(key);
    if (c === undefined)
      hour.set(key, {
        day: iso(r.bucket).slice(0, 10),
        key,
        values,
        visitors: null,
        events: r.events,
      });
    else c.events += r.events;
  }

  const suppressing = k > 1;
  const dayReason = new Map<string, SuppressionReason | null>();
  const dayExempt = new Set<string>();
  if (suppressing) {
    const { cells, hidden, exempt } = await dayCells(
      p,
      k,
      app,
      config,
      through,
    );
    for (const c of cells) {
      dayReason.set(`${c.day}${SEP}${c.key}`, hidden.get(c) ?? null);
      if (exempt.has(c)) dayExempt.add(`${c.day}${SEP}${c.key}`);
    }
  }

  const select = selector(p);
  const body: Body = { k, rows: [], suppressed: [], partial: [] };
  for (const [bucket, hour] of perHour) {
    const cells = [...hour.values()];
    let hidden = new Map<number, SuppressionReason>();
    if (suppressing) {
      const initial = new Map<number, SuppressionReason>();
      const free = new Set<number>();
      cells.forEach((c, i) => {
        // A day not closed yet has its day-cell so far (decision 0013); a
        // day-cell that is still missing fails closed.
        const reason = dayReason.get(`${c.day}${SEP}${c.key}`);
        if (reason !== null) initial.set(i, reason ?? 'below_k');
        if (dayExempt.has(`${c.day}${SEP}${c.key}`)) free.add(i);
      });
      hidden = suppress(cells, k, initial, moduleLines(cells, p, depth), free);
    }
    cells.forEach((c, i) => {
      const values = select(c.values);
      if (values === undefined) return;
      const cell = cellOf(p, values, iso(bucket));
      const reason = hidden.get(i);
      if (reason !== undefined) body.suppressed.push({ cell, reason });
      body.rows.push({
        ...cell,
        events: reason === undefined ? c.events : null,
      });
    });
  }
  sortBody(body, p);
  return body;
}
