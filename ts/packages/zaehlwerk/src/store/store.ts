import { randomBytes } from 'node:crypto';
import { migrateAsync, migrateSync } from '../db/migrate.js';
import { validatePrefix } from '../db/prefix.js';
import type { AsyncExecutor, Param, SyncExecutor } from '../db/types.js';
import type { EventRow, SaltSource } from '../ingest/types.js';
import { META_DAY_CLOSE_LAST } from '../jobs/keys.js';
import { asyncJobs, dayGroup, syncJobs } from './jobs-storage.js';
import type { DayGroup, JobStorage } from './jobs-storage.js';
import { loadMigrations } from './migrations.js';
import type { Dialect } from './migrations.js';

export interface StoreOptions {
  /** Table prefix, `[a-z0-9_]{1,16}`. Default `zw_`. */
  prefix?: string;
}

/** The one async interface over both dialects. */
export interface Store {
  /** Applies pending migrations; returns the names applied. */
  migrate(): Promise<string[]>;
  /** Day salts shared by every process using the same database. */
  salts: SaltSource & { saltFor(day: string): Promise<Uint8Array | null> };
  insertEvent(row: EventRow): Promise<void>;
  /** Daily rollup rows of one grouping, days inclusive. */
  readRollupDay(
    app: string,
    fromDay: string,
    toDay: string,
    grouping: string,
  ): Promise<RollupDayRow[]>;
  /** Hourly rollup rows with `fromMs <= bucket < toMs`. */
  readRollupHour(
    app: string,
    fromMs: number,
    toMs: number,
  ): Promise<RollupHourRow[]>;
  /** The last closed day (`job/day_close/last`), or undefined if none. */
  lastClosedDay(): Promise<string | undefined>;
  /**
   * Raw events of `app` with `fromMs <= ts < toMs`, grouped by UTC day,
   * dimensions and visitor hash: the input of day close, for the days that
   * are not closed yet (decision 0013).
   */
  readOpenDays(
    app: string,
    fromMs: number,
    toMs: number,
  ): Promise<OpenDayGroup[]>;
  insertAccess(row: AccessRow): Promise<void>;
  /**
   * Access-log entries of `app`, newest first, with `id < before` if given
   * and only those whose `actor` and `outcome` equal the filter's.
   */
  readAccess(
    app: string,
    limit: number,
    before?: number,
    filter?: AccessFilter,
  ): Promise<StoredAccessRow[]>;
  /**
   * @internal Narrow database access for the jobs. Only `rollup` and
   * `retention` may call it: its deletes skip the watermark and day-close
   * safety gates those functions enforce.
   */
  jobs: JobStorage;
}

/** Dimension columns of a rollup row; `''` means none. */
export interface RollupDims {
  kind: string;
  name: string;
  props: string;
  referrer_host: string;
  country: string;
  device: string;
}

export interface RollupDayRow extends RollupDims {
  day: string;
  events: number;
  visitors: number | null;
}

/** One group of a not yet closed day's raw events, with its UTC day. */
export interface OpenDayGroup extends DayGroup {
  day: string;
}

export interface RollupHourRow extends RollupDims {
  bucket: number;
  events: number;
}

/** Exact-match filters of an access-log read. */
export interface AccessFilter {
  actor?: string;
  outcome?: string;
}

export interface AccessRow {
  at: number;
  app: string;
  actor: string;
  action: string;
  /** The question's shape as JSON text. */
  question: string;
  /** `answered` or the refusal code; `null` for rows older than migration 0002. */
  outcome: string | null;
}

export interface StoredAccessRow extends AccessRow {
  id: number;
}

const DIMS = 'kind, name, props, referrer_host, country, device';

type Raw = Record<string, unknown>;

// pg returns BIGINT as strings; SQLite returns numbers.
function num(v: unknown): number {
  return typeof v === 'number' ? v : Number(v);
}

function dims(r: Raw): RollupDims {
  return {
    kind: String(r.kind),
    name: String(r.name),
    props: String(r.props),
    referrer_host: String(r.referrer_host),
    country: String(r.country),
    device: String(r.device),
  };
}

function dayRow(r: Raw): RollupDayRow {
  return {
    day: String(r.day),
    ...dims(r),
    events: num(r.events),
    visitors:
      r.visitors === null || r.visitors === undefined ? null : num(r.visitors),
  };
}

function openDayRow(r: Raw): OpenDayGroup {
  return {
    ...dayGroup(r),
    day: new Date(num(r.day_ms)).toISOString().slice(0, 10),
  };
}

function hourRow(r: Raw): RollupHourRow {
  return { bucket: num(r.bucket), ...dims(r), events: num(r.events) };
}

