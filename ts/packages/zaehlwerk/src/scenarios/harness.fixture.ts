/**
 * Runs the conformance scenarios of `spec/scenarios` (format: its README and
 * `scenario.schema.json`) through the public API of `createZaehlwerk`:
 * `record` for views, `track`, `handler` for the collector and the meta
 * endpoint, `runJobs`, `ask`, and a second instance for `configure`.
 *
 * Not built: the `.fixture.ts` suffix keeps `vitest` out of the package.
 */
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { parse } from 'yaml';
import { vi } from 'vitest';
import { ZaehlwerkConfigError } from '../core/config.js';
import type { RequestContext, ZaehlwerkConfig } from '../core/config.js';
import { createZaehlwerk } from '../core/zaehlwerk.js';
import type { Zaehlwerk } from '../core/zaehlwerk.js';
import { loadProfiles } from '../profiles.js';
import type { ProfileId } from '../profiles.js';
import type { Answer, Question, Refusal } from '../query/types.js';

type Row = Record<string, unknown>;

export interface Scenario {
  id: string;
  title: string;
  profiles: ProfileId[];
  config?: {
    app?: string;
    k?: number;
    jobs?: 'auto' | 'manual';
    views?: 'html' | 'all' | 'none';
    collector?: { routes?: string[]; origins?: string[] };
    props?: Record<string, string[]>;
  };
  defaults?: { ip?: string; user_agent?: string };
  steps: Step[];
}

/** Each step has one action key; identity fields sit beside it. */
export interface Step {
  at?: string;
  ip?: string;
  user_agent?: string;
  user_id?: string;
  as_users?: { prefix: string; count: number };
  view?: {
    path: string;
    route: string | null;
    method?: string;
    status?: number;
    referrer?: string;
    content_type?: string;
    prefetch?: boolean;
  };
  track?: { name: string; props?: Record<string, unknown> };
  collect?: { route: string; referrer?: string; origin?: string };
  run?: 'rollup' | 'day-close' | 'retention';
  query?: { actor: string; question: Question };
  scan?: { forbid: string[] };
  configure?: Record<string, unknown>;
  expect?: Expect;
}

export interface Expect {
  tables?: Record<string, Row[]>;
  warnings?: string[];
  meta?: Record<string, unknown>;
  /** Of a query: the answer; of a `configure` step: unused. */
  answer?: {
    profile?: string;
    k?: number;
    rows?: Row[];
    suppressed?: { cell: Row; reason: string }[];
    partial?: { cell: Row }[];
  };
  /** A query refusal code, or the `invalid_config` code of `configure`. */
  error?: string;
  setting?: string;
  started?: true;
  /** A collector beacon's drop reason. */
  rejected?: string;
}

/** A scenario database: the host's handle plus the prefix Zählwerk uses. */
export interface ScenarioDb {
  database: ZaehlwerkConfig['database'];
  prefix: string;
  all(sql: string): Promise<Row[]>;
  /** Full names of every table that starts with the prefix. */
  tables(): Promise<string[]>;
  drop(): Promise<void>;
}

export interface ScenarioBackend {
  name: string;
  open(): Promise<ScenarioDb>;
}

/** A scenario failure names the file, profile, backend and step. */
export class ScenarioFailure extends Error {}

const ORIGIN = 'https://app.example';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const DEFAULT_START = '2026-12-01T00:00:00Z';

let pool: pg.Pool | undefined;

/** Closes the PostgreSQL pool the backends share; call from `afterAll`. */
export async function closeScenarioPool(): Promise<void> {
  await pool?.end();
  pool = undefined;
}

/**
 * SQLite in memory (prefix `zw_`), and PostgreSQL when `ZW_TEST_PG_URL` is
 * set, with a random table prefix per database that is dropped afterwards.
 */
