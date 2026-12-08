import type { RollupDims } from '../store/store.js';
import { QueryRefusal, allowedDimensions, numericKeyOf, plan } from './plan.js';
import type { Member, Plan } from './plan.js';
import { isModuleMember, moduleOf } from './module.js';
import { compareMembers, suppress } from './suppress.js';
import type { Cell } from './suppress.js';
import type {
  AccessEntry,
  Answer,
  CellValues,
  Metric,
  Question,
  Refusal,
  RefusalCode,
  SuppressionReason,
  QueryConfig,
  ValueSuppressionReason,
} from './types.js';

const DAY_MS = 86_400_000;
const SEP = '\u0000';

export interface Query {
  /** The profile's k as applied to every answer. */
  readonly k: number;
  /** The dimensions questions may use, by the same rules `ask` applies. */
  readonly dimensions: readonly string[];
  /**
   * Answers one question for `actor`. The question is logged and handed to
   * `onAccess` first; if either fails, the error propagates and nothing is
   * answered.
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
    numericKeys: new Set(
      Object.values(config.numericProps ?? {}).flatMap((p) => Object.keys(p)),
    ),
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
      await record(actor, question, 'answered');
      const answer =
        p.granularity === 'hour'
          ? await answerHours(p, k, app, config)
          : await answerDays(p, k, app, config);
      const rule = config.profile.query.suppressed_rows;
      return {
        profile: profileId,
        suppressed_rows: rule,
        ...(rule === 'hide' ? hideSuppressed(answer, p) : answer),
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
 */
function hideSuppressed(body: Body, p: Plan): Body {
  const key = (cell: CellValues): string =>
    [cell.bucket, ...p.dimensions.map((d) => cell[d])]
      .map((v) => String(v ?? ''))
      .join(SEP);
  const gone = new Set(body.suppressed.map((s) => key(s.cell)));
  return {
    k: body.k,
    rows: body.rows.filter((r) => !gone.has(key(r))),
    suppressed: [],
    partial: [],
    ...(body.values_suppressed === undefined
      ? {}
      : { values_suppressed: [], values_partial: [] }),
  };
}

interface DayCell extends Cell {
  day: string;
  key: string;
}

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
  // Per cell, metrics stay in the order the question asked them.
  const order = (m: Metric) => p.metrics.indexOf(m);
  for (const list of [body.values_suppressed, body.values_partial])
    list?.sort(
      (a, b) =>
        byBucketThenValues(a.cell, b.cell, p) ||
        order(a.metric) - order(b.metric),
    );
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

/** Day-cells of every grouped member, with their suppression, per day. */
async function dayCells(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<{
  cells: DayCell[];
  hidden: Map<DayCell, SuppressionReason>;
  exempt: Set<DayCell>;
}> {
  const first = p.days[0] ?? '';
  const last = p.days[p.days.length - 1] ?? first;
  const rows = await config.store.readRollupDay(
    app,
    first,
    last,
    p.members.join(','),
  );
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

/** A day-cell's value of one numeric prop (decision 0017). */
interface NumValue {
  total: number | null;
  events: number;
  visitors: number | null;
  top: number | null;
  absTotal: number | null;
  reason?: ValueSuppressionReason;
}

/**
 * The (1, p) dominance rule (decision 0017): one visitor makes up more
 * than `pct` percent of the absolute per-visitor sums. Exact in BigInt.
 */
function dominated(v: NumValue, pct: number): boolean {
  if (v.top === null || v.absTotal === null) return false;
  return BigInt(v.top) * 100n > BigInt(pct) * BigInt(v.absTotal);
}

/** Which reason a value hidden on several days shows; the first wins. */
const VALUE_REASONS: readonly ValueSuppressionReason[] = [
  'below_k',
  'dominated',
  'too_large',
  'complementary',
];

const SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * The values of each asked numeric prop per day-cell, with their own
 * suppression: hidden with the cell, below k by the visitors that carried
 * the key, then complementary along the lines of the cells that hold it.
 */
async function numericValues(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
  day: {
    cells: DayCell[];
    hidden: Map<DayCell, SuppressionReason>;
    exempt: Set<DayCell>;
  },
): Promise<Map<string, Map<DayCell, NumValue>>> {
  const keys = [
    ...new Set(p.metrics.map(numericKeyOf).filter((x) => x !== undefined)),
  ];
  const out = new Map<string, Map<DayCell, NumValue>>();
  if (keys.length === 0) return out;
  const byKey = new Map(day.cells.map((c) => [`${c.day}${SEP}${c.key}`, c]));
  const rows = await config.store.readRollupDayNum(
    app,
    p.days[0] ?? '',
    p.days[p.days.length - 1] ?? '',
    p.members.join(','),
    keys,
  );
  for (const key of keys) out.set(key, new Map());
  const perDay = new Map<string, Map<string, DayCell[]>>();
  for (const r of rows) {
    const values = scoped(r, p);
    const cell =
      values === undefined
        ? undefined
        : byKey.get(`${r.day}${SEP}${values.join(SEP)}`);
    if (cell === undefined) continue;
    out.get(r.key)?.set(cell, {
      total: r.total,
      events: r.events,
      visitors: r.visitors,
      top: r.top,
      absTotal: r.absTotal,
    });
    const days = perDay.get(r.key) ?? new Map<string, DayCell[]>();
    days.set(r.day, [...(days.get(r.day) ?? []), cell]);
    perDay.set(r.key, days);
  }
  const depth = moduleDepthOf(config);
  const share = config.profile.numeric_props.max_share_pct;
  for (const [key, days] of perDay) {
    const vals = out.get(key) ?? new Map<DayCell, NumValue>();
    for (const held of days.values()) {
      const cells = held.map((c) => {
        const v = vals.get(c) as NumValue;
        return { values: c.values, visitors: v.visitors, events: v.events };
      });
      // First reason per value: the cell's own, too few senders, a sum
      // too large to be exact, one visitor over the profile's share.
      const own = new Map<number, ValueSuppressionReason>();
      const free = new Set<number>();
      held.forEach((c, i) => {
        const v = vals.get(c) as NumValue;
        const reason = day.hidden.get(c);
        if (day.exempt.has(c)) free.add(i);
        if (reason !== undefined) own.set(i, reason);
        else if (k > 1 && !free.has(i) && (v.visitors ?? 0) < k)
          own.set(i, 'below_k');
        else if (v.total === null) own.set(i, 'too_large');
        else if (!free.has(i) && dominated(v, share)) own.set(i, 'dominated');
      });
      // Every first reason starts complementary hiding like below_k.
      const initial = new Map<number, SuppressionReason>(
        [...own.keys()].map((i) => [i, 'below_k']),
      );
      const lines = moduleLines(cells, p, depth);
      for (const [i, reason] of suppress(cells, k, initial, lines, free)) {
        const v = vals.get(held[i] as DayCell);
        if (v !== undefined) v.reason = own.get(i) ?? reason;
      }
    }
  }
  return out;
}

/** Fills a shown row's numeric metrics from its shown day-cells. */
function numericRow(
  row: CellValues,
  body: Body,
  cell: Record<string, string>,
  kept: readonly DayCell[],
  metrics: readonly Metric[],
  nums: Map<string, Map<DayCell, NumValue>>,
  hide: boolean,
): void {
  for (const m of metrics) {
    const key = numericKeyOf(m);
    if (key === undefined) continue;
    const vals = nums.get(key);
    const held = kept.flatMap((c) => vals?.get(c) ?? []);
    const shown = held.filter((v) => v.reason === undefined);
    // Exact over the days; a sum above 2^53 - 1 is hidden, not rounded.
    const exact = shown.reduce((s, v) => s + BigInt(v.total ?? 0), 0n);
    const total = Number(exact);
    const events = shown.reduce((s, v) => s + v.events, 0);
    const large = exact > SAFE || exact < -SAFE;
    if (shown.length === 0 || large) {
      row[m] = held.length === 0 && !hide && m.startsWith('sum:') ? 0 : null;
      if (held.length > 0 && !hide)
        body.values_suppressed?.push({
          cell,
          metric: m,
          reason: large
            ? 'too_large'
            : (VALUE_REASONS.find((r) => held.some((v) => v.reason === r)) ??
              'complementary'),
        });
      continue;
    }
    row[m] = m.startsWith('sum:') ? total : total / events;
    if (shown.length < held.length && !hide)
      body.values_partial?.push({ cell, metric: m });
  }
}

async function answerDays(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<Body> {
  const day = await dayCells(p, k, app, config);
  const { cells, hidden } = day;
  const nums = await numericValues(p, k, app, config, day);
  const hide = config.profile.query.suppressed_rows === 'hide';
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
  if (p.metrics.some((m) => numericKeyOf(m) !== undefined)) {
    body.values_suppressed = [];
    body.values_partial = [];
  }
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
      const visitors = kept.reduce((s, c) => s + (c.visitors ?? 0), 0);
      for (const m of p.metrics)
        if (numericKeyOf(m) === undefined)
          row[m] =
            m === 'events' ? kept.reduce((s, c) => s + c.events, 0) : visitors;
      numericRow(row, body, cell, kept, p.metrics, nums, hide);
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
): Promise<Body> {
  const first = Date.parse(`${p.days[0] ?? ''}T00:00:00Z`);
  const end = first + p.days.length * DAY_MS;
  const rows = await config.store.readRollupHour(app, first, end);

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
    const { cells, hidden, exempt } = await dayCells(p, k, app, config);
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
        // A day-cell that is missing (day not closed yet) counts as empty.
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