/** The day-close marker's value; `''` (created, nothing closed) is none. */
function closedDay(row: Raw | undefined): string | undefined {
  const v = row?.value;
  return typeof v === 'string' && v !== '' ? v : undefined;
}

interface SaltRow {
  salt: Uint8Array;
}

/** A new salt for `day`, inserted only while the day is not closed. */
function saltParams(day: string): Param[] {
  return [day, randomBytes(32), Date.now(), META_DAY_CLOSE_LAST, day];
}

function bytes(v: Uint8Array): Uint8Array {
  return new Uint8Array(v);
}

function eventParams(row: EventRow) {
  return [
    row.ts,
    row.app,
    row.kind,
    row.name,
    row.props === null ? null : JSON.stringify(row.props),
    row.visitor,
    row.referrer_host,
    row.country,
    row.device,
  ];
}

function accessParams(r: AccessRow) {
  return [r.at, r.app, r.actor, r.action, r.question, r.outcome];
}

function accessRow(r: Raw): StoredAccessRow {
  return {
    id: num(r.id),
    at: num(r.at),
    app: String(r.app),
    actor: String(r.actor),
    action: String(r.action),
    question: String(r.question),
    outcome: typeof r.outcome === 'string' ? r.outcome : null,
  };
}

function sqls(prefix: string) {
  return {
    selectSalt: `SELECT salt FROM ${prefix}salt WHERE day = ?`,
    // A new salt takes the lock on the day-close marker that day close
    // holds until it commits, then inserts only for a day that is not
    // closed: a salt day close deleted cannot come back, also from another
    // process. The marker row is created as day close creates it.
    ensureMarker: `INSERT INTO ${prefix}meta (name, value, updated_at) VALUES (?, '', ?) ON CONFLICT (name) DO NOTHING`,
    lockMarker: `UPDATE ${prefix}meta SET value = value WHERE name = ?`,
    insertSalt: `INSERT INTO ${prefix}salt (day, salt, created_at) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM ${prefix}meta WHERE name = ? AND value >= ?) ON CONFLICT (day) DO NOTHING`,
    insertEvent: `INSERT INTO ${prefix}events (ts, app, kind, name, props, visitor, referrer_host, country, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    readDay: `SELECT day, ${DIMS}, events, visitors FROM ${prefix}rollup_day WHERE app = ? AND grouping = ? AND day >= ? AND day <= ?`,
    readHour: `SELECT bucket, ${DIMS}, events FROM ${prefix}rollup_hour WHERE app = ? AND bucket >= ? AND bucket < ?`,
    lastClosed: `SELECT value FROM ${prefix}meta WHERE name = ?`,
    // The same groups as day close reads, per UTC day (`ts` is ms UTC).
    readOpen: `SELECT ts - (ts % 86400000) AS day_ms, app, kind, name, props, COALESCE(referrer_host, '') AS referrer_host, COALESCE(country, '') AS country, device, visitor, COUNT(*) AS events FROM ${prefix}events WHERE app = ? AND ts >= ? AND ts < ? GROUP BY ts - (ts % 86400000), app, kind, name, props, referrer_host, country, device, visitor`,
    insertAccess: `INSERT INTO ${prefix}access_log (at, app, actor, action, question, outcome) VALUES (?, ?, ?, ?, ?, ?)`,
  };
}

/** The access-log read: conditions and parameters, `?` placeholders only. */
function readAccessSql(
  prefix: string,
  app: string,
  limit: number,
  before: number | undefined,
  filter: AccessFilter = {},
): { sql: string; params: (string | number)[] } {
  const where = ['app = ?'];
  const params: (string | number)[] = [app];
  if (before !== undefined) {
    where.push('id < ?');
    params.push(before);
  }
  if (filter.actor !== undefined) {
    where.push('actor = ?');
    params.push(filter.actor);
  }
  if (filter.outcome !== undefined) {
    where.push('outcome = ?');
    params.push(filter.outcome);
  }
  params.push(limit);
  return {
    sql: `SELECT id, at, app, actor, action, question, outcome FROM ${prefix}access_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`,
    params,
  };
}

/**
 * Store over a synchronous executor speaking `dialect`. The SQL is the
 * same for both dialects; the dialect picks the schema (migrations), and
 * whether the executor is sync or async only picks how it is driven.
 */
export function syncStore(
  db: SyncExecutor,
  dialect: Dialect,
  opts: StoreOptions = {},
): Store {
  const prefix = validatePrefix(opts.prefix ?? 'zw_');
  const q = sqls(prefix);
  const migrations = loadMigrations(dialect);
  return {
    migrate: () => Promise.resolve(migrateSync(db, prefix, migrations)),
    jobs: syncJobs(db, prefix),
    salts: {
      saltFor(day) {
        let row = db.get<SaltRow>(q.selectSalt, [day]);
        if (row === undefined) {
          db.tx(() => {
            db.run(q.ensureMarker, [META_DAY_CLOSE_LAST, Date.now()]);
            db.run(q.lockMarker, [META_DAY_CLOSE_LAST]);
            db.run(q.insertSalt, saltParams(day));
          });
          row = db.get<SaltRow>(q.selectSalt, [day]);
        }
        return Promise.resolve(row === undefined ? null : bytes(row.salt));
      },
    },
    insertEvent(row) {
      db.run(q.insertEvent, eventParams(row));
      return Promise.resolve();
    },
    readRollupDay(app, fromDay, toDay, grouping) {
      const rows = db.all<Raw>(q.readDay, [app, grouping, fromDay, toDay]);
      return Promise.resolve(rows.map(dayRow));
    },
    readRollupHour(app, fromMs, toMs) {
      const rows = db.all<Raw>(q.readHour, [app, fromMs, toMs]);
      return Promise.resolve(rows.map(hourRow));
    },
    lastClosedDay() {
      return Promise.resolve(
        closedDay(db.get<Raw>(q.lastClosed, [META_DAY_CLOSE_LAST])),
      );
    },
    readOpenDays(app, fromMs, toMs) {
      const rows = db.all<Raw>(q.readOpen, [app, fromMs, toMs]);
      return Promise.resolve(rows.map(openDayRow));
    },
    insertAccess(r) {
      db.run(q.insertAccess, accessParams(r));
      return Promise.resolve();
    },
    readAccess(app, limit, before, filter) {
      const { sql, params } = readAccessSql(prefix, app, limit, before, filter);
      const rows = db.all<Raw>(sql, params);
      return Promise.resolve(rows.map(accessRow));
    },
  };
}

/** Store over an asynchronous executor speaking `dialect`. */
export function asyncStore(
  db: AsyncExecutor,
  dialect: Dialect,
  opts: StoreOptions = {},
): Store {
  const prefix = validatePrefix(opts.prefix ?? 'zw_');
  const q = sqls(prefix);
  const migrations = loadMigrations(dialect);
  return {
    migrate: () => migrateAsync(db, prefix, migrations),
    jobs: asyncJobs(db, prefix),
    salts: {
      async saltFor(day) {
        let row = await db.get<SaltRow>(q.selectSalt, [day]);
        if (row === undefined) {
          await db.tx(async (tx) => {
            await tx.run(q.ensureMarker, [META_DAY_CLOSE_LAST, Date.now()]);
            await tx.run(q.lockMarker, [META_DAY_CLOSE_LAST]);
            await tx.run(q.insertSalt, saltParams(day));
          });
          row = await db.get<SaltRow>(q.selectSalt, [day]);
        }
        return row === undefined ? null : bytes(row.salt);
      },
    },
    async insertEvent(row) {
      await db.run(q.insertEvent, eventParams(row));
    },
    async readRollupDay(app, fromDay, toDay, grouping) {
      const rows = await db.all<Raw>(q.readDay, [
        app,
        grouping,
        fromDay,
        toDay,
      ]);
      return rows.map(dayRow);
    },
    async readRollupHour(app, fromMs, toMs) {
      const rows = await db.all<Raw>(q.readHour, [app, fromMs, toMs]);
      return rows.map(hourRow);
    },
    async lastClosedDay() {
      return closedDay(await db.get<Raw>(q.lastClosed, [META_DAY_CLOSE_LAST]));
    },
    async readOpenDays(app, fromMs, toMs) {
      const rows = await db.all<Raw>(q.readOpen, [app, fromMs, toMs]);
      return rows.map(openDayRow);
    },
    async readAccess(app, limit, before, filter) {
      const { sql, params } = readAccessSql(prefix, app, limit, before, filter);
      const rows = await db.all<Raw>(sql, params);
      return rows.map(accessRow);
    },
    async insertAccess(r) {
      await db.run(q.insertAccess, accessParams(r));
    },
  };
}

/** Store over a synchronous SQLite executor (`sqliteSync`). */
export function sqliteStore(db: SyncExecutor, opts: StoreOptions = {}): Store {
  return syncStore(db, 'sqlite', opts);
}

/** Store over an asynchronous PostgreSQL executor (`pgAsync`). */
export function postgresStore(
  db: AsyncExecutor,
  opts: StoreOptions = {},
): Store {
  return asyncStore(db, 'postgres', opts);
}
