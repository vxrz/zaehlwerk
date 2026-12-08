import type { AsyncExecutor, SyncExecutor } from '../db/types.js';
import type { Dialect } from '../store/migrations.js';
import type {
  JobsDriver,
  RetentionOverrides,
  ZwWarning,
} from '../jobs/index.js';
import {
  PROFILE_IDS,
  ProfileError,
  customProfile,
  loadProfiles,
} from '../profiles.js';
import type { CustomProfile, Profile, ProfileId } from '../profiles.js';
import type { Goal } from '../query/funnel.js';
import type { AccessEntry } from '../query/types.js';
import { COLLECT_MAX_BODY_LIMIT } from './collect.js';
import type { HandlerContext } from './http.js';

/** Request headers as a `Headers` object or a Node-style record. */
export type HeadersLike =
  | { get(name: string): string | null }
  | Record<string, string | string[] | undefined>;

/** What the core needs to know about the request behind an event. */
export interface RequestContext {
  headers?: HeadersLike;
  /** The address of the connection (the socket's remote address). */
  remoteAddress?: string;
  /** The framework's own request object, handed to `identify`. */
  request?: unknown;
}

/** A finished server request, as an adapter passes it to `record()`. */
export interface RecordInput extends RequestContext {
  method: string;
  /** The matched route template with `:name` parameters, or null. */
  route: string | null;
  status: number;
  /** The response's `Content-Type`. */
  contentType?: string | null;
  /** When the request happened, integer ms UTC; default now. */
  at?: number;
}

export type Action = 'view' | 'admin' | 'audit';

export interface CollectorConfig {
  /** Known route templates, or a predicate; required under internal-betrvg. */
  routes?: readonly string[] | ((route: string) => boolean);
  /** Origins allowed besides the same origin (CORS). */
  origins?: readonly string[];
  /** Largest body in bytes; default 1024. */
  bodyLimit?: number;
  /** Requests per client IP and minute within one process; default 60. */
  rateLimit?: number;
  /**
   * A host-provided key (a session or tenant, never the user id) for the rate
   * limit, so clients behind one address do not share a bucket. In memory
   * only; undefined or empty means the address alone.
   */
  rateLimitKey?: (
    request: unknown,
    ctx: HandlerContext,
  ) => string | null | undefined | Promise<string | null | undefined>;
  /** Requests per address and minute when `rateLimitKey` is used; default 10 x `rateLimit`. */
  rateLimitPerAddress?: number;
}

/** The languages of the dashboard's texts (`dashboard.locale`). */
export type DashboardLocale = 'de' | 'en' | 'fr' | 'es' | 'it' | 'nl';
export const DASHBOARD_LOCALES: readonly DashboardLocale[] = [
  'de',
  'en',
  'fr',
  'es',
  'it',
  'nl',
];

/** The host's database: a driver object or a custom executor. */
export type DatabaseInput =
  | { prepare: unknown; exec: unknown }
  | { query: unknown }
  | { sync: SyncExecutor; dialect?: Dialect }
  | { async: AsyncExecutor; dialect?: Dialect };

