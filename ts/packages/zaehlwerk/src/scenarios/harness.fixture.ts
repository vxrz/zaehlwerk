/**
 * Runs the conformance scenarios of `spec/scenarios` (format: its README and
 * `scenario.schema.json`) through the public API: `view` steps are real
 * HTTP requests through the node adapter (`zaehlwerkNode`), `track`,
 * `collect` and the meta endpoint go through `createZaehlwerk`'s handler,
 * `query` through `ask`, and `configure` through a second instance.
 *
 * Not built: the `.fixture.ts` suffix keeps `vitest` out of the package.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import mysql from 'mysql2/promise';
import pg from 'pg';
import { parse } from 'yaml';
import { vi } from 'vitest';
import { ZaehlwerkConfigError } from '../core/config.js';
import { mysqlServers } from '../db/mysql.fixture.js';
import type { RequestContext, ZaehlwerkConfig } from '../core/config.js';
import { createZaehlwerk } from '../core/zaehlwerk.js';
import type { Zaehlwerk } from '../core/zaehlwerk.js';
import { zaehlwerkNode } from '../node/index.js';
import type { ZaehlwerkNode } from '../node/index.js';
import { customProfile, loadProfiles } from '../profiles.js';
import type { CustomProfile, ProfileId } from '../profiles.js';

/** A built-in profile id, or a custom profile (spec "Custom profiles"). */
export type ScenarioProfile = ProfileId | CustomProfile;

/** The id a scenario profile is named by in test names and answers. */
export const profileName = (p: ScenarioProfile): string =>
  typeof p === 'string' ? p : p.id;
import type { Answer, Question, Refusal } from '../query/types.js';

type Row = Record<string, unknown>;

