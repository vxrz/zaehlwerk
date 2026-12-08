import { readFileSync } from 'node:fs';

export type ProfileId = 'public-site' | 'product' | 'internal-betrvg';
export type IdentitySource = 'user_id' | 'ip_ua';
export type HashKept = 'with_raw_events' | 'until_day_close';
export type TimeResolution = 'hour' | 'day';
/** Whether rows below k are shown without numbers or left out (decision 0007). */
export type SuppressedRows = 'show' | 'hide';

export interface Rollup {
  enabled: boolean;
  retention_months: number;
}

export interface Profile {
  for: string;
  device_storage: 'none';
  visitor: { identity: IdentitySource[]; hash_kept: HashKept };
  referrer_host: boolean;
  utm_source: boolean;
  country: { allowed: boolean; default: boolean };
  time_resolution: TimeResolution;
  raw_retention: number | 'day_close';
  rollups: { hour: Rollup; day: Rollup };
  k: { default: number; min: number };
  per_person_views: boolean;
  access_log: { enabled: boolean; required: boolean; exportable: boolean };
  /** May the host declare event names with no person behind them. */
  events_without_person: { allowed: boolean };
  /**
   * May the host declare numeric props (decision 0017); default false.
   * `max_share_pct`: a value one visitor makes up more of is hidden.
   */
  numeric_props: { allowed: boolean; max_share_pct: number };
  collector: { routes_required: boolean };
  query: { suppressed_rows: SuppressedRows };
}

export const PROFILE_IDS: readonly ProfileId[] = [
  'public-site',
  'product',
  'internal-betrvg',
];

type Obj = Record<string, unknown>;

/** A profile field that is missing, of the wrong type or inconsistent. */
export class ProfileError extends Error {
  readonly path: string;
  readonly expected: string;
  constructor(path: string, expected: string) {
    super(`profiles: ${path} must be ${expected}`);
    this.name = 'ProfileError';
    this.path = path;
    this.expected = expected;
  }
}

/** The default largest share of one visitor in a shown value (0017). */
export const MAX_SHARE_PCT = 50;

function fail(path: string, expected: string): never {
  throw new ProfileError(path, expected);
}

/** Refuses keys a mapping does not know, so a typo cannot pass silently. */
function only(o: Obj, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(o))
    if (!allowed.includes(key)) fail(`${path}.${key}`, 'a known field');
}

/** The fields of a profile, as in spec/profiles.yaml. */
export const PROFILE_FIELDS = [
  'for',
  'device_storage',
  'visitor',
  'referrer_host',
  'utm_source',
  'country',
  'time_resolution',
  'raw_retention',
  'rollups',
  'k',
  'per_person_views',
  'access_log',
  'events_without_person',
  'numeric_props',
  'collector',
  'query',
] as const;

function obj(v: unknown, path: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v))
    fail(path, 'a mapping');
  return v as Obj;
}

function str(v: unknown, path: string): string {
  if (typeof v !== 'string') fail(path, 'a string');
  return v;
}

function bool(v: unknown, path: string): boolean {
  if (typeof v !== 'boolean') fail(path, 'a boolean');
  return v;
}

function int(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0)
    fail(path, 'a non-negative integer');
  return v;
}

function oneOf<T extends string>(
  v: unknown,
  path: string,
  allowed: readonly T[],
): T {
  const found = allowed.find((a) => a === v);
  if (found === undefined) fail(path, `one of ${allowed.join(', ')}`);
  return found;
}

function rollup(v: unknown, path: string): Rollup {
  const o = obj(v, path);
  return {
    enabled: bool(o.enabled, `${path}.enabled`),
    retention_months: int(o.retention_months, `${path}.retention_months`),
  };
}