export interface ZaehlwerkConfig {
  /** A built-in profile, or a profile the host defines. */
  profile: ProfileId | CustomProfile;
  database: DatabaseInput;
  app?: string;
  tablePrefix?: string;
  basePath?: string;
  maxPeriodDays?: number;
  k?: number;
  retention?: RetentionOverrides;
  props?: Record<string, readonly string[]>;
  events?: readonly string[];
  /**
   * Event names no person causes (scheduled runs, webhooks): recorded
   * without a visitor and counted without the minimum of k.
   */
  eventsWithoutPerson?: readonly string[];
  modules?: { depth: number };
  /** Goal id to `{ event, prop? }` or `{ route }` (decision 0015). */
  goals?: Record<string, Goal>;
  /** Funnel id to 2 to 6 goal ids, linked within one UTC day. */
  funnels?: Record<string, readonly string[]>;
  /** Count entry pages and single-page visitors at day close (decision 0016). */
  entryPages?: boolean;
  routes?: { exclude?: readonly (string | RegExp)[] };
  views?: 'html' | 'all' | 'none' | ((request: RecordInput) => boolean);
  bots?: 'exclude' | 'separate';
  identify?: (
    request: unknown,
  ) => string | null | undefined | Promise<string | null | undefined>;
  country?: (ip: string) => string | null | undefined;
  trustProxy?: false | number | readonly string[];
  collector?: boolean | CollectorConfig;
  jobs?: 'auto' | 'manual' | JobsDriver;
  authorize?: (request: unknown, action: Action) => boolean | Promise<boolean>;
  accessLog?: boolean;
  onAccess?: (entry: AccessEntry) => void | Promise<void>;
  onWarning?: (warning: ZwWarning) => void;
  /** The clock, integer ms UTC; for demo and test instances. */
  now?: () => number;
  dashboard?: {
    title?: string;
    locale?: DashboardLocale;
    theme?: Record<string, string>;
  };
}

/**
 * Every setting, in the order of the spec's configuration table
 * (`spec/SPEC.md`, "SDK integration"); a test keeps the two in step.
 */
export const CONFIG_SETTINGS = [
  'profile',
  'database',
  'app',
  'tablePrefix',
  'basePath',
  'maxPeriodDays',
  'k',
  'retention',
  'props',
  'events',
  'eventsWithoutPerson',
  'modules',
  'goals',
  'funnels',
  'entryPages',
  'routes',
  'views',
  'bots',
  'identify',
  'country',
  'trustProxy',
  'collector',
  'jobs',
  'authorize',
  'accessLog',
  'onAccess',
  'onWarning',
  'now',
  'dashboard',
] as const satisfies readonly (keyof ZaehlwerkConfig)[];

/** Startup refused: `setting` names the offending setting. */
export class ZaehlwerkConfigError extends Error {
  readonly code = 'invalid_config';
  readonly setting: string;
  constructor(setting: string, detail: string) {
    super(`zaehlwerk: invalid configuration: ${setting}: ${detail}`);
    this.name = 'ZaehlwerkConfigError';
    this.setting = setting;
  }
}

/** A built-in id, or a custom profile resolved over the one it extends. */
function resolveProfile(input: unknown): {
  id: string;
  profile: Profile;
  custom?: { extends?: ProfileId };
} {
  const builtIn = loadProfiles();
  if (
    typeof input === 'string' ||
    typeof input !== 'object' ||
    input === null
  ) {
    if (!(PROFILE_IDS as readonly unknown[]).includes(input))
      throw new ZaehlwerkConfigError(
        'profile',
        `must be one of ${PROFILE_IDS.join(', ')}, or a custom profile`,
      );
    const id = input as ProfileId;
    return { id, profile: builtIn[id] };
  }
  try {
    const c = customProfile(input, builtIn);
    return {
      id: c.id,
      profile: c.profile,
      custom: c.extends === undefined ? {} : { extends: c.extends },
    };
  } catch (err) {
    if (err instanceof ProfileError)
      throw new ZaehlwerkConfigError(err.path, `must be ${err.expected}`);
    throw err;
  }
}

const DIALECTS: readonly unknown[] = ['sqlite', 'postgres'];

/**
 * `dialect` belongs to a custom executor (`{ sync }` or `{ async }`); a
 * driver object is recognised by its shape and has no dialect to choose.
 */
function checkDialect(database: unknown): void {
  const db = database as Record<string, unknown>;
  if (typeof db !== 'object' || !('dialect' in db) || db.dialect === undefined)
    return;
  if (!('sync' in db) && !('async' in db))
    throw new ZaehlwerkConfigError(
      'database',
      'dialect can only be given with a custom executor ({ sync } or { async })',
    );
  if (!DIALECTS.includes(db.dialect))
    throw new ZaehlwerkConfigError(
      'database',
      "dialect must be 'sqlite' or 'postgres'",
    );
}

