import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export type ProfileId = 'public-site' | 'product' | 'internal-betrvg';
export type IdentitySource = 'user_id' | 'ip_ua';
export type HashKept = 'with_raw_events' | 'until_day_close';
export type TimeResolution = 'hour' | 'day';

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
}

export const PROFILE_IDS: readonly ProfileId[] = [
  'public-site',
  'product',
  'internal-betrvg',
];

type Obj = Record<string, unknown>;

function fail(path: string, expected: string): never {
  throw new Error(`profiles: ${path} must be ${expected}`);
}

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

function profile(v: unknown, id: string): Profile {
  const p = `profiles.${id}`;
  const o = obj(v, p);
  const visitor = obj(o.visitor, `${p}.visitor`);
  const identity = visitor.identity;
  if (!Array.isArray(identity)) fail(`${p}.visitor.identity`, 'a list');
  const country = obj(o.country, `${p}.country`);
  const rollups = obj(o.rollups, `${p}.rollups`);
  const k = obj(o.k, `${p}.k`);
  const log = obj(o.access_log, `${p}.access_log`);
  const rawRetention = o.raw_retention;
  return {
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
  };
}

/** Parses and validates the text of `spec/profiles.yaml`. */
export function parseProfiles(yamlText: string): Record<ProfileId, Profile> {
  const doc: unknown = parse(yamlText);
  const profiles = obj(obj(doc, 'document').profiles, 'profiles');
  const result = {} as Record<ProfileId, Profile>;
  for (const id of PROFILE_IDS) {
    result[id] = profile(profiles[id], id);
  }
  return result;
}

/**
 * Reads `profiles.yaml`. By default it reads the copy inside the package
 * (`<package>/spec/`, made from the repository's `spec/` at build time),
 * which resolves the same from `src/` and from `dist/`.
 */
export function loadProfiles(path?: string): Record<ProfileId, Profile> {
  const file = path ?? new URL('../spec/profiles.yaml', import.meta.url);
  return parseProfiles(readFileSync(file, 'utf8'));
}