function profile(v: unknown, p: string): Profile {
  const o = obj(v, p);
  only(o, PROFILE_FIELDS, p);
  const visitor = obj(o.visitor, `${p}.visitor`);
  const identity = visitor.identity;
  if (!Array.isArray(identity)) fail(`${p}.visitor.identity`, 'a list');
  const country = obj(o.country, `${p}.country`);
  const rollups = obj(o.rollups, `${p}.rollups`);
  const k = obj(o.k, `${p}.k`);
  const log = obj(o.access_log, `${p}.access_log`);
  const withoutPerson = obj(
    o.events_without_person,
    `${p}.events_without_person`,
  );
  // Optional, so a profile written before it existed fails closed.
  const numeric =
    o.numeric_props === undefined
      ? { allowed: false, max_share_pct: MAX_SHARE_PCT }
      : obj(o.numeric_props, `${p}.numeric_props`);
  const collector = obj(o.collector, `${p}.collector`);
  const query = obj(o.query, `${p}.query`);
  const rawRetention = o.raw_retention;
  const out: Profile = {
    for: str(o.for, `${p}.for`),
    device_storage: oneOf(o.device_storage, `${p}.device_storage`, ['none']),
    visitor: {
      identity: identity.map((s, i) =>
        oneOf(s, `${p}.visitor.identity[${String(i)}]`, [
          'user_id',
          'ip_ua',
        ] as const),
      ),
      hash_kept: oneOf(visitor.hash_kept, `${p}.visitor.hash_kept`, [
        'with_raw_events',
        'until_day_close',
      ]),
    },
    referrer_host: bool(o.referrer_host, `${p}.referrer_host`),
    utm_source: bool(o.utm_source, `${p}.utm_source`),
    country: {
      allowed: bool(country.allowed, `${p}.country.allowed`),
      default: bool(country.default, `${p}.country.default`),
    },
    time_resolution: oneOf(o.time_resolution, `${p}.time_resolution`, [
      'hour',
      'day',
    ]),
    raw_retention:
      rawRetention === 'day_close'
        ? 'day_close'
        : int(rawRetention, `${p}.raw_retention`),
    rollups: {
      hour: rollup(rollups.hour, `${p}.rollups.hour`),
      day: rollup(rollups.day, `${p}.rollups.day`),
    },
    k: {
      default: int(k.default, `${p}.k.default`),
      min: int(k.min, `${p}.k.min`),
    },
    per_person_views: bool(o.per_person_views, `${p}.per_person_views`),
    access_log: {
      enabled: bool(log.enabled, `${p}.access_log.enabled`),
      required: bool(log.required, `${p}.access_log.required`),
      exportable: bool(log.exportable, `${p}.access_log.exportable`),
    },
    events_without_person: {
      allowed: bool(
        withoutPerson.allowed,
        `${p}.events_without_person.allowed`,
      ),
    },
    numeric_props: {
      allowed: bool(numeric.allowed, `${p}.numeric_props.allowed`),
      max_share_pct: int(
        numeric.max_share_pct,
        `${p}.numeric_props.max_share_pct`,
      ),
    },
    collector: {
      routes_required: bool(
        collector.routes_required,
        `${p}.collector.routes_required`,
      ),
    },
    query: {
      suppressed_rows: oneOf(
        query.suppressed_rows,
        `${p}.query.suppressed_rows`,
        ['show', 'hide'],
      ),
    },
  };
  consistent(out, o, p);
  return out;
}

const NESTED: Record<string, readonly string[]> = {
  visitor: ['identity', 'hash_kept'],
  country: ['allowed', 'default'],
  rollups: ['hour', 'day'],
  k: ['default', 'min'],
  access_log: ['enabled', 'required', 'exportable'],
  events_without_person: ['allowed'],
  numeric_props: ['allowed', 'max_share_pct'],
  collector: ['routes_required'],
  query: ['suppressed_rows'],
};

/**
 * The rules every profile meets, built-in or custom (spec "Custom
 * profiles"): the technical guarantees, and fields that agree.
 */
function consistent(out: Profile, o: Obj, p: string): void {
  for (const [field, keys] of Object.entries(NESTED))
    if (o[field] !== undefined) only(o[field] as Obj, keys, `${p}.${field}`);
  for (const r of ['hour', 'day'] as const)
    only(
      (o.rollups as Obj)[r] as Obj,
      ['enabled', 'retention_months'],
      `${p}.rollups.${r}`,
    );
  if (out.per_person_views)
    fail(`${p}.per_person_views`, 'false: no profile shows one person');
  const ids = out.visitor.identity;
  if (ids.length === 0 || new Set(ids).size !== ids.length)
    fail(`${p}.visitor.identity`, 'a non-empty list without repeats');
  if (out.k.min < 1) fail(`${p}.k.min`, 'at least 1');
  const share = out.numeric_props.max_share_pct;
  if (share < 1 || share > 99)
    fail(`${p}.numeric_props.max_share_pct`, 'from 1 to 99');
  if (out.k.default < out.k.min)
    fail(`${p}.k.default`, `at least k.min (${String(out.k.min)})`);
  if (out.raw_retention !== 'day_close' && out.raw_retention < 1)
    fail(`${p}.raw_retention`, 'at least 1 day, or day_close');
  if (!out.rollups.day.enabled)
    fail(`${p}.rollups.day.enabled`, 'true: answers come from daily figures');
  for (const r of ['hour', 'day'] as const)
    if (out.rollups[r].enabled && out.rollups[r].retention_months < 1)
      fail(`${p}.rollups.${r}.retention_months`, 'at least 1');
  if (out.rollups.hour.enabled && out.time_resolution !== 'hour')
    fail(`${p}.rollups.hour.enabled`, 'false when time_resolution is day');
  // Day close would delete raw events an hourly rollup may not have read.
  if (out.rollups.hour.enabled && out.raw_retention === 'day_close')
    fail(`${p}.rollups.hour.enabled`, 'false when raw_retention is day_close');
  if (out.country.default && !out.country.allowed)
    fail(`${p}.country.default`, 'false when country.allowed is false');
  if (
    (out.access_log.required || out.access_log.exportable) &&
    !out.access_log.enabled
  )
    fail(
      `${p}.access_log.enabled`,
      'true when the log is required or exportable',
    );
}