export function scenarioBackends(): ScenarioBackend[] {
  const url = process.env.ZW_TEST_PG_URL;
  const backends: ScenarioBackend[] = [
    {
      name: 'sqlite',
      open: () => {
        const database = new DatabaseSync(':memory:');
        return Promise.resolve({
          database,
          prefix: 'zw_',
          all: (sql) => Promise.resolve(database.prepare(sql).all() as Row[]),
          tables: () =>
            Promise.resolve(
              (
                database
                  .prepare(
                    "SELECT name FROM sqlite_master WHERE type = 'table'",
                  )
                  .all() as Row[]
              ).map((r) => String(r.name)),
            ),
          drop: () => Promise.resolve(),
        });
      },
    },
    {
      name: 'postgres',
      open: () => {
        if (url === undefined)
          return Promise.reject(new Error('ZW_TEST_PG_URL is not set'));
        pool ??= new pg.Pool({ connectionString: url });
        const p = pool;
        const prefix = `h${randomBytes(6).toString('hex')}_`;
        const all = async (sql: string) => (await p.query(sql)).rows as Row[];
        const tables = async () =>
          (
            await all(
              `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()`,
            )
          )
            .map((r) => String(r.name))
            .filter((n) => n.startsWith(prefix));
        return Promise.resolve({
          database: p,
          prefix,
          all,
          tables,
          drop: async () => {
            for (const t of await tables()) {
              await p.query(`DROP TABLE IF EXISTS ${t}`);
            }
          },
        });
      },
    },
  ];
  return backends;
}

/** Parses a scenario file and checks the keys the runner relies on. */
export function loadScenario(text: string): Scenario {
  const s = parse(text) as Scenario;
  if (typeof s.id !== 'string' || !Array.isArray(s.steps))
    throw new ScenarioFailure('scenario needs an id and steps');
  if (!Array.isArray(s.profiles) || s.profiles.length === 0)
    throw new ScenarioFailure(`${s.id}: profiles is empty`);
  return s;
}

/** Canonical JSON with sorted keys, for exact comparison. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Row;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Multiset equality: the canonical forms, sorted. */
const multiset = (xs: unknown[]) => xs.map(canon).sort();

/** Physical table name for a logical `zw_<name>`. */
function physical(logical: string, prefix: string): string {
  if (!/^zw_[a-z_]+$/.test(logical))
    throw new ScenarioFailure(`${logical} is not a Zählwerk table name`);
  return `${prefix}${logical.slice(3)}`;
}

/** One cell as text, for the forbidden-value scan. */
function asText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (Buffer.isBuffer(v)) return v.toString('utf8');
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  return typeof v === 'bigint' ||
    typeof v === 'number' ||
    typeof v === 'boolean'
    ? String(v)
    : JSON.stringify(v);
}

/**
 * Whether a stored value equals the expected one. Times are integer ms in
 * storage and ISO strings in files; JSON columns are compared as values.
 */
function same(e: unknown, a: unknown): boolean {
  if (e === null) return a === null || a === undefined;
  if (typeof e === 'number')
    return (
      (typeof a === 'number' ||
        typeof a === 'bigint' ||
        typeof a === 'string') &&
      Number(a) === e &&
      String(a).trim() !== ''
    );
  if (typeof e === 'boolean') return a === e || a === (e ? 1 : 0);
  if (typeof e === 'string') {
    if (ISO.test(e)) {
      // PostgreSQL returns bigint columns as strings, so "1796115600000" is ms too.
      if (typeof a === 'number' || (typeof a === 'string' && /^\d+$/.test(a)))
        return Number(a) === Date.parse(e);
      return (
        typeof a === 'string' && (a === e || Date.parse(a) === Date.parse(e))
      );
    }
    return a === e;
  }
  let value = a;
  if (typeof a === 'string') {
    try {
      value = JSON.parse(a);
    } catch {
      return false;
    }
  }
  return canon(value) === canon(e);
}

/**
 * Extends `bind` with one stored row matched against one expected row, or
 * returns undefined. A `~name` placeholder matches any non-null value; one
 * name always means one value, and one value never serves two names.
 */
function bindRow(
  e: Row,
  a: Row,
  bind: Map<string, unknown>,
): Map<string, unknown> | undefined {
  const next = new Map(bind);
  for (const [col, ev] of Object.entries(e)) {
    const av = a[col];
    if (typeof ev === 'string' && ev.startsWith('~')) {
      if (av === null || av === undefined) return undefined;
      const seen = next.get(ev);
      if (seen !== undefined) {
        if (canon(seen) !== canon(av)) return undefined;
        continue;
      }
      for (const v of next.values())
        if (canon(v) === canon(av)) return undefined;
      next.set(ev, av);
    } else if (!same(ev, av)) {
      return undefined;
    }
  }
  return next;
}

