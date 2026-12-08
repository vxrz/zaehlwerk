import type { Profile } from '../profiles.js';
import { moduleMember } from './module.js';
import { compareBytes } from './suppress.js';
import type { Granularity, Metric, Question, RefusalCode } from './types.js';

const METRICS: readonly Metric[] = ['events', 'visitors', 'visitor_days'];
const BASE_DIMENSIONS = [
  'kind',
  'name',
  'route',
  'module',
  'referrer_host',
  'country',
  'device',
] as const;
export const MAX_GROUPED = 4;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A grouping member as stored in `rollup_day.grouping`. */
export type Member =
  | 'country'
  | 'device'
  | 'kind'
  | `module.${number}`
  | 'name'
  | 'referrer_host'
  | `prop.${string}`;

export interface Plan {
  metrics: Metric[];
  /** The question's dimensions, in the order asked. */
  dimensions: string[];
  /** The member each dimension reads, in the same order (`route` reads `name`). */
  columns: Member[];
  granularity: Granularity | undefined;
  /** Inclusive list of UTC days. */
  days: string[];
  /** Sorted members the day-cells group by; joined, the `grouping` key. */
  members: Member[];
  /** Rows outside this scope are not part of the breakdown (`kind` = `view` for routes and modules). */
  scope: Partial<Record<Member, string>>;
  /** Filter values; they pick cells after suppression. */
  filters: Partial<Record<Member, string>>;
}

export class QueryRefusal extends Error {
  readonly code: RefusalCode;
  constructor(code: RefusalCode, detail: string) {
    super(detail);
    this.code = code;
  }
}

const invalid = (detail: string) =>
  new QueryRefusal('invalid_question', detail);
const forbidden = (detail: string) =>
  new QueryRefusal('not_allowed_by_profile', detail);

export interface PlanRules {
  profile: Profile;
  /** Prop keys allow-listed for any event. */
  propKeys: ReadonlySet<string>;
  /** Declared numeric prop keys (`sum:` and `avg:` metrics). */
  numericKeys?: ReadonlySet<string>;
  country: boolean;
  /** Route segments that form a module (`modules.depth`); default 1. */
  moduleDepth?: number;
}

/** The numeric prop a `sum:` or `avg:` metric reads, else undefined. */
export function numericKeyOf(metric: unknown): string | undefined {
  if (typeof metric !== 'string') return undefined;
  const m = /^(?:sum|avg):(.+)$/s.exec(metric);
  return m === null ? undefined : m[1];
}

/** The members a question dimension stands for. */
export function membersOf(dim: string, moduleDepth = 1): Member[] {
  if (dim === 'route') return ['kind', 'name'];
  if (dim === 'module') return ['kind', moduleMember(moduleDepth)];
  return [dim as Member];
}

/** The member a question dimension reads its value from. */
function columnOf(dim: string, moduleDepth: number): Member {
  if (dim === 'route') return 'name';
  if (dim === 'module') return moduleMember(moduleDepth);
  return dim as Member;
}

/** The dimensions a question may use under these rules, in a fixed order. */
export function allowedDimensions(rules: PlanRules): string[] {
  const out = (BASE_DIMENSIONS as readonly string[]).filter((d) => {
    if (d === 'referrer_host') return rules.profile.referrer_host;
    if (d === 'country') return rules.profile.country.allowed && rules.country;
    return true;
  });
  for (const key of [...rules.propKeys].sort()) out.push(`prop.${key}`);
  return out;
}

function checkDimension(dim: unknown, rules: PlanRules): string {
  if (typeof dim !== 'string') throw invalid('a dimension must be a string');
  const prop = /^prop\.(.+)$/.exec(dim);
  if (prop !== null) {
    if (!rules.propKeys.has(prop[1] ?? ''))
      throw forbidden(`${dim} is not an allow-listed prop`);
    return dim;
  }
  if (!(BASE_DIMENSIONS as readonly string[]).includes(dim))
    throw invalid(`unknown dimension ${dim}`);
  if (dim === 'referrer_host' && !rules.profile.referrer_host)
    throw forbidden('the profile keeps no referrer');
  if (dim === 'country' && !(rules.profile.country.allowed && rules.country))
    throw forbidden('country is not collected');
  return dim;
}