/** A profile the host defines (spec "Custom profiles"). */
export interface CustomProfile {
  /** Shown in meta, answers and the compliance documents. */
  id: string;
  /** Who the profile is meant for, in the operator's words. */
  for: string;
  /** A built-in profile that fills in every field not given. */
  extends?: ProfileId;
  device_storage?: 'none';
  visitor?: Partial<Profile['visitor']>;
  referrer_host?: boolean;
  utm_source?: boolean;
  country?: Partial<Profile['country']>;
  time_resolution?: TimeResolution;
  raw_retention?: number | 'day_close';
  rollups?: { hour?: Partial<Rollup>; day?: Partial<Rollup> };
  k?: Partial<Profile['k']>;
  per_person_views?: false;
  access_log?: Partial<Profile['access_log']>;
  events_without_person?: Partial<Profile['events_without_person']>;
  numeric_props?: Partial<Profile['numeric_props']>;
  collector?: Partial<Profile['collector']>;
  query?: Partial<Profile['query']>;
}

const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Fills `over` into `base` key by key; lists and values replace. Keys that
 * could reach an object's prototype are refused, naming the field.
 */
function merge(base: unknown, over: unknown, path: string): unknown {
  if (!isObj(over)) return over === undefined ? base : over;
  const from = isObj(base) ? base : {};
  const out: Obj = {};
  for (const key of Object.keys(from)) out[key] = from[key];
  for (const key of Object.keys(over)) {
    if (UNSAFE.has(key)) fail(`${path}.${key}`, 'a known field');
    out[key] = merge(
      Object.hasOwn(from, key) ? from[key] : undefined,
      over[key],
      `${path}.${key}`,
    );
  }
  return out;
}

/**
 * Validates a custom profile under `path` (the setting, `profile`) and
 * resolves it over the profile it extends. Throws `ProfileError` naming
 * the field.
 */
export function customProfile(
  input: unknown,
  builtIn: Record<ProfileId, Profile>,
  path = 'profile',
): { id: string; extends?: ProfileId; profile: Profile } {
  const o = obj(input, path);
  only(o, ['id', 'extends', ...PROFILE_FIELDS], path);
  const id = str(o.id, `${path}.id`);
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id))
    fail(`${path}.id`, 'lowercase letters, digits and -, at most 32');
  if ((PROFILE_IDS as readonly string[]).includes(id))
    fail(`${path}.id`, 'different from the built-in profiles');
  if (
    typeof o.for !== 'string' ||
    o.for.trim() === '' ||
    o.for.length > 120 ||
    /\p{Cc}/u.test(o.for)
  )
    fail(`${path}.for`, 'one line of text, at most 120 characters');
  const ext =
    o.extends === undefined
      ? undefined
      : oneOf(o.extends, `${path}.extends`, PROFILE_IDS);
  const fixed = { device_storage: 'none', per_person_views: false };
  const rest: Obj = { ...o };
  delete rest.id;
  delete rest.extends;
  const merged = merge(
    merge(ext === undefined ? fixed : builtIn[ext], fixed, path),
    rest,
    path,
  );
  const out = profile(merged, path);
  // A custom profile may only make the dominance rule stricter.
  const cap =
    ext === undefined
      ? MAX_SHARE_PCT
      : builtIn[ext].numeric_props.max_share_pct;
  if (out.numeric_props.max_share_pct > cap)
    fail(
      `${path}.numeric_props.max_share_pct`,
      `at most ${String(cap)}: a custom profile may only lower it`,
    );
  return {
    id,
    ...(ext === undefined ? {} : { extends: ext }),
    profile: out,
  };
}

/**
 * Validates the profiles document. `input` is the object parsed from
 * `spec/profiles.json`, or the JSON text of that file. The runtime reads JSON
 * only; `spec/profiles.yaml` is converted to JSON at build time.
 */
export function parseProfiles(input: unknown): Record<ProfileId, Profile> {
  let doc: unknown = input;
  if (typeof input === 'string') {
    try {
      doc = JSON.parse(input);
    } catch (err) {
      const detail = err instanceof Error ? ` (${err.message})` : '';
      fail('document', `valid JSON${detail}`);
    }
  }
  const profiles = obj(obj(doc, 'document').profiles, 'profiles');
  const result = {} as Record<ProfileId, Profile>;
  for (const id of PROFILE_IDS) {
    result[id] = profile(profiles[id], `profiles.${id}`);
  }
  return result;
}

/**
 * Reads and validates `profiles.json`. By default it reads the copy inside
 * the package (`<package>/spec/profiles.json`, generated from the repository's
 * `spec/profiles.yaml` at build time), which resolves the same from `src/`
 * and from `dist/`. A given path must be a JSON file: a `.yaml` or `.yml` path
 * is refused, because the runtime does not parse YAML.
 */
export function loadProfiles(path?: string): Record<ProfileId, Profile> {
  if (path !== undefined && /\.ya?ml$/i.test(path)) {
    throw new Error(
      `profiles: ${path} is YAML; the runtime reads JSON only. Convert it to JSON first (the build writes spec/profiles.json from spec/profiles.yaml).`,
    );
  }
  const file = path ?? new URL('../spec/profiles.json', import.meta.url);
  return parseProfiles(readFileSync(file, 'utf8'));
}