/** One-to-one matching by backtracking; placeholders bind consistently. */
function matchRows(want: Row[], have: Row[]): boolean {
  const used = have.map(() => false);
  const solve = (i: number, bind: Map<string, unknown>): boolean => {
    if (i === want.length) return true;
    for (let j = 0; j < have.length; j++) {
      if (used[j]) continue;
      const next = bindRow(want[i] ?? {}, have[j] ?? {}, bind);
      if (next === undefined) continue;
      used[j] = true;
      if (solve(i + 1, next)) return true;
      used[j] = false;
    }
    return false;
  };
  return solve(0, new Map());
}

/** The clock's start: the first `at` of the file, or a fixed default. */
export function firstAt(s: Scenario): string {
  return s.steps.find((st) => st.at !== undefined)?.at ?? DEFAULT_START;
}

/** Waits until background work (started by a request or a job) is done. */
async function settle(db: ScenarioDb): Promise<void> {
  let quiet = 0;
  let last = '';
  for (let round = 0; quiet < 3 && round < 500; round++) {
    await new Promise<void>((done) => setTimeout(done, 2));
    const dump: Record<string, Row[]> = {};
    for (const t of await db.tables())
      dump[t] = await db.all(`SELECT * FROM ${t}`);
    const snap = JSON.stringify(dump);
    const held = (dump[`${db.prefix}meta`] ?? []).some(
      (r) => String(r.name).startsWith('lease/') && r.expires_at != null,
    );
    quiet = snap === last && !held ? quiet + 1 : 0;
    last = snap;
  }
}

/** Identity of one request: as_users expands into one per user. */
interface Who {
  userId?: string;
  ip?: string;
  ua?: string;
}

function whoes(st: Step, s: Scenario): Who[] {
  const ua = st.user_agent ?? s.defaults?.user_agent;
  if (st.as_users !== undefined) {
    const { prefix, count } = st.as_users;
    return Array.from({ length: count }, (_, i) => ({
      userId: `${prefix}${String(i + 1).padStart(2, '0')}`,
      ip: `198.51.100.${String(i + 1)}`,
      ...(ua === undefined ? {} : { ua }),
    }));
  }
  const ip = st.ip ?? s.defaults?.ip;
  return [
    {
      ...(st.user_id === undefined ? {} : { userId: st.user_id }),
      ...(ip === undefined ? {} : { ip }),
      ...(ua === undefined ? {} : { ua }),
    },
  ];
}

const requestOf = (
  w: Who,
  headers: Record<string, string> = {},
): RequestContext => ({
  headers: {
    ...(w.ua === undefined ? {} : { 'user-agent': w.ua }),
    ...headers,
  },
  ...(w.ip === undefined ? {} : { remoteAddress: w.ip }),
  request: { userId: w.userId },
});

interface Env {
  s: Scenario;
  profile: ProfileId;
  db: ScenarioDb;
  base: ZaehlwerkConfig;
  warnings: string[];
  zw: Zaehlwerk;
}

async function checkTables(
  tables: Record<string, Row[]>,
  env: Env,
): Promise<void> {
  for (const [logical, want] of Object.entries(tables)) {
    const have = await env.db.all(
      `SELECT * FROM ${physical(logical, env.db.prefix)}`,
    );
    if (have.length !== want.length || !matchRows(want, have))
      throw new ScenarioFailure(
        `${logical}: expected ${canon(want)}, found ${canon(have)}`,
      );
  }
}

async function checkQuery(st: Step, env: Env): Promise<void> {
  const q = st.query;
  const exp = st.expect;
  if (q === undefined || exp === undefined)
    throw new ScenarioFailure('query needs an expect');
  const got = await env.zw.ask(q.actor, q.question);
  if ('error' in got) {
    const r: Refusal = got;
    if (exp.error !== r.error)
      throw new ScenarioFailure(
        `expected ${String(exp.error)}, got refusal ${r.error} (${r.detail})`,
      );
    return;
  }
  if (exp.error !== undefined)
    throw new ScenarioFailure(`expected refusal ${exp.error}, got an answer`);
  const a: Answer = got;
  const e = exp.answer ?? {};
  const diff = (name: string, x: unknown, y: unknown) => {
    if (canon(x) !== canon(y))
      throw new ScenarioFailure(
        `answer ${name}: expected ${canon(y)}, got ${canon(x)}`,
      );
  };
  if (e.profile !== undefined) diff('profile', a.profile, e.profile);
  if (e.k !== undefined) diff('k', a.k, e.k);
  if (e.rows !== undefined) diff('rows', multiset(a.rows), multiset(e.rows));
  if (e.suppressed !== undefined)
    diff('suppressed', multiset(a.suppressed), multiset(e.suppressed));
  if (e.partial !== undefined)
    diff('partial', multiset(a.partial), multiset(e.partial));
}