/** The configuration with every default applied. */
export interface ResolvedConfig {
  /** The built-in id, or the custom profile's own id. */
  profileId: string;
  /** For a custom profile: `true`, and the built-in profile it extends. */
  custom?: { extends?: ProfileId };
  profile: Profile;
  database: DatabaseInput;
  app: string;
  tablePrefix: string;
  basePath: string;
  maxPeriodDays: number;
  k: number;
  retention: RetentionOverrides;
  props: Record<string, string[]>;
  /** Known event names, including `eventsWithoutPerson`. */
  events: string[];
  eventsWithoutPerson: string[];
  modules: { depth: number };
  goals: Record<string, Goal>;
  funnels: Record<string, string[]>;
  entryPages: boolean;
  exclude: (string | RegExp)[];
  views: NonNullable<ZaehlwerkConfig['views']>;
  identify: ZaehlwerkConfig['identify'];
  country: ZaehlwerkConfig['country'];
  trustProxy: false | number | string[];
  collector: false | CollectorConfig;
  jobs: 'auto' | 'manual' | JobsDriver;
  authorize: NonNullable<ZaehlwerkConfig['authorize']>;
  accessLog: boolean;
  onAccess: ZaehlwerkConfig['onAccess'];
  onWarning: (warning: ZwWarning) => void;
  /** The host's clock, or undefined for the system clock. */
  now: ZaehlwerkConfig['now'];
  dashboard: NonNullable<ZaehlwerkConfig['dashboard']>;
}

type Raw = Record<string, unknown>;