/** The keys an `answer` expectation may hold, as the schema lists them. */
const ANSWER_KEYS = Object.keys(
  (
    JSON.parse(
      readFileSync(
        new URL(
          '../../../../../spec/scenarios/scenario.schema.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as { $defs: { answer: { properties: Row } } }
  ).$defs.answer.properties,
);

/** The `config` keys `baseConfig` passes on; any other key fails the load. */
const CONFIG_KEYS = [
  'app',
  'k',
  'jobs',
  'views',
  'collector',
  'props',
  'modules',
  'events_without_person',
];

export interface Scenario {
  id: string;
  title: string;
  profiles: ScenarioProfile[];
  config?: {
    app?: string;
    k?: number;
    jobs?: 'auto' | 'manual';
    views?: 'html' | 'all' | 'none';
    collector?: { routes?: string[]; origins?: string[] };
    props?: Record<string, string[]>;
    modules?: { depth: number };
    events_without_person?: string[];
  };
  defaults?: { ip?: string; user_agent?: string };
  steps: Step[];
}

/** One step: one action key, identity fields and `at` beside it. */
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
  collect?: { route: string; referrer?: string; at?: string; origin?: string };
  run?: 'rollup' | 'day-close' | 'retention';
  query?: { actor: string; question: Question };
  scan?: { forbid: string[] };
  configure?: Record<string, unknown>;
  expect?: Expect;
}

/** The `expect` of a step: which keys are allowed depends on the action. */
export interface Expect {
  tables?: Record<string, Row[]>;
  warnings?: string[];
  meta?: Record<string, unknown>;
  answer?: {
    profile?: string;
    k?: number;
    rows?: Row[];
    suppressed?: { cell: Row; reason: string }[];
    partial?: { cell: Row }[];
  };
  error?: string;
  setting?: string;
  started?: true;
  rejected?: string;
}

/** A scenario database: the host's handle plus the prefix Zählwerk uses. */
export interface ScenarioDb {
  kind: 'sqlite' | 'postgres' | 'mysql';
  database: ZaehlwerkConfig['database'];
  prefix: string;
  all(sql: string): Promise<Row[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
  /** Every table of the database (PostgreSQL: the current schema). */
  allTables(): Promise<string[]>;
  drop(): Promise<void>;
}

export interface ScenarioBackend {
  name: string;
  /** The server is not configured: its URL variable is unset. */
  skip: boolean;
  open(): Promise<ScenarioDb>;
}

/**
 * A failed check. `step` is the 1-based step; `kind` names what failed, for
 * example `tables:zw_events`, `answer`, `scan`, `meta`, `warnings`.
 */
export class ScenarioFailure extends Error {
  step = 0;
  kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
    this.name = 'ScenarioFailure';
  }
}

const ORIGIN = 'https://app.example';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const DEFAULT_START = '2026-12-01T00:00:00Z';
const STEP_KEYS = new Set([
  'at',
  'ip',
  'user_agent',
  'user_id',
  'as_users',
  'expect',
  'view',
  'track',
  'collect',
  'run',
  'query',
  'scan',
  'configure',
]);
const ACTIONS = [
  'view',
  'track',
  'collect',
  'run',
  'query',
  'scan',
  'configure',
] as const;

/** Creates and drops the per-run schemas; each run then has its own pool. */
let control: pg.Pool | undefined;

/** Creates and drops the per-run MySQL databases, one pool per server URL. */
const mysqlControl = new Map<string, mysql.Pool>();

/** Closes the control pools; call from `afterAll`. */
export async function closeScenarioPool(): Promise<void> {
  await control?.end();
  control = undefined;
  for (const p of mysqlControl.values()) await p.end();
  mysqlControl.clear();
}

/**
 * A MySQL or MariaDB backend: one database per run, like the PostgreSQL
 * schema, so that the scan sees only this run's tables. The user of `url`
 * needs the right to create and drop databases.
 */
function mysqlBackend(name: string, url: string | undefined): ScenarioBackend {
  return {
    name,
    skip: url === undefined,
    open: async () => {
      if (url === undefined) throw new Error(`no URL for ${name} is set`);
      const database = `zwscn_${randomBytes(6).toString('hex')}`;
      let ctl = mysqlControl.get(url);
      if (ctl === undefined) {
        ctl = mysql.createPool({ uri: url, connectionLimit: 1 });
        mysqlControl.set(url, ctl);
      }
      await ctl.query(`CREATE DATABASE ${database}`);
      const u = new URL(url);
      const p = mysql.createPool({
        host: u.hostname,
        port: u.port === '' ? 3306 : Number(u.port),
        user: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        database,
        connectionLimit: 4,
      });
      const all = async (sql: string, params?: unknown[]) =>
        (
          await (params === undefined
            ? p.query(sql)
            : p.execute(sql, params as mysql.ExecuteValues[]))
        )[0] as Row[];
      return {
        kind: 'mysql',
        database: p,
        prefix: 'zw_',
        all: (sql) => all(sql),
        exec: async (sql, params) => {
          await all(sql, params);
        },
        allTables: async () =>
          (
            await all(
              'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()',
            )
          ).map((r) => String(r.name)),
        drop: async () => {
          await p.end();
          await ctl.query(`DROP DATABASE IF EXISTS ${database}`);
        },
      };
    },
  };
}

/**
 * SQLite in memory (prefix `zw_`); PostgreSQL when `ZW_TEST_PG_URL` is set,
 * with a schema per run that is dropped afterwards; MySQL and MariaDB when
 * `ZW_TEST_MYSQL_URL` or `ZW_TEST_MARIADB_URL` is set, with a database per
 * run.
 */
export const scenarioBackends: ScenarioBackend[] = [
  {
    name: 'sqlite',
    skip: false,
    open: () => {
      const database = new DatabaseSync(':memory:');
      const all = (sql: string) => database.prepare(sql).all() as Row[];
      return Promise.resolve<ScenarioDb>({
        kind: 'sqlite',
        database,
        prefix: 'zw_',
        all: (sql) => Promise.resolve(all(sql)),
        exec: (sql, params = []) => {
          database.prepare(sql).run(...(params as never[]));
          return Promise.resolve();
        },
        allTables: () =>
          Promise.resolve(
            all("SELECT name FROM sqlite_master WHERE type = 'table'").map(
              (r) => String(r.name),
            ),
          ),
        drop: () => Promise.resolve(),
      });
    },
  },
  {
    name: 'postgres',
    skip: process.env.ZW_TEST_PG_URL === undefined,
    open: async () => {
      const url = process.env.ZW_TEST_PG_URL;
      if (url === undefined) throw new Error('ZW_TEST_PG_URL is not set');
      // One schema per run: other test files share the database, and their
      // tables must not appear in this scenario's scan.
      const schema = `zwscn_${randomBytes(6).toString('hex')}`;
      control ??= new pg.Pool({ connectionString: url, max: 1 });
      await control.query(`CREATE SCHEMA ${schema}`);
      const p = new pg.Pool({
        connectionString: url,
        max: 4,
        options: `-c search_path=${schema}`,
      });
      const all = async (sql: string, params?: unknown[]) =>
        (await p.query(sql, params)).rows as Row[];
      return {
        kind: 'postgres',
        database: p,
        prefix: 'zw_',
        all: (sql) => all(sql),
        exec: async (sql, params) => {
          await p.query(sql, params);
        },
        allTables: async () =>
          (
            await all(
              'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()',
            )
          ).map((r) => String(r.name)),
        drop: async () => {
          await p.end();
          await control?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        },
      };
    },
  },
  ...mysqlServers.map(({ label, url }) => mysqlBackend(label, url)),
];

/**
 * Parses a scenario file and checks its shape against the schema: known
 * keys only, one action per step, and the expect keys each action allows.
 */
export function loadScenario(text: string): Scenario {
  const s = parse(text) as Scenario;
  if (typeof s.id !== 'string' || !Array.isArray(s.steps))
    throw new Error('scenario needs an id and steps');
  if (!Array.isArray(s.profiles) || s.profiles.length === 0)
    throw new Error(`${s.id}: profiles is empty`);
  for (const k of Object.keys(s.config ?? {}))
    if (!CONFIG_KEYS.includes(k))
      throw new Error(`${s.id}: the harness does not pass config.${k} on`);
  s.steps.forEach((st, i) => {
    const where = `${s.id} step ${String(i + 1)}`;
    for (const k of Object.keys(st))
      if (!STEP_KEYS.has(k)) throw new Error(`${where}: unknown key ${k}`);
    const actions = ACTIONS.filter((a) => st[a] !== undefined);
    if (actions.length > 1) throw new Error(`${where}: more than one action`);
    const e = st.expect;
    const only = (allowed: string[], keys: string[], what: string) => {
      for (const k of keys)
        if (!allowed.includes(k))
          throw new Error(`${where}: ${what} cannot hold ${k}`);
    };
    if (actions.length === 0) {
      if (e === undefined) throw new Error(`${where}: no action`);
      only(['tables', 'warnings', 'meta'], Object.keys(e), 'expect');
      if (Object.keys(e).length === 0)
        throw new Error(`${where}: empty expect`);
    } else if (e !== undefined) {
      const a = actions[0];
      if (a === 'query') {
        only(['answer', 'error'], Object.keys(e), 'query expect');
        if ((e.answer === undefined) === (e.error === undefined))
          throw new Error(`${where}: a query expects answer or error`);
        only(ANSWER_KEYS, Object.keys(e.answer ?? {}), 'answer');
      } else if (a === 'configure') {
        only(
          ['error', 'setting', 'started'],
          Object.keys(e),
          'configure expect',
        );
      } else if (a === 'collect') {
        only(['rejected'], Object.keys(e), 'collect expect');
      } else {
        throw new Error(`${where}: ${String(a)} cannot have expect`);
      }
    } else if (actions.length === 1 && st.query !== undefined) {
      throw new Error(`${where}: a query needs an expect`);
    } else if (actions.length === 1 && st.configure !== undefined) {
      throw new Error(`${where}: a configure needs an expect`);
    }
  });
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

/** Multiset equality is comparing these sorted canonical forms. */
const multiset = (xs: unknown[]) => xs.map(canon).sort();

/** Physical table name for a logical `zw_<name>`. */
function physical(logical: string, prefix: string): string {
  if (!/^zw_[a-z_]+$/.test(logical))
    throw new ScenarioFailure(
      'tables',
      `${logical} is not a Zählwerk table name`,
    );
  return `${prefix}${logical.slice(3)}`;
}

/** One stored cell as text, for the forbidden-value scan. */
function asText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (ArrayBuffer.isView(v))
    return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('utf8');
  if (v instanceof Date) return v.toISOString();
  return JSON.stringify(v);
}

/**
 * Whether a stored value equals the expected one. Times are integer ms in
 * storage and ISO strings in files; JSON columns are compared as values.
 */
function same(e: unknown, a: unknown): boolean {
  if (e === null) return a === null || a === undefined;
  if (typeof e === 'number')
    // PostgreSQL returns bigint columns as strings.
    return (
      (typeof a === 'number' || typeof a === 'string') &&
      String(a) !== '' &&
      Number(a) === e
    );
  if (typeof e === 'boolean') return a === e || a === (e ? 1 : 0);
  if (typeof e === 'string') {
    if (ISO.test(e)) {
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

/**
 * One-to-one matching of every expected row of one `expect` step against the
 * stored rows of its tables. Placeholders bind across all tables of the step.
 */
function matchTables(
  tables: { name: string; want: Row[]; have: Row[] }[],
): boolean {
  const items = tables.flatMap((t, ti) => t.want.map((row) => ({ ti, row })));
  const used = tables.map((t) => t.have.map(() => false));
  const solve = (i: number, bind: Map<string, unknown>): boolean => {
    if (i === items.length) return true;
    const item = items[i];
    if (item === undefined) return true;
    const have = tables[item.ti]?.have ?? [];
    for (let j = 0; j < have.length; j++) {
      if (used[item.ti]?.[j]) continue;
      const next = bindRow(item.row, have[j] ?? {}, bind);
      if (next === undefined) continue;
      const row = used[item.ti];
      if (row === undefined) return false;
      row[j] = true;
      if (solve(i + 1, next)) return true;
      row[j] = false;
    }
    return false;
  };
  return solve(0, new Map());
}

/** The forbidden-value scan over every table with the prefix. */
export async function scanTables(
  db: ScenarioDb,
  forbid: string[],
): Promise<number> {
  let checked = 0;
  for (const t of await db.allTables()) {
    const text = (await db.all(`SELECT * FROM ${t}`))
      .map((r) => Object.values(r).map(asText).join('\n'))
      .join('\n')
      .toLowerCase();
    for (const f of forbid) {
      checked++;
      if (text.includes(f.toLowerCase()))
        throw new ScenarioFailure(
          'scan',
          `forbidden value ${f} is stored in ${t}`,
        );
    }
  }
  return checked;
}

/**
 * A summary of the database that changes when background work writes:
 * row counts of the prefixed tables and the held leases.
 */
async function summary(db: ScenarioDb): Promise<string> {
  const parts: string[] = [];
  for (const t of (await db.allTables()).filter((n) =>
    n.startsWith(db.prefix),
  )) {
    const n = await db.all(`SELECT COUNT(*) AS n FROM ${t}`);
    parts.push(`${t}=${String(n[0]?.n)}`);
    if (t === `${db.prefix}meta`) {
      const leases = await db.all(
        `SELECT name, expires_at FROM ${t} WHERE expires_at IS NOT NULL`,
      );
      parts.push(canon(leases));
    }
  }
  return parts.join(';');
}

/**
 * Waits until background work (started by a request or a job) is done. The
 * core has no awaitable for it (`idle` is internal to the job runner), so
 * this waits until the summary holds still for a window of quiet samples
 * and no lease is held: 5 samples over about 25 ms on SQLite, 10 over
 * about 50 ms on a server database.
 */
async function settle(db: ScenarioDb): Promise<void> {
  const need = db.kind === 'sqlite' ? 5 : 10;
  let quiet = 0;
  let last = '';
  for (let round = 0; quiet < need && round < 1000; round++) {
    await new Promise<void>((done) => setTimeout(done, 5));
    const now = await summary(db);
    quiet = now === last && !now.includes('lease/') ? quiet + 1 : 0;
    last = now;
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

/** The user id travels on the request object, where `identify` reads it. */
const USER_KEY = 'zwScenarioUser';
const userOf = (req: unknown): string | null => {
  const u = (req as Record<string, unknown> | undefined)?.[USER_KEY];
  return typeof u === 'string' ? u : null;
};
const requestOf = (
  w: Who,
  headers: Record<string, string> = {},
): RequestContext => ({
  headers: {
    ...(w.ua === undefined ? {} : { 'user-agent': w.ua }),
    ...headers,
  },
  ...(w.ip === undefined ? {} : { remoteAddress: w.ip }),
  request: { [USER_KEY]: w.userId },
});

/** What the next HTTP view request must answer with (set before each). */
interface Pending {
  route: string | null;
  status: number;
  contentType: string;
  user?: string;
  ip?: string;
}

interface Env {
  s: Scenario;
  profile: ScenarioProfile;
  db: ScenarioDb;
  base: ZaehlwerkConfig;
  warnings: string[];
  zw: Zaehlwerk;
  node: ZaehlwerkNode;
  server: Server;
  port: number;
  pending: Pending;
  checks: number;
}

function checkTables(tables: Record<string, Row[]>, env: Env): Promise<void> {
  const names = Object.keys(tables);
  return Promise.all(
    names.map(async (name) => ({
      name,
      want: tables[name] ?? [],
      have: await env.db.all(`SELECT * FROM ${physical(name, env.db.prefix)}`),
    })),
  ).then((loaded) => {
    for (const t of loaded) {
      env.checks++;
      if (t.have.length !== t.want.length)
        throw new ScenarioFailure(
          `tables:${t.name}`,
          `${t.name}: expected ${String(t.want.length)} rows, found ${String(t.have.length)}: expected ${canon(t.want)}, found ${canon(t.have)}`,
        );
      for (const row of t.want)
        for (const col of Object.keys(row))
          if (t.have[0] !== undefined && !(col in t.have[0]))
            throw new ScenarioFailure(
              `tables:${t.name}`,
              `${t.name} has no column ${col}`,
            );
    }
    if (!matchTables(loaded))
      throw new ScenarioFailure(
        `tables:${names.join(',')}`,
        `no one-to-one match: expected ${canon(tables)}, found ${canon(
          Object.fromEntries(loaded.map((t) => [t.name, t.have])),
        )}`,
      );
  });
}

async function checkQuery(st: Step, env: Env): Promise<void> {
  const q = st.query;
  const exp = st.expect;
  if (q === undefined || exp === undefined)
    throw new ScenarioFailure('query', 'query needs an expect');
  const got = await env.zw.ask(q.actor, q.question);
  env.checks++;
  if ('error' in got) {
    const r: Refusal = got;
    if (exp.error !== r.error)
      throw new ScenarioFailure(
        'query',
        `expected ${String(exp.error)}, got refusal ${r.error} (${r.detail})`,
      );
    return;
  }
  if (exp.error !== undefined)
    throw new ScenarioFailure(
      'query',
      `expected refusal ${exp.error}, got an answer`,
    );
  const a: Answer = got;
  const e = exp.answer ?? {};
  const diff = (name: string, x: unknown, y: unknown) => {
    if (canon(x) !== canon(y))
      throw new ScenarioFailure(
        'answer',
        `answer ${name}: expected ${canon(y)}, got ${canon(x)}`,
      );
    env.checks++;
  };
  // Scalars (profile, k, suppressed_rows, ...) compare exactly.
  const fields = a as unknown as Row;
  for (const [k, v] of Object.entries(e))
    if (!['rows', 'suppressed', 'partial'].includes(k)) diff(k, fields[k], v);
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
  for (const [key, want] of Object.entries(exp.meta ?? {})) {
    env.checks++;
    if (!(key in body))
      throw new ScenarioFailure('meta', `meta has no key ${key}`);
    if (canon(body[key]) !== canon(want))
      throw new ScenarioFailure(
        'meta',
        `meta.${key}: expected ${canon(want)}, got ${canon(body[key])}`,
      );
  }
}

function checkWarnings(exp: Expect, env: Env): void {
  const got = env.warnings.splice(0);
  if (exp.warnings === undefined) return;
  env.checks++;
  if (canon(multiset(got)) !== canon(multiset(exp.warnings)))
    throw new ScenarioFailure(
      'warnings',
      `warnings: expected ${canon(exp.warnings)}, got ${canon(got)}`,
    );
}

async function checkScan(forbid: string[], env: Env): Promise<void> {
  await checkOnlyOwnTables(env);
  env.checks += await scanTables(env.db, forbid);
}

/**
 * Every table of the scenario's database must carry the prefix: the scan
 * covers every table, so a table without it would go unscanned.
 */
async function checkOnlyOwnTables(env: Env): Promise<void> {
  const foreign = (await env.db.allTables()).filter(
    (n) => !n.startsWith(env.db.prefix) && !n.startsWith('sqlite_'),
  );
  if (foreign.length > 0)
    throw new ScenarioFailure(
      'scan',
      `table ${foreign.join(', ')} without the prefix ${env.db.prefix} exists`,
    );
}

async function configureStep(st: Step, env: Env): Promise<void> {
  const exp = st.expect;
  if (st.configure === undefined || exp === undefined)
    throw new ScenarioFailure('configure', 'configure needs an expect');
  const extra = Object.fromEntries(
    Object.entries(st.configure).map(([k, v]) => [
      k,
      v === 'function' ? () => null : v,
    ]),
  );
  // Its own warnings: they do not go to the scenario's expect steps.
  const config = {
    ...env.base,
    ...extra,
    onWarning: () => undefined,
  } as ZaehlwerkConfig;
  let outcome: { started: true } | { error: string; setting: string };
  try {
    const second = createZaehlwerk(config);
    try {
      await second.ready;
    } finally {
      await second.close();
    }
    outcome = { started: true };
  } catch (e) {
    if (!(e instanceof ZaehlwerkConfigError)) throw e;
    outcome = { error: e.code, setting: e.setting };
  }
  env.checks++;
  if (exp.started === true) {
    if (!('started' in outcome))
      throw new ScenarioFailure(
        'configure',
        `expected start, got ${canon(outcome)}`,
      );
    return;
  }
  if (
    !('error' in outcome) ||
    outcome.error !== exp.error ||
    outcome.setting !== exp.setting
  )
    throw new ScenarioFailure(
      'configure',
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
      body: JSON.stringify({ route: c.route, referrer: c.referrer, at: c.at }),
      headers,
    });
    const res = await env.zw.handler(req, {
      ...(w.ip === undefined ? {} : { remoteAddress: w.ip }),
      request: { [USER_KEY]: w.userId },
    });
    const rejected = st.expect?.rejected;
    env.checks++;
    if (rejected === undefined) {
      if (res.status !== 204)
        throw new ScenarioFailure(
          'collect',
          `beacon refused with ${String(res.status)}`,
        );
    } else {
      const body = (await res.json()) as Row;
      if (
        res.status === 204 ||
        body.error !== 'invalid_beacon' ||
        body.reason !== rejected
      )
        throw new ScenarioFailure(
          'collect',
          `expected rejected ${rejected}, got ${String(res.status)} ${canon(body)}`,
        );
    }
  }
}

/**
 * A view is a real request: the node server answers it, and the node
 * adapter records it when the response finishes. The client uses no agent
 * (one socket per request), so the address override sits on that socket.
 */
async function viewRequest(st: Step, env: Env): Promise<void> {
  const v = st.view;
  if (v === undefined) return;
  const { s } = env;
  const ua = st.user_agent ?? s.defaults?.user_agent;
  // One request after the other: the server reads `env.pending` for each.
  for (const w of whoes(st, s)) {
    // Mutated in place: the server reads this same object.
    Object.assign(env.pending, {
      route: v.route,
      status: v.status ?? 200,
      contentType: v.content_type ?? 'text/html; charset=utf-8',
      user: w.userId,
      ip: w.ip,
    });
    const headers: Record<string, string> = {};
    if (ua !== undefined) headers['user-agent'] = ua;
    if (v.referrer !== undefined) headers.referer = v.referrer;
    if (v.prefetch === true) headers['sec-purpose'] = 'prefetch';
    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: env.port,
          path: encodeURI(v.path),
          method: v.method ?? 'GET',
          agent: false,
          headers,
        },
        (res) => {
          res.resume();
          res.on('end', resolve);
        },
      );
      req.on('error', reject);
      req.end();
    });
  }
}

/** Runs one step. Returns the step's action name for the settle decision. */
async function runStep(st: Step, env: Env): Promise<boolean> {
  const { zw, s } = env;
  if (st.configure !== undefined) {
    await configureStep(st, env);
    return false;
  }
  if (st.query !== undefined) {
    await checkQuery(st, env);
    return true;
  }
  if (st.collect !== undefined) {
    await collectStep(st, env);
    return true;
  }
  if (st.view !== undefined) {
    await viewRequest(st, env);
    return true;
  }
  if (st.track !== undefined) {
    for (const w of whoes(st, s))
      await zw.track(st.track.name, st.track.props, { request: requestOf(w) });
    return true;
  }
  if (st.run !== undefined) {
    // The core has no per-job entry point: `runJobs` runs rollup, day close
    // and retention in that order, each under its lease.
    await zw.runJobs();
    return false;
  }
  if (st.scan !== undefined) {
    await checkScan(st.scan.forbid, env);
    return false;
  }
  const exp = st.expect;
  if (exp === undefined)
    throw new ScenarioFailure('step', 'step has no action');
  if (exp.tables !== undefined) await checkTables(exp.tables, env);
  if (exp.meta !== undefined) await checkMeta(exp, env);
  checkWarnings(exp, env);
  return false;
}

function baseConfig(
  s: Scenario,
  profile: ScenarioProfile,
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
  if (c.modules !== undefined) base.modules = c.modules;
  if (c.events_without_person !== undefined)
    base.eventsWithoutPerson = c.events_without_person;
  if (c.collector !== undefined)
    base.collector = {
      routes: c.collector.routes,
      ...(c.collector.origins === undefined
        ? {}
        : { origins: c.collector.origins }),
    };
  // Only profiles that identify by user id accept the callback (Z12).
  const rules =
    typeof profile === 'string'
      ? loadProfiles()[profile]
      : customProfile(profile, loadProfiles()).profile;
  if (rules.visitor.identity.includes('user_id'))
    base.identify = (req: unknown) => userOf(req);
  return base;
}

/** The start of the clock: the first `at` of the file, or a fixed default. */
export function firstAt(s: Scenario): string {
  return s.steps.find((st) => st.at !== undefined)?.at ?? DEFAULT_START;
}

/**
 * Runs one scenario for one profile on one backend and returns how many
 * checks it made. Throws a `ScenarioFailure` naming the step, and when a
 * scenario made no checks at all. The caller owns the fake clock: it must
 * have `Date` faked (`vi.useFakeTimers({ toFake: ['Date'] })`), since `at`
 * sets it with `vi.setSystemTime`.
 */
export async function runScenario(
  s: Scenario,
  profile: ScenarioProfile,
  backend: ScenarioBackend,
): Promise<number> {
  const db = await backend.open();
  const warnings: string[] = [];
  const where = `${s.id} ${profileName(profile)} ${backend.name}`;
  let zw: Zaehlwerk | undefined;
  let server: Server | undefined;
  try {
    vi.setSystemTime(Date.parse(firstAt(s)));
    const base = baseConfig(s, profile, db, warnings);
    zw = createZaehlwerk(base);
    await zw.ready;
    const node = zaehlwerkNode(zw);
    const pending: Pending = {
      route: null,
      status: 200,
      contentType: 'text/html',
    };
    server = createServer((req, res) => {
      void (async () => {
        // The scenario's own address and user, as the host's socket and
        // identity would carry them.
        Object.assign(req, { [USER_KEY]: pending.user });
        if (pending.ip !== undefined)
          Object.defineProperty(req.socket, 'remoteAddress', {
            value: pending.ip,
            configurable: true,
          });
        if (await node.handle(req, res)) return;
        node.record(req, res, pending.route);
        res.statusCode = pending.status;
        res.setHeader('content-type', pending.contentType);
        res.end('');
      })();
    });
    const listening = server;
    await new Promise<void>((r) => listening.listen(0, '127.0.0.1', r));
    const port = (listening.address() as AddressInfo).port;
    const env: Env = {
      s,
      profile,
      db,
      base,
      warnings,
      zw,
      node,
      server,
      port,
      pending,
      checks: 0,
    };
    await settle(db);
    for (const [i, st] of s.steps.entries()) {
      try {
        if (st.at !== undefined) vi.setSystemTime(Date.parse(st.at));
        const background = await runStep(st, env);
        if (background) await settle(db);
      } catch (e) {
        const f =
          e instanceof ScenarioFailure
            ? e
            : new ScenarioFailure(
                'error',
                e instanceof Error ? e.message : String(e),
              );
        f.step = i + 1;
        f.message = `${where}, step ${String(i + 1)}: ${f.message}`;
        throw f;
      }
    }
    await settle(db);
    await checkOnlyOwnTables(env);
    if (env.checks === 0)
      throw new ScenarioFailure(
        'none',
        `${where}: the scenario asserted nothing`,
      );
    return env.checks;
  } finally {
    if (server !== undefined) {
      server.closeAllConnections();
      await new Promise<void>((r) => {
        server?.close(() => {
          r();
        });
      });
    }
    await zw?.close();
    await db.drop();
  }
}