async function checkMeta(exp: Expect, env: Env): Promise<void> {
  const res = await env.zw.handler(
    new Request(`${ORIGIN}${env.zw.basePath}/api/v1/meta`),
  );
  const body = (await res.json()) as Row;
  for (const [key, want] of Object.entries(exp.meta ?? {}))
    if (canon(body[key]) !== canon(want))
      throw new ScenarioFailure(
        `meta.${key}: expected ${canon(want)}, got ${canon(body[key])}`,
      );
}

function checkWarnings(exp: Expect, env: Env): void {
  const got = env.warnings.splice(0);
  if (exp.warnings === undefined) return;
  if (canon(multiset(got)) !== canon(multiset(exp.warnings)))
    throw new ScenarioFailure(
      `warnings: expected ${canon(exp.warnings)}, got ${canon(got)}`,
    );
}

async function checkScan(forbid: string[], env: Env): Promise<void> {
  for (const t of await env.db.tables()) {
    const text = (await env.db.all(`SELECT * FROM ${t}`))
      .map((r) => Object.values(r).map(asText).join('\n'))
      .join('\n')
      .toLowerCase();
    for (const f of forbid)
      if (text.includes(f.toLowerCase()))
        throw new ScenarioFailure(`forbidden value ${f} is stored in ${t}`);
  }
}

async function configureStep(st: Step, env: Env): Promise<void> {
  const exp = st.expect;
  if (st.configure === undefined || exp === undefined)
    throw new ScenarioFailure('configure needs an expect');
  const extra = Object.fromEntries(
    Object.entries(st.configure).map(([k, v]) => [
      k,
      v === 'function' ? () => null : v,
    ]),
  );
  let outcome: { started: true } | { error: string; setting: string };
  try {
    const second = createZaehlwerk({ ...env.base, ...extra });
    await second.ready;
    await second.close();
    outcome = { started: true };
  } catch (e) {
    if (!(e instanceof ZaehlwerkConfigError)) throw e;
    outcome = { error: e.code, setting: e.setting };
  }
  if (exp.started === true) {
    if (!('started' in outcome))
      throw new ScenarioFailure(
        `expected start, got invalid_config for ${JSON.stringify(outcome)}`,
      );
    return;
  }
  if (
    !('error' in outcome) ||
    outcome.error !== exp.error ||
    outcome.setting !== exp.setting
  )
    throw new ScenarioFailure(
      `expected ${String(exp.error)} naming ${String(exp.setting)}, got ${canon(outcome)}`,
    );
}

async function collectStep(st: Step, env: Env): Promise<void> {
  const c = st.collect;
  if (c === undefined) return;
  for (const w of whoes(st, env.s)) {
    const headers: Record<string, string> = {
      'content-type': 'text/plain;charset=UTF-8',
      origin: c.origin ?? ORIGIN,
      'sec-fetch-site': c.origin === undefined ? 'same-origin' : 'cross-site',
    };
    if (w.ua !== undefined) headers['user-agent'] = w.ua;
    const req = new Request(`${ORIGIN}${env.zw.basePath}/collect`, {
      method: 'POST',
      body: JSON.stringify({ route: c.route, referrer: c.referrer }),
      headers,
    });
    const res = await env.zw.handler(req, {
      ...(w.ip === undefined ? {} : { remoteAddress: w.ip }),
      request: { userId: w.userId },
    });
    const rejected = st.expect?.rejected;
    if (rejected === undefined) {
      if (res.status !== 204)
        throw new ScenarioFailure(`beacon refused with ${String(res.status)}`);
    } else {
      const body = (await res.json()) as Row;
      if (
        res.status === 204 ||
        body.error !== 'invalid_beacon' ||
        body.reason !== rejected
      )
        throw new ScenarioFailure(
          `expected rejected ${rejected}, got ${String(res.status)} ${canon(body)}`,
        );
    }
  }
}