/** `dashboard.theme`: `--zw-*` names and values that cannot leave a declaration. */
const THEME_KEY = /^--zw-[a-z0-9-]+$/;
// eslint-disable-next-line no-control-regex
const THEME_VALUE = /^(?!.*\/\*)[^;{}<>\\"'\u0000-\u001f]{1,200}$/;

const isObject = (v: unknown): v is Raw =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isFn = (v: unknown): v is (...args: never[]) => unknown =>
  typeof v === 'function';
const nonEmpty = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0;

/** Goal and funnel ids: shown in answers and the compliance documents. */
const GOAL_ID = /^[a-z][a-z0-9_-]{0,31}$/;
/** Each goal and funnel step is checked against every other each day. */
const MAX_GOALS = 50;
const MAX_FUNNELS = 20;

function goalsOf(
  v: unknown,
  props: Record<string, string[]>,
  events: readonly string[],
): Record<string, Goal> {
  const out: Record<string, Goal> = {};
  if (v === undefined) return out;
  if (!isObject(v))
    throw new ZaehlwerkConfigError('goals', 'must map goal ids to goals');
  if (Object.keys(v).length > MAX_GOALS)
    throw new ZaehlwerkConfigError(
      'goals',
      `at most ${String(MAX_GOALS)} goals`,
    );
  for (const [id, g] of Object.entries(v)) {
    const at = `goals.${id}`;
    if (!GOAL_ID.test(id))
      throw new ZaehlwerkConfigError(
        at,
        'the id must be lowercase letters, digits, _ and -, at most 32, starting with a letter',
      );
    if (!isObject(g))
      throw new ZaehlwerkConfigError(
        at,
        'must be { event, prop? } or { route }',
      );
    const keys = Object.keys(g).sort().join(',');
    if (keys === 'route') {
      if (typeof g.route !== 'string' || !g.route.startsWith('/'))
        throw new ZaehlwerkConfigError(`${at}.route`, 'must start with /');
      out[id] = { route: g.route };
      continue;
    }
    if (keys !== 'event' && keys !== 'event,prop')
      throw new ZaehlwerkConfigError(
        at,
        'must be { event, prop? } or { route }',
      );
    const event = g.event;
    if (!nonEmpty(event) || event.startsWith('/'))
      throw new ZaehlwerkConfigError(
        `${at}.event`,
        'must be an event name; a route is { route }',
      );
    if (!events.includes(event) && !Object.hasOwn(props, event))
      throw new ZaehlwerkConfigError(
        `${at}.event`,
        `${event} is not a known event: list it in events, props or eventsWithoutPerson`,
      );
    if (g.prop === undefined) {
      out[id] = { event };
      continue;
    }
    const prop = isObject(g.prop) ? Object.entries(g.prop) : [];
    const [key, value] = prop[0] ?? [];
    if (prop.length !== 1 || key === undefined)
      throw new ZaehlwerkConfigError(`${at}.prop`, 'must hold exactly one key');
    if (!(props[event] ?? []).includes(key))
      throw new ZaehlwerkConfigError(
        `${at}.prop`,
        `${key} is not allow-listed for ${event} in props`,
      );
    if (!nonEmpty(value) || value.length > 200)
      throw new ZaehlwerkConfigError(
        `${at}.prop`,
        'the value must be a non-empty string of at most 200 characters',
      );
    out[id] = { event, prop: { [key]: value } };
  }
  return out;
}

function funnelsOf(
  v: unknown,
  goals: Record<string, Goal>,
  ctx: {
    id: string;
    profile: Profile;
    k: number;
    withoutPerson: string[];
    identified: boolean;
  },
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (v === undefined) return out;
  if (!isObject(v))
    throw new ZaehlwerkConfigError(
      'funnels',
      'must map funnel ids to goal ids',
    );
  if (Object.keys(v).length === 0) return out;
  const { allowed, min_k } = ctx.profile.funnels;
  if (!allowed)
    throw new ZaehlwerkConfigError(
      'funnels',
      `${ctx.id} does not allow funnels`,
    );
  if (ctx.k < min_k)
    throw new ZaehlwerkConfigError(
      'funnels',
      `need k of at least ${String(min_k)} under ${ctx.id}`,
    );
  if (!ctx.identified)
    throw new ZaehlwerkConfigError(
      'funnels',
      `${ctx.id} hashes only user ids, so without identify no visitor hash links the steps`,
    );
  if (Object.keys(v).length > MAX_FUNNELS)
    throw new ZaehlwerkConfigError(
      'funnels',
      `at most ${String(MAX_FUNNELS)} funnels`,
    );
  for (const [id, steps] of Object.entries(v)) {
    const at = `funnels.${id}`;
    if (!GOAL_ID.test(id))
      throw new ZaehlwerkConfigError(
        at,
        'the id must be lowercase letters, digits, _ and -, at most 32, starting with a letter',
      );
    if (
      !Array.isArray(steps) ||
      steps.length < 2 ||
      steps.length > 6 ||
      new Set(steps).size !== steps.length
    )
      throw new ZaehlwerkConfigError(at, 'must list 2 to 6 distinct goal ids');
    for (const step of steps as unknown[]) {
      if (typeof step !== 'string' || !Object.hasOwn(goals, step))
        throw new ZaehlwerkConfigError(at, `${String(step)} is not a goal`);
      const goal = goals[step];
      if (
        goal !== undefined &&
        'event' in goal &&
        ctx.withoutPerson.includes(goal.event)
      )
        throw new ZaehlwerkConfigError(
          at,
          `${step} is an event without a person, which no hash links`,
        );
    }
    out[id] = [...(steps as string[])];
  }
  return out;
}

function entryPagesOf(
  v: unknown,
  ctx: { id: string; profile: Profile; k: number; identified: boolean },
): boolean {
  if (v === undefined || v === false) return false;
  if (v !== true)
    throw new ZaehlwerkConfigError('entryPages', 'must be true or false');
  const { allowed, min_k } = ctx.profile.entry_pages;
  if (!allowed)
    throw new ZaehlwerkConfigError(
      'entryPages',
      `${ctx.id} does not allow entry pages`,
    );
  if (ctx.k < min_k)
    throw new ZaehlwerkConfigError(
      'entryPages',
      `need k of at least ${String(min_k)} under ${ctx.id}`,
    );
  if (!ctx.identified)
    throw new ZaehlwerkConfigError(
      'entryPages',
      `${ctx.id} hashes only user ids, so without identify no visitor hash links the views`,
    );
  // All views of a day share one bucket: no entry page can be told apart.
  if (ctx.profile.time_resolution !== 'hour')
    throw new ZaehlwerkConfigError(
      'entryPages',
      `${ctx.id} stores times per day, so no view comes first`,
    );
  return true;
}

function stringList(v: unknown, setting: string): string[] {
  if (!Array.isArray(v) || !v.every(nonEmpty))
    throw new ZaehlwerkConfigError(
      setting,
      'must be a list of non-empty strings',
    );
  return [...v];
}

function oneOf<T extends string>(
  v: unknown,
  setting: string,
  allowed: readonly T[],
  fallback: T,
): T {
  if (v === undefined) return fallback;
  if (!(allowed as readonly unknown[]).includes(v))
    throw new ZaehlwerkConfigError(
      setting,
      `must be one of ${allowed.map((a) => `'${a}'`).join(', ')}`,
    );
  return v as T;
}

function driverOf(v: object): JobsDriver {
  if (typeof (v as { bind?: unknown }).bind !== 'function')
    throw new ZaehlwerkConfigError(
      'jobs',
      "must be 'auto', 'manual' or a jobs driver such as laufzettel(lz)",
    );
  return v as JobsDriver;
}

function months(v: unknown, max: number, setting: string): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0)
    throw new ZaehlwerkConfigError(setting, 'must be a non-negative integer');
  if (v > max)
    throw new ZaehlwerkConfigError(
      setting,
      `is ${String(v)} but the profile allows at most ${String(max)}; it can only be shortened`,
    );
  return v;
}

