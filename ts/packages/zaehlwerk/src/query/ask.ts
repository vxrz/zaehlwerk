import type { RollupDims } from '../store/store.js';
import {
  ENTRY_GROUPING,
  SINGLE_PAGE_GROUPING,
  suppressEntries,
} from './entry.js';
import type { EntryDay, EntrySuppression } from './entry.js';
import {
  FUNNEL_GROUPING,
  funnelDefs,
  goalFilters,
  ratio,
  setKey,
  suppressSets,
} from './funnel.js';
import type { FunnelDef, GoalSet } from './funnel.js';
import { QueryRefusal, allowedDimensions, plan } from './plan.js';
import type { Member, Plan, PlanRules } from './plan.js';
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
  const goals = config.goals ?? {};
  const funnels = funnelDefs(goals, config.funnels ?? {});
  const rules = {
    goals: Object.keys(goals).length > 0,
    entryPages: config.entryPages === true,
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
      let answering: () => Promise<Body>;
      let dims: Dims;
      try {
        if (isFunnelQuestion(question)) {
          const f = planFunnel(question, rules, funnels, goals);
          dims = { dimensions: ['step'] };
          answering = () => answerFunnel(f, k, app, config);
        } else if (isEntryQuestion(question)) {
          const e = planEntry(question, rules);
          dims = { dimensions: e.single ? [] : ['entry_route'] };
          answering = () => answerEntry(e, k, app, config);
        } else if (isGoalQuestion(question)) {
          const g = planGoals(question, rules, goals);
          dims = { dimensions: ['goal'] };
          answering = () => answerGoals(g, k, app, config);
        } else {
          const p = plan(question, rules);
          dims = p;
          answering = () =>
            p.granularity === 'hour'
              ? answerHours(p, k, app, config)
              : answerDays(p, k, app, config);
        }
      } catch (e) {
        if (!(e instanceof QueryRefusal)) throw e;
        await record(actor, question, e.code);
        return refusal(e.code, e.message);
      }
      await record(actor, question, 'answered');
      const answer = await answering();
      const rule = config.profile.query.suppressed_rows;
      return {
        profile: profileId,
        suppressed_rows: rule,
        ...(rule === 'hide' ? hideSuppressed(answer, dims) : answer),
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
/** The dimensions an answer's cells carry, in order. */
type Dims = Pick<Plan, 'dimensions'>;

/**
 * `suppressed_rows: hide` (decision 0007): the same suppression, but the
 * fully suppressed rows (`below_k` and `complementary`) are left out, and
 * neither they, their number nor `partial` days can be read from the answer.
 */
function hideSuppressed(body: Body, p: Dims): Body {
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

function byBucketThenValues(a: CellValues, b: CellValues, p: Dims): number {
  return compareMembers(
    [String(a.bucket ?? ''), ...p.dimensions.map((d) => String(a[d] ?? ''))],
    [String(b.bucket ?? ''), ...p.dimensions.map((d) => String(b[d] ?? ''))],
  );
}

function sortBody(body: Body, p: Dims): void {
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

async function answerDays(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<Body> {
  const { cells, hidden } = await dayCells(p, k, app, config);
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
      const visitors = kept.reduce((s, c) => s + (c.visitors ?? 0), 0);
      for (const m of p.metrics)
        row[m] =
          m === 'events' ? kept.reduce((s, c) => s + c.events, 0) : visitors;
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

const invalid = (detail: string) =>
  new QueryRefusal('invalid_question', detail);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function isFunnelQuestion(q: unknown): boolean {
  return isRecord(q) && q.funnel !== undefined;
}

function isGoalQuestion(q: unknown): boolean {
  if (!isRecord(q)) return false;
  return (
    (Array.isArray(q.dimensions) && q.dimensions.includes('goal')) ||
    (isRecord(q.filters) && Object.hasOwn(q.filters, 'goal'))
  );
}

/** The goals a goal question answers, each with its filter question's plan. */
type GoalPlans = { id: string; plan: Plan }[];

type Goals = NonNullable<QueryConfig['goals']>;

/**
 * A goal question (spec "Goals and funnels"): the dimension `goal` or the
 * filter `goal`, and nothing else. Each goal is answered as the filter
 * question it stands for.
 */
function planGoals(q: Question, rules: PlanRules, goals: Goals): GoalPlans {
  const dims: unknown = q.dimensions ?? [];
  const filters: unknown = q.filters ?? {};
  if (!Array.isArray(dims) || !isRecord(filters))
    throw invalid('dimensions must be a list and filters an object');
  if (
    dims.some((d) => d !== 'goal') ||
    Object.keys(filters).some((d) => d !== 'goal')
  )
    throw invalid('a goal question has no other dimension or filter');
  let ids = Object.keys(goals).sort((a, b) => compareMembers([a], [b]));
  if (ids.length === 0) throw invalid('unknown dimension goal');
  if (Object.hasOwn(filters, 'goal')) {
    const v: unknown = filters.goal;
    if (!Array.isArray(v) || v.length !== 1 || typeof v[0] !== 'string')
      throw invalid('filter goal must hold exactly one value');
    const id = v[0];
    if (!Object.hasOwn(goals, id)) throw invalid(`unknown goal ${id}`);
    ids = [id];
  }
  return ids.map((id) => {
    const goal = goals[id];
    if (goal === undefined) throw invalid(`unknown goal ${id}`);
    const inner: Question = {
      metrics: q.metrics,
      filters: goalFilters(goal),
      period: q.period,
    };
    if (q.granularity !== undefined) inner.granularity = q.granularity;
    return { id, plan: plan(inner, rules) };
  });
}

async function answerGoals(
  goals: GoalPlans,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<Body> {
  const body: Body = { k, rows: [], suppressed: [], partial: [] };
  for (const { id, plan: p } of goals) {
    const b =
      p.granularity === 'hour'
        ? await answerHours(p, k, app, config)
        : await answerDays(p, k, app, config);
    for (const row of b.rows) body.rows.push({ goal: id, ...row });
    for (const s of b.suppressed)
      body.suppressed.push({ cell: { goal: id, ...s.cell }, reason: s.reason });
    for (const s of b.partial)
      body.partial.push({ cell: { goal: id, ...s.cell } });
  }
  sortBody(body, { dimensions: ['goal'] });
  return body;
}

interface FunnelPlan {
  funnel: FunnelDef;
  /** Every configured funnel: steps are suppressed across all of them. */
  funnels: readonly FunnelDef[];
  metrics: Plan['metrics'];
  /** One bucket per day with granularity `day`, else one for the period. */
  perDay: boolean;
  days: string[];
  /** Every goal of any funnel, with the plan of its filter question. */
  goals: Map<string, Plan>;
}

const FUNNEL_METRICS: readonly string[] = [
  'visitors',
  'visitor_days',
  'conversion',
];

/**
 * A funnel question: a configured `funnel`, metrics from `visitors`,
 * `visitor_days` and `conversion`, no dimensions or filters, granularity
 * `day` or none.
 */
function planFunnel(
  q: Question,
  rules: PlanRules,
  funnels: readonly FunnelDef[],
  goals: Goals,
): FunnelPlan {
  const funnel = funnels.find((f) => f.id === q.funnel);
  if (funnel === undefined)
    throw invalid(`unknown funnel ${JSON.stringify(q.funnel)}`);
  const dims: unknown = q.dimensions ?? [];
  const filters: unknown = q.filters ?? {};
  if (!Array.isArray(dims) || dims.length > 0)
    throw invalid('a funnel question has no dimensions');
  if (!isRecord(filters) || Object.keys(filters).length > 0)
    throw invalid('a funnel question has no filters');
  if (!Array.isArray(q.metrics) || q.metrics.length === 0)
    throw invalid('metrics must be a non-empty list');
  const metrics = [...new Set(q.metrics)];
  if (metrics.some((m) => !FUNNEL_METRICS.includes(m)))
    throw invalid('a funnel answers visitors, visitor_days and conversion');
  const granularity: unknown = q.granularity;
  if (granularity !== undefined && granularity !== 'day')
    throw invalid('funnels are counted per day');
  // The period, and the one-day rule for visitors, as for any question.
  const counted = metrics.filter((m) => m !== 'conversion');
  const base = plan(
    {
      metrics: counted.length > 0 ? counted : ['visitor_days'],
      period: q.period,
      ...(granularity === 'day' ? { granularity: 'day' as const } : {}),
    },
    rules,
  );
  const goalPlans = new Map<string, Plan>();
  for (const id of funnels.flatMap((f) => f.steps)) {
    if (goalPlans.has(id)) continue;
    const goal = goals[id];
    if (goal === undefined) throw invalid(`unknown goal ${id}`);
    goalPlans.set(
      id,
      plan(
        {
          metrics: ['visitors'],
          filters: goalFilters(goal),
          period: q.period,
          granularity: 'day',
        },
        rules,
      ),
    );
  }
  return {
    funnel,
    funnels,
    metrics,
    perDay: granularity === 'day',
    days: base.days,
    goals: goalPlans,
  };
}

interface GoalState {
  hidden?: SuppressionReason;
  visitors: number;
}

/** Per day, a goal's own day-cell: its suppression reason, its visitors. */
async function goalStates(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<Map<string, GoalState>> {
  const { cells, hidden } = await dayCells(p, k, app, config);
  const select = selector(p);
  const out = new Map<string, GoalState>();
  for (const c of cells) {
    if (select(c.values) === undefined) continue;
    const reason = hidden.get(c);
    out.set(c.day, {
      ...(reason === undefined ? {} : { hidden: reason }),
      visitors: c.visitors ?? 0,
    });
  }
  return out;
}

/**
 * The stored step counts of every funnel (current definitions only):
 * funnel id to day to the visitors of each step.
 */
async function stepCounts(
  f: FunnelPlan,
  app: string,
  config: QueryConfig,
): Promise<Map<string, Map<string, number[]>>> {
  const first = f.days[0] ?? '';
  const last = f.days[f.days.length - 1] ?? first;
  const rows = await config.store.readRollupDay(
    app,
    first,
    last,
    FUNNEL_GROUPING,
  );
  const out = new Map<string, Map<string, number[]>>();
  for (const r of rows) {
    const funnel = f.funnels.find((d) => d.id === r.name);
    if (funnel === undefined) continue;
    let key: unknown;
    try {
      key = JSON.parse(r.props);
    } catch {
      continue;
    }
    if (!isRecord(key) || key.def !== funnel.def) continue;
    const n = funnel.steps.length;
    const step = Number(key.step);
    if (!Number.isInteger(step) || step < 1 || step > n) continue;
    const perDay = out.get(funnel.id) ?? new Map<string, number[]>();
    out.set(funnel.id, perDay);
    const row = perDay.get(r.day) ?? Array.from({ length: n }, () => 0);
    row[step - 1] = r.visitors ?? 0;
    perDay.set(r.day, row);
  }
  return out;
}

/**
 * Suppression of every goal set on each day (spec "Goals and funnels"):
 * the goals' own day-cells and the steps of every funnel, each step being
 * the set of its goal ids and those of the steps before it.
 */
async function hiddenSets(
  f: FunnelPlan,
  counts: Map<string, Map<string, number[]>>,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<Map<string, Map<string, SuppressionReason>>> {
  const ids = [...f.goals.keys()];
  const states = await Promise.all(
    [...f.goals.values()].map((p) => goalStates(p, k, app, config)),
  );
  const days = new Set<string>();
  for (const perDay of counts.values())
    for (const day of perDay.keys()) days.add(day);
  const out = new Map<string, Map<string, SuppressionReason>>();
  for (const day of days) {
    const sets: GoalSet[] = [];
    ids.forEach((id, i) => {
      const g = states[i]?.get(day);
      if (g !== undefined)
        sets.push({
          ids: [id],
          visitors: g.visitors,
          ...(g.hidden === undefined ? {} : { hidden: g.hidden }),
        });
    });
    for (const funnel of f.funnels) {
      const c = counts.get(funnel.id)?.get(day) ?? [];
      c.forEach((visitors, i) => {
        if (visitors > 0)
          sets.push({ ids: funnel.steps.slice(0, i + 1), visitors });
      });
    }
    out.set(day, suppressSets(sets, k));
  }
  return out;
}

/**
 * Answers a funnel question: steps are suppressed per day across all
 * funnels and goals; buckets add up only the days on which a step is
 * shown, so a hidden day never enters a sum.
 */
async function answerFunnel(
  f: FunnelPlan,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<Body> {
  const all = await stepCounts(f, app, config);
  const sets = await hiddenSets(f, all, k, app, config);
  const counts = all.get(f.funnel.id) ?? new Map<string, number[]>();
  const keys = f.funnel.steps.map((_, i) =>
    setKey(f.funnel.steps.slice(0, i + 1)),
  );
  const days = [...counts.keys()].sort();
  const count = (d: string, i: number) => counts.get(d)?.[i] ?? 0;
  const reasonOf = (d: string, i: number) => sets.get(d)?.get(keys[i] ?? '');
  const isHidden = (d: string, i: number) => reasonOf(d, i) !== undefined;

  const body: Body = { k, rows: [], suppressed: [], partial: [] };
  const buckets = f.perDay ? days.map((d) => [d]) : [days];
  for (const inBucket of buckets) {
    const head = inBucket[0];
    if (head === undefined) continue;
    const bucket = f.perDay ? `${head}T00:00:00Z` : undefined;
    f.funnel.steps.forEach((step, i) => {
      const cells = inBucket.filter((d) => count(d, i) > 0);
      if (cells.length === 0) return;
      const cell: Record<string, string> =
        bucket === undefined ? { step } : { bucket, step };
      const row: CellValues = { ...cell };
      const shown = cells.filter((d) => !isHidden(d, i));
      if (shown.length === 0) {
        const reason = cells.some((d) => reasonOf(d, i) === 'below_k')
          ? 'below_k'
          : 'complementary';
        body.suppressed.push({ cell, reason });
        for (const m of f.metrics) row[m] = null;
        body.rows.push(row);
        return;
      }
      if (shown.length < cells.length) body.partial.push({ cell });
      const visitors = shown.reduce((s, d) => s + count(d, i), 0);
      // Over the days on which step 1 is shown and this step is not hidden.
      const both = inBucket.filter(
        (d) => count(d, 0) > 0 && !isHidden(d, 0) && !isHidden(d, i),
      );
      const conversion = ratio(
        both.reduce((s, d) => s + count(d, i), 0),
        both.reduce((s, d) => s + count(d, 0), 0),
      );
      for (const m of f.metrics)
        row[m] = m === 'conversion' ? conversion : visitors;
      body.rows.push(row);
    });
  }
  return body;
}

const ENTRY_METRICS: readonly string[] = ['visitors', 'visitor_days'];
const SINGLE_METRICS: readonly string[] = [
  'single_page_visitors',
  'single_page_share',
];

function isEntryQuestion(q: unknown): boolean {
  if (!isRecord(q)) return false;
  return (
    (Array.isArray(q.dimensions) && q.dimensions.includes('entry_route')) ||
    (Array.isArray(q.metrics) &&
      q.metrics.some((m) => SINGLE_METRICS.includes(m as string)))
  );
}

interface EntryPlan {
  /** A single-page question; else an `entry_route` question. */
  single: boolean;
  metrics: Plan['metrics'];
  /** One bucket per day with granularity `day`, else one for the period. */
  perDay: boolean;
  days: string[];
  /** The `view` cell of `[kind]`, and the `[route]` and `[module]` breakdowns. */
  view: Plan;
  route: Plan;
  module: Plan;
}

/**
 * An entry question (spec "Entry pages and single-page visitors"): the
 * dimension `entry_route` alone, or the single-page metrics alone; no
 * filters; granularity `day` or none.
 */
function planEntry(q: Question, rules: PlanRules): EntryPlan {
  if (!rules.profile.entry_pages.allowed)
    throw new QueryRefusal(
      'not_allowed_by_profile',
      'the profile does not allow entry pages',
    );
  if (rules.entryPages !== true)
    throw invalid('entry pages are not configured');
  const dims: unknown = q.dimensions ?? [];
  const filters: unknown = q.filters ?? {};
  if (!Array.isArray(dims)) throw invalid('dimensions must be a list');
  if (!isRecord(filters) || Object.keys(filters).length > 0)
    throw invalid('an entry question has no filters');
  if (!Array.isArray(q.metrics) || q.metrics.length === 0)
    throw invalid('metrics must be a non-empty list');
  const metrics = [...new Set(q.metrics)];
  const single = dims.length === 0;
  if (single) {
    if (metrics.some((m) => !SINGLE_METRICS.includes(m)))
      throw invalid(
        'single_page_visitors and single_page_share are asked without other metrics',
      );
  } else {
    if (dims.some((d) => d !== 'entry_route'))
      throw invalid('entry_route has no other dimension');
    if (metrics.some((m) => !ENTRY_METRICS.includes(m)))
      throw invalid('entry_route answers visitors and visitor_days');
  }
  const granularity: unknown = q.granularity;
  if (granularity !== undefined && granularity !== 'day')
    throw invalid('entry pages are counted per day');
  const day = granularity === 'day' ? { granularity: 'day' as const } : {};
  // The period, and the one-day rule for visitors, as for any question.
  const base = plan(
    { metrics: single ? ['visitor_days'] : metrics, period: q.period, ...day },
    rules,
  );
  const cells = (d: Partial<Question>) =>
    plan(
      { metrics: ['visitors'], period: q.period, granularity: 'day', ...d },
      rules,
    );
  return {
    single,
    metrics,
    perDay: granularity === 'day',
    days: base.days,
    view: cells({ dimensions: ['kind'] }),
    route: cells({ dimensions: ['route'] }),
    module: cells({ dimensions: ['module'] }),
  };
}

/** Per day, the shown visitors of each cell of a plan, by its values. */
async function shownCells(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<Map<string, Map<string, number>>> {
  const { cells, hidden } = await dayCells(p, k, app, config);
  const select = selector(p);
  const out = new Map<string, Map<string, number>>();
  for (const c of cells) {
    const values = select(c.values);
    if (values === undefined || hidden.has(c)) continue;
    const perDay = out.get(c.day) ?? new Map<string, number>();
    out.set(c.day, perDay);
    perDay.set(values.join(SEP), c.visitors ?? 0);
  }
  return out;
}

interface EntryCounts extends EntryDay {
  hidden: EntrySuppression;
}

/** Each day's entry cells and single-page count, with their suppression. */
async function entryDays(
  e: EntryPlan,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<Map<string, EntryCounts>> {
  const first = e.days[0] ?? '';
  const last = e.days[e.days.length - 1] ?? first;
  const [entryRows, singleRows, views, routes, modules] = await Promise.all([
    config.store.readRollupDay(app, first, last, ENTRY_GROUPING),
    config.store.readRollupDay(app, first, last, SINGLE_PAGE_GROUPING),
    shownCells(e.view, k, app, config),
    shownCells(e.route, k, app, config),
    shownCells(e.module, k, app, config),
  ]);
  const depth = moduleDepthOf(config);
  const days = new Map<
    string,
    { entries: Map<string, number>; single?: number }
  >();
  const dayOf = (d: string) => {
    const got = days.get(d) ?? { entries: new Map<string, number>() };
    days.set(d, got);
    return got;
  };
  for (const r of entryRows)
    if ((r.visitors ?? 0) > 0)
      dayOf(r.day).entries.set(r.name, r.visitors ?? 0);
  for (const r of singleRows) dayOf(r.day).single = r.visitors ?? 0;
  const out = new Map<string, EntryCounts>();
  for (const [day, { entries, single }] of days) {
    const shownRoutes = routes.get(day) ?? new Map<string, number>();
    const shownModules = modules.get(day) ?? new Map<string, number>();
    const routeCells = new Map<string, number>();
    const moduleCells = new Map<string, number>();
    for (const r of entries.keys()) {
      if (r === '') continue;
      const R = shownRoutes.get(r);
      if (R !== undefined) routeCells.set(r, R);
      const M = shownModules.get(moduleOf(r, depth));
      if (M !== undefined) moduleCells.set(r, M);
    }
    const counts: EntryDay = {
      views: views.get(day)?.get('view'),
      entries,
      single,
      routes: routeCells,
      modules: moduleCells,
    };
    out.set(day, { ...counts, hidden: suppressEntries(counts, k) });
  }
  return out;
}

/**
 * Answers an entry or single-page question: cells are suppressed per day;
 * buckets add up only the days on which a cell is shown, and the share
 * divides by the `view` visitors of exactly those days.
 */
async function answerEntry(
  e: EntryPlan,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<Body> {
  const perDay = await entryDays(e, k, app, config);
  const days = [...perDay.keys()].sort();
  const body: Body = { k, rows: [], suppressed: [], partial: [] };
  const add = (
    cell: Record<string, string>,
    cells: string[],
    reasonOf: (d: string) => SuppressionReason | undefined,
    values: (shown: string[]) => CellValues,
  ) => {
    if (cells.length === 0) return;
    const shown = cells.filter((d) => reasonOf(d) === undefined);
    const row: CellValues = { ...cell };
    if (shown.length === 0) {
      const reason = cells.some((d) => reasonOf(d) === 'below_k')
        ? 'below_k'
        : 'complementary';
      body.suppressed.push({ cell, reason });
      for (const m of e.metrics) row[m] = null;
    } else {
      if (shown.length < cells.length) body.partial.push({ cell });
      Object.assign(row, values(shown));
    }
    body.rows.push(row);
  };
  const buckets = e.perDay ? days.map((d) => [d]) : [days];
  for (const inBucket of buckets) {
    const head = inBucket[0];
    if (head === undefined) continue;
    const base: Record<string, string> = e.perDay
      ? { bucket: `${head}T00:00:00Z` }
      : {};
    if (e.single) {
      const S = (d: string) => perDay.get(d)?.single ?? 0;
      add(
        base,
        inBucket.filter((d) => perDay.get(d)?.single !== undefined),
        (d) => perDay.get(d)?.hidden.single,
        (shown) => {
          const visitors = shown.reduce((s, d) => s + S(d), 0);
          // The `view` cell is shown on every day on which S is shown.
          const views = shown.reduce(
            (s, d) => s + (perDay.get(d)?.views ?? 0),
            0,
          );
          const out: CellValues = {};
          for (const m of e.metrics)
            out[m] =
              m === 'single_page_share' ? ratio(visitors, views) : visitors;
          return out;
        },
      );
      continue;
    }
    const routes = new Set<string>();
    for (const d of inBucket)
      for (const r of perDay.get(d)?.entries.keys() ?? []) routes.add(r);
    for (const r of routes) {
      const E = (d: string) => perDay.get(d)?.entries.get(r) ?? 0;
      add(
        { ...base, entry_route: r },
        inBucket.filter((d) => E(d) > 0),
        (d) => perDay.get(d)?.hidden.entries.get(r),
        (shown) => {
          const visitors = shown.reduce((s, d) => s + E(d), 0);
          const out: CellValues = {};
          for (const m of e.metrics) out[m] = visitors;
          return out;
        },
      );
    }
  }
  sortBody(body, { dimensions: e.single ? [] : ['entry_route'] });
  return body;
}