/** Runs one step, with its own action. */
async function runStep(st: Step, env: Env): Promise<void> {
  const { zw, s } = env;
  if (st.configure !== undefined) return configureStep(st, env);
  if (st.query !== undefined) return checkQuery(st, env);
  if (st.collect !== undefined) return collectStep(st, env);
  if (st.view !== undefined) {
    const v = st.view;
    for (const w of whoes(st, s)) {
      const headers: Record<string, string> = {};
      if (v.prefetch === true) headers['sec-purpose'] = 'prefetch';
      if (v.referrer !== undefined) headers.referer = v.referrer;
      await zw.record({
        method: v.method ?? 'GET',
        route: v.route,
        status: v.status ?? 200,
        contentType: v.content_type ?? 'text/html; charset=utf-8',
        ...requestOf(w, headers),
      });
    }
    return;
  }
  if (st.track !== undefined) {
    for (const w of whoes(st, s))
      await zw.track(st.track.name, st.track.props, { request: requestOf(w) });
    return;
  }
  if (st.run !== undefined) {
    await zw.runJobs();
    return;
  }
  if (st.scan !== undefined) return checkScan(st.scan.forbid, env);
  if (st.expect !== undefined) {
    const exp = st.expect;
    if (exp.tables !== undefined) await checkTables(exp.tables, env);
    if (exp.meta !== undefined) await checkMeta(exp, env);
    checkWarnings(exp, env);
    return;
  }
  throw new ScenarioFailure(`step has no action: ${canon(Object.keys(st))}`);
}

function baseConfig(
  s: Scenario,
  profile: ProfileId,
  db: ScenarioDb,
  warnings: string[],
): ZaehlwerkConfig {
  const c = s.config ?? {};
  const base: ZaehlwerkConfig = {
    profile,
    database: db.database,
    tablePrefix: db.prefix,
    app: c.app ?? 'test',
    jobs: c.jobs ?? 'auto',
    views: c.views ?? 'html',
    // The meta endpoint's `rights` ask for it; the files do not test access.
    authorize: () => true,
    onWarning: (w) => {
      warnings.push(w.code);
    },
  };
  if (c.k !== undefined) base.k = c.k;
  if (c.props !== undefined) base.props = c.props;
  if (c.collector !== undefined)
    base.collector = {
      routes: c.collector.routes,
      ...(c.collector.origins === undefined
        ? {}
        : { origins: c.collector.origins }),
    };
  // Only profiles that identify by user id accept the callback (Z12).
  if (loadProfiles()[profile].visitor.identity.includes('user_id'))
    base.identify = (req: unknown) =>
      (req as { userId?: string } | undefined)?.userId ?? null;
  return base;
}

/**
 * Runs one scenario for one profile on one backend. Fails with a
 * `ScenarioFailure` that names the step. The caller owns the fake clock: it
 * must have `Date` faked (`vi.useFakeTimers({ toFake: ['Date'] })`), because
 * `at` sets it with `vi.setSystemTime`.
 */
export async function runScenario(
  s: Scenario,
  profile: ProfileId,
  backend: ScenarioBackend,
): Promise<void> {
  const db = await backend.open();
  const warnings: string[] = [];
  let zw: Zaehlwerk | undefined;
  const where = `${s.id} ${profile} ${backend.name}`;
  try {
    vi.setSystemTime(Date.parse(firstAt(s)));
    const base = baseConfig(s, profile, db, warnings);
    zw = createZaehlwerk(base);
    await zw.ready;
    await settle(db);
    const env: Env = { s, profile, db, base, warnings, zw };
    for (const [i, st] of s.steps.entries()) {
      try {
        if (st.at !== undefined) vi.setSystemTime(Date.parse(st.at));
        await runStep(st, env);
        await settle(db);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        throw new ScenarioFailure(`${where}, step ${String(i + 1)}: ${msg}`, {
          cause: e,
        });
      }
    }
  } finally {
    await zw?.close();
    await db.drop();
  }
}