function days(from: string, to: string): string[] {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  const real = (t: number, d: string) =>
    !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
  if (!real(start, from) || !real(end, to) || start > end)
    throw invalid('period.from must be a date on or before period.to');
  const out: string[] = [];
  for (let t = start; t <= end; t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Validates a question against the shape rules and the profile. */
export function plan(q: Question, rules: PlanRules): Plan {
  if (typeof q !== 'object' || (q as unknown) === null)
    throw invalid('a question must be an object');
  if (!Array.isArray(q.metrics) || q.metrics.length === 0)
    throw invalid('metrics must be a non-empty list');
  const metrics = [...new Set(q.metrics)];
  for (const m of metrics) {
    const key = numericKeyOf(m);
    if (key !== undefined) {
      if (!rules.profile.numeric_props.allowed)
        throw forbidden('the profile does not allow numeric props');
      if (!(rules.numericKeys ?? new Set()).has(key))
        throw forbidden(`${key} is not a declared numeric prop`);
    } else if (!METRICS.includes(m))
      throw invalid(`unknown metric ${JSON.stringify(m)}`);
  }

  const askedDimensions: unknown = q.dimensions ?? [];
  if (!Array.isArray(askedDimensions))
    throw invalid('dimensions must be a list');
  const dimensions = [...new Set(askedDimensions as unknown[])].map((d) =>
    checkDimension(d, rules),
  );
  if (dimensions.length > 2) throw invalid('at most two dimensions');

  // Checked as unknown: questions arrive from HTTP and other untyped callers.
  const asked: unknown = q.granularity;
  if (asked !== undefined && asked !== 'hour' && asked !== 'day')
    throw invalid('granularity must be hour or day');
  const granularity: Granularity | undefined = asked;
  if (granularity === 'hour') {
    if (
      rules.profile.time_resolution !== 'hour' ||
      !rules.profile.rollups.hour.enabled
    )
      throw forbidden('the profile answers per day at most');
    if (metrics.some((m) => m !== 'events'))
      throw invalid('hour buckets answer events only');
  }

  if (
    typeof q.period !== 'object' ||
    (q.period as unknown) === null ||
    typeof q.period.from !== 'string' ||
    typeof q.period.to !== 'string' ||
    !DAY.test(q.period.from) ||
    !DAY.test(q.period.to)
  )
    throw invalid('period needs from and to as YYYY-MM-DD');
  const dayList = days(q.period.from, q.period.to);
  if (
    metrics.includes('visitors') &&
    granularity !== 'day' &&
    dayList.length > 1
  )
    throw invalid('visitors needs one-day buckets; use visitor_days');

  const scope: Partial<Record<Member, string>> = {};
  const filters: Partial<Record<Member, string>> = {};
  const filter = (m: Member, v: string) => {
    if (filters[m] !== undefined && filters[m] !== v)
      throw invalid(`conflicting filters on ${m}`);
    filters[m] = v;
  };
  const depth = rules.moduleDepth ?? 1;
  const members = new Set<Member>();
  for (const d of dimensions)
    for (const m of membersOf(d, depth)) members.add(m);
  if (dimensions.includes('route') || dimensions.includes('module'))
    scope.kind = 'view';
  const askedFilters: unknown = q.filters ?? {};
  if (
    typeof askedFilters !== 'object' ||
    askedFilters === null ||
    Array.isArray(askedFilters)
  )
    throw invalid('filters must map dimensions to values');
  for (const [dim, values] of Object.entries(askedFilters)) {
    checkDimension(dim, rules);
    if (
      !Array.isArray(values) ||
      values.length !== 1 ||
      typeof values[0] !== 'string'
    )
      throw invalid(`filter ${dim} must hold exactly one value`);
    const value = values[0];
    if (dim === 'route') {
      members.add('kind');
      members.add('name');
      scope.kind = 'view';
      filter('name', value);
    } else if (dim === 'module') {
      members.add('kind');
      members.add(moduleMember(depth));
      scope.kind = 'view';
      filter(moduleMember(depth), value);
    } else {
      members.add(dim as Member);
      filter(dim as Member, value);
    }
  }
  const has = (d: string) =>
    dimensions.includes(d) || Object.hasOwn(askedFilters, d);
  if (has('route') && has('kind'))
    throw invalid('route already means kind = view; ask for one of them');
  if (has('module') && (has('route') || has('name') || has('kind')))
    throw invalid(
      'module already means kind = view and comes from the route; ask for one of them',
    );
  if (members.size > MAX_GROUPED)
    throw invalid(
      `a question may group by at most ${String(MAX_GROUPED)} dimensions`,
    );

  return {
    metrics,
    dimensions,
    columns: dimensions.map((d) => columnOf(d, depth)),
    granularity,
    days: dayList,
    members: [...members].sort(compareBytes),
    scope,
    filters,
  };
}