function retention(v: unknown, profile: Profile): RetentionOverrides {
  if (v === undefined) return {};
  if (!isObject(v))
    throw new ZaehlwerkConfigError('retention', 'must be an object');
  for (const key of Object.keys(v))
    if (!['rollupHourMonths', 'rollupDayMonths', 'rawDays'].includes(key))
      throw new ZaehlwerkConfigError(`retention.${key}`, 'is not a setting');
  const out: RetentionOverrides = {};
  const hour = months(
    v.rollupHourMonths,
    profile.rollups.hour.retention_months,
    'retention.rollupHourMonths',
  );
  if (hour !== undefined) out.rollupHourMonths = hour;
  const day = months(
    v.rollupDayMonths,
    profile.rollups.day.retention_months,
    'retention.rollupDayMonths',
  );
  if (day !== undefined) out.rollupDayMonths = day;
  if (v.rawDays !== undefined) {
    if (profile.raw_retention === 'day_close')
      throw new ZaehlwerkConfigError(
        'retention.rawDays',
        'the profile keeps raw events only until day close',
      );
    const raw = months(v.rawDays, profile.raw_retention, 'retention.rawDays');
    if (raw !== undefined) out.rawDays = raw;
  }
  return out;
}

function basePath(v: unknown): string {
  if (v === undefined) return '/zw';
  if (
    typeof v !== 'string' ||
    !/^\/[A-Za-z0-9._~\-/]*$/.test(v) ||
    v.includes('//')
  )
    throw new ZaehlwerkConfigError(
      'basePath',
      'must be a path such as /zw (letters, digits, . _ ~ - and /)',
    );
  const trimmed = v.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

function trustProxy(v: unknown): false | number | string[] {
  if (v === undefined || v === false) return false;
  if (typeof v === 'number') {
    if (!Number.isInteger(v) || v < 1 || v > 16)
      throw new ZaehlwerkConfigError(
        'trustProxy',
        'a hop count must be 1 to 16',
      );
    return v;
  }
  if (Array.isArray(v)) return stringList(v, 'trustProxy');
  throw new ZaehlwerkConfigError(
    'trustProxy',
    'must be false, a hop count or a list of proxy addresses',
  );
}

function collector(v: unknown, profile: Profile): false | CollectorConfig {
  if (v === undefined || v === false) return false;
  const c: Raw = v === true ? {} : isObject(v) ? v : {};
  if (v !== true && !isObject(v))
    throw new ZaehlwerkConfigError(
      'collector',
      'must be true, false or an object',
    );
  for (const key of Object.keys(c))
    if (
      ![
        'routes',
        'origins',
        'bodyLimit',
        'rateLimit',
        'rateLimitKey',
        'rateLimitPerAddress',
      ].includes(key)
    )
      throw new ZaehlwerkConfigError(`collector.${key}`, 'is not a setting');
  const out: CollectorConfig = {};
  if (c.routes !== undefined) {
    out.routes = isFn(c.routes)
      ? (c.routes as (route: string) => boolean)
      : stringList(c.routes, 'collector.routes');
  }
  if (profile.collector.routes_required && out.routes === undefined)
    throw new ZaehlwerkConfigError(
      'collector',
      'this profile accepts the collector only with collector.routes, the allow-list of routes',
    );
  if (c.origins !== undefined)
    out.origins = stringList(c.origins, 'collector.origins');
  for (const key of [
    'bodyLimit',
    'rateLimit',
    'rateLimitPerAddress',
  ] as const) {
    const n = c[key];
    if (n === undefined) continue;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1)
      throw new ZaehlwerkConfigError(
        `collector.${key}`,
        'must be a positive integer',
      );
    out[key] = n;
  }
  if (c.rateLimitKey !== undefined) {
    if (!isFn(c.rateLimitKey))
      throw new ZaehlwerkConfigError(
        'collector.rateLimitKey',
        'must be a function',
      );
    out.rateLimitKey = c.rateLimitKey as CollectorConfig['rateLimitKey'];
  }
  if (out.bodyLimit !== undefined && out.bodyLimit > COLLECT_MAX_BODY_LIMIT)
    throw new ZaehlwerkConfigError(
      'collector.bodyLimit',
      `must be at most ${String(COLLECT_MAX_BODY_LIMIT)}`,
    );
  return out;
}

/**
 * Validates the host's configuration against the spec's table and the
 * profile. Throws `ZaehlwerkConfigError` naming the first bad setting.
 */
export function resolveConfig(input: unknown): ResolvedConfig {
  if (!isObject(input))
    throw new ZaehlwerkConfigError('config', 'must be an object');
  for (const key of Object.keys(input))
    if (!(CONFIG_SETTINGS as readonly string[]).includes(key))
      throw new ZaehlwerkConfigError(key, 'is not a setting');

  const { id, profile, custom } = resolveProfile(input.profile);

  if (input.database === undefined || input.database === null)
    throw new ZaehlwerkConfigError('database', 'is required');
  checkDialect(input.database);

  const app = input.app ?? 'default';
  if (!nonEmpty(app) || app.length > 64)
    throw new ZaehlwerkConfigError(
      'app',
      'must be a string of 1 to 64 characters',
    );

  const tablePrefix = input.tablePrefix ?? 'zw_';
  if (typeof tablePrefix !== 'string' || !/^[a-z0-9_]{1,16}$/.test(tablePrefix))
    throw new ZaehlwerkConfigError('tablePrefix', 'must match [a-z0-9_]{1,16}');

  const k = input.k ?? profile.k.default;
  if (typeof k !== 'number' || !Number.isInteger(k) || k < profile.k.min)
    throw new ZaehlwerkConfigError(
      'k',
      `must be an integer of at least ${String(profile.k.min)} under ${id}`,
    );

  const maxPeriodDays = input.maxPeriodDays ?? 366;
  if (
    typeof maxPeriodDays !== 'number' ||
    !Number.isInteger(maxPeriodDays) ||
    maxPeriodDays < 1
  )
    throw new ZaehlwerkConfigError(
      'maxPeriodDays',
      'must be a positive integer',
    );

  const props: Record<string, string[]> = {};
  if (input.props !== undefined) {
    if (!isObject(input.props))
      throw new ZaehlwerkConfigError(
        'props',
        'must map event names to lists of keys',
      );
    for (const [name, keys] of Object.entries(input.props)) {
      if (name === '')
        throw new ZaehlwerkConfigError('props', 'an event name is empty');
      props[name] = stringList(keys, `props.${name}`);
    }
  }
  const known =
    input.events === undefined ? [] : stringList(input.events, 'events');
  const withoutPerson =
    input.eventsWithoutPerson === undefined
      ? []
      : stringList(input.eventsWithoutPerson, 'eventsWithoutPerson');
  if (withoutPerson.length > 0 && !profile.events_without_person.allowed)
    throw new ZaehlwerkConfigError(
      'eventsWithoutPerson',
      `${id} does not allow events without a person`,
    );
  if (withoutPerson.some((n) => n.startsWith('/')))
    throw new ZaehlwerkConfigError(
      'eventsWithoutPerson',
      'a name starting with / is a route, and a view always has a person',
    );
  const events = [...new Set([...known, ...withoutPerson])];

  let modules = { depth: 1 };
  if (input.modules !== undefined) {
    const d = isObject(input.modules) ? input.modules.depth : undefined;
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > 8)
      throw new ZaehlwerkConfigError(
        'modules.depth',
        'must be an integer from 1 to 8',
      );
    modules = { depth: d };
  }

  const goals = goalsOf(input.goals, props, events);
  // As in the compliance description: user_id counts only with identify.
  const identified = profile.visitor.identity.some(
    (s) => s !== 'user_id' || input.identify !== undefined,
  );
  const funnels = funnelsOf(input.funnels, goals, {
    id,
    profile,
    k,
    withoutPerson,
    identified,
  });
  const entryPages = entryPagesOf(input.entryPages, {
    id,
    profile,
    k,
    identified,
  });

  let exclude: (string | RegExp)[] = [];
  if (input.routes !== undefined) {
    if (!isObject(input.routes))
      throw new ZaehlwerkConfigError(
        'routes',
        'must be an object such as { exclude: [...] }',
      );
    for (const key of Object.keys(input.routes))
      if (key !== 'exclude')
        throw new ZaehlwerkConfigError(`routes.${key}`, 'is not a setting');
    const ex = input.routes.exclude ?? [];
    if (
      !Array.isArray(ex) ||
      !ex.every((p) => nonEmpty(p) || p instanceof RegExp)
    )
      throw new ZaehlwerkConfigError(
        'routes.exclude',
        'must be a list of templates, prefixes ending in * or regular expressions',
      );
    exclude = [...ex];
  }

  const views = isFn(input.views)
    ? (input.views as (r: RecordInput) => boolean)
    : oneOf(input.views, 'views', ['html', 'all', 'none'], 'html');
  const bots = oneOf(input.bots, 'bots', ['exclude', 'separate'], 'exclude');
  if (bots === 'separate')
    throw new ZaehlwerkConfigError('bots', "'separate' is not available yet");

  if (input.identify !== undefined) {
    if (!isFn(input.identify))
      throw new ZaehlwerkConfigError(
        'identify',
        'must be a function (request) => userId',
      );
    if (!profile.visitor.identity.includes('user_id'))
      throw new ZaehlwerkConfigError('identify', `${id} uses no user ids`);
  }
  if (input.country !== undefined) {
    if (!isFn(input.country))
      throw new ZaehlwerkConfigError(
        'country',
        'must be a lookup function (ip) => country code',
      );
    if (!profile.country.allowed)
      throw new ZaehlwerkConfigError('country', `${id} keeps no country`);
  }

  const jobs =
    typeof input.jobs === 'object' && input.jobs !== null
      ? driverOf(input.jobs)
      : oneOf(input.jobs, 'jobs', ['auto', 'manual'], 'auto');

  if (input.authorize !== undefined && !isFn(input.authorize))
    throw new ZaehlwerkConfigError(
      'authorize',
      'must be a function (request, action) => boolean',
    );

  const accessLog = input.accessLog ?? profile.access_log.enabled;
  if (typeof accessLog !== 'boolean')
    throw new ZaehlwerkConfigError('accessLog', 'must be true or false');
  if (!accessLog && profile.access_log.required)
    throw new ZaehlwerkConfigError(
      'accessLog',
      `${id} requires the access log`,
    );
  for (const key of ['onAccess', 'onWarning', 'now'] as const)
    if (input[key] !== undefined && !isFn(input[key]))
      throw new ZaehlwerkConfigError(key, 'must be a function');

  let dashboard: ResolvedConfig['dashboard'] = {};
  if (input.dashboard !== undefined) {
    if (!isObject(input.dashboard))
      throw new ZaehlwerkConfigError('dashboard', 'must be an object');
    for (const key of Object.keys(input.dashboard))
      if (!['title', 'locale', 'theme'].includes(key))
        throw new ZaehlwerkConfigError(`dashboard.${key}`, 'is not a setting');
    oneOf(input.dashboard.locale, 'dashboard.locale', DASHBOARD_LOCALES, 'en');
    const { title, theme } = input.dashboard;
    if (
      title !== undefined &&
      (typeof title !== 'string' || title.trim() === '' || title.length > 200)
    )
      throw new ZaehlwerkConfigError(
        'dashboard.title',
        'must be a non-empty string of at most 200 characters',
      );
    if (theme !== undefined) {
      if (!isObject(theme))
        throw new ZaehlwerkConfigError('dashboard.theme', 'must be an object');
      for (const [key, value] of Object.entries(theme)) {
        if (!THEME_KEY.test(key))
          throw new ZaehlwerkConfigError(
            `dashboard.theme.${key}`,
            'is not a --zw- custom property name',
          );
        if (typeof value !== 'string' || !THEME_VALUE.test(value))
          throw new ZaehlwerkConfigError(
            `dashboard.theme.${key}`,
            'must be a CSS value of at most 200 characters without ; { } < > \\ /* quotes or control characters',
          );
      }
    }
    dashboard = input.dashboard;
  }

  return {
    profileId: id,
    ...(custom === undefined ? {} : { custom }),
    profile,
    database: input.database as DatabaseInput,
    app,
    tablePrefix,
    basePath: basePath(input.basePath),
    maxPeriodDays,
    k,
    retention: retention(input.retention, profile),
    props,
    events,
    eventsWithoutPerson: [...new Set(withoutPerson)],
    modules,
    goals,
    funnels,
    entryPages,
    exclude,
    views,
    identify: input.identify as ZaehlwerkConfig['identify'],
    country: input.country as ZaehlwerkConfig['country'],
    trustProxy: trustProxy(input.trustProxy),
    collector: collector(input.collector, profile),
    jobs,
    authorize:
      (input.authorize as ResolvedConfig['authorize'] | undefined) ??
      (() => false),
    accessLog,
    onAccess: input.onAccess as ZaehlwerkConfig['onAccess'],
    onWarning:
      (input.onWarning as ResolvedConfig['onWarning'] | undefined) ??
      ((w) => {
        console.warn(w.message);
      }),
    now: input.now as ZaehlwerkConfig['now'],
    dashboard,
  };
}
