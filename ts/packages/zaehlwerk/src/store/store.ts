import { randomBytes } from 'node:crypto';
import { migrateAsync, migrateSync } from '../db/migrate.js';
import { validatePrefix } from '../db/prefix.js';
import type { AsyncExecutor, Param, SyncExecutor } from '../db/types.js';
import type { EventRow, SaltSource } from '../ingest/types.js';
import { META_DAY_CLOSE_LAST } from '../jobs/keys.js';
import { asyncJobs, syncJobs } from './jobs-storage.js';
import type { JobStorage } from './jobs-storage.js';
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
   * Records one Web Vitals sample (decision 0018): adds 1 to the bucket of
   * each value, notes `visitor` for the cell and counts it once. Only while
   * `day` is not closed, under the day-close marker lock; returns `false`
   * when it is closed and nothing was written.
   */
  insertVitals(sample: VitalsSample): Promise<boolean>;
  /** Web Vitals histograms and visitor counts of one metric, closed days only. */
  readVitals(
    app: string,
    fromDay: string,
    toDay: string,
    metric: string,
  ): Promise<VitalsRows>;
  /**
   * @internal Narrow database access for the jobs. Only `rollup` and
   * `retention` may call it: its deletes skip the watermark and day-close
   * safety gates those functions enforce.
   */
  jobs: JobStorage;
}

/** One Web Vitals sample: a bucket per metric, already bucketed. */
export interface VitalsSample {
  day: string;
  app: string;
  route: string;
  /** The daily visitor hash; kept only until day close. */
  visitor: string;
  values: { metric: string; bucket: number }[];
}

export interface VitalsRows {
  buckets: { day: string; route: string; bucket: number; samples: number }[];
  visitors: { day: string; route: string; visitors: number }[];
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

function hourRow(r: Raw): RollupHourRow {
  return { bucket: num(r.bucket), ...dims(r), events: num(r.events) };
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

function vitalsParams(
  app: string,
  metric: string,
  fromDay: string,
  toDay: string,
): Param[] {
  return [app, metric, fromDay, toDay, META_DAY_CLOSE_LAST];
}

function vitalsRows(buckets: Raw[], visitors: Raw[]): VitalsRows {
  return {
    buckets: buckets.map((r) => ({
      day: String(r.day),
      route: String(r.route),
      bucket: num(r.bucket),
      samples: num(r.samples),
    })),
    visitors: visitors.map((r) => ({
      day: String(r.day),
      route: String(r.route),
      visitors: num(r.visitors),
    })),
  };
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
    insertAccess: `INSERT INTO ${prefix}access_log (at, app, actor, action, question, outcome) VALUES (?, ?, ?, ?, ?, ?)`,
    // Web Vitals (decision 0018): written under the marker lock like a
    // salt, so a closed day's histogram never changes.
    dayClosed: `SELECT 1 AS closed FROM ${prefix}meta WHERE name = ? AND value >= ?`,
    insertSeen: `INSERT INTO ${prefix}vitals_seen (day, app, route, metric, visitor) VALUES (?, ?, ?, ?, ?) ON CONFLICT (day, app, route, metric, visitor) DO NOTHING`,
    bumpVisitors: `INSERT INTO ${prefix}vitals_visitors (app, day, route, metric, visitors) VALUES (?, ?, ?, ?, 1) ON CONFLICT (app, day, route, metric) DO UPDATE SET visitors = ${prefix}vitals_visitors.visitors + 1`,
    bumpSamples: `INSERT INTO ${prefix}vitals (app, day, route, metric, bucket, samples) VALUES (?, ?, ?, ?, ?, 1) ON CONFLICT (app, day, route, metric, bucket) DO UPDATE SET samples = ${prefix}vitals.samples + 1`,
    readVitals: `SELECT day, route, bucket, samples FROM ${prefix}vitals WHERE app = ? AND metric = ? AND day >= ? AND day <= ? AND day <= (SELECT value FROM ${prefix}meta WHERE name = ?)`,
    readVitalsVisitors: `SELECT day, route, visitors FROM ${prefix}vitals_visitors WHERE app = ? AND metric = ? AND day >= ? AND day <= ? AND day <= (SELECT value FROM ${prefix}meta WHERE name = ?)`,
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
    insertAccess(r) {
      db.run(q.insertAccess, accessParams(r));
      return Promise.resolve();
    },
    readAccess(app, limit, before, filter) {
      const { sql, params } = readAccessSql(prefix, app, limit, before, filter);
      const rows = db.all<Raw>(sql, params);
      return Promise.resolve(rows.map(accessRow));
    },
    insertVitals(v) {
      const written = db.tx(() => {
        db.run(q.ensureMarker, [META_DAY_CLOSE_LAST, Date.now()]);
        db.run(q.lockMarker, [META_DAY_CLOSE_LAST]);
        if (db.get(q.dayClosed, [META_DAY_CLOSE_LAST, v.day]) !== undefined)
          return false;
        for (const { metric, bucket } of v.values) {
          const cell = [v.app, v.day, v.route, metric];
          const seen = [v.day, v.app, v.route, metric, v.visitor];
          if (db.run(q.insertSeen, seen).changes > 0)
            db.run(q.bumpVisitors, cell);
          db.run(q.bumpSamples, [...cell, bucket]);
        }
        return true;
      });
      return Promise.resolve(written);
    },
    readVitals(app, fromDay, toDay, metric) {
      const params = vitalsParams(app, metric, fromDay, toDay);
      return Promise.resolve(
        vitalsRows(
          db.all<Raw>(q.readVitals, params),
          db.all<Raw>(q.readVitalsVisitors, params),
        ),
      );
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
    async readAccess(app, limit, before, filter) {
      const { sql, params } = readAccessSql(prefix, app, limit, before, filter);
      const rows = await db.all<Raw>(sql, params);
      return rows.map(accessRow);
    },
    async insertAccess(r) {
      await db.run(q.insertAccess, accessParams(r));
    },
    insertVitals(v) {
      return db.tx(async (tx) => {
        await tx.run(q.ensureMarker, [META_DAY_CLOSE_LAST, Date.now()]);
        await tx.run(q.lockMarker, [META_DAY_CLOSE_LAST]);
        const closed = [META_DAY_CLOSE_LAST, v.day];
        if ((await tx.get(q.dayClosed, closed)) !== undefined) return false;
        for (const { metric, bucket } of v.values) {
          const cell = [v.app, v.day, v.route, metric];
          const seen = [v.day, v.app, v.route, metric, v.visitor];
          if ((await tx.run(q.insertSeen, seen)).changes > 0)
            await tx.run(q.bumpVisitors, cell);
          await tx.run(q.bumpSamples, [...cell, bucket]);
        }
        return true;
      });
    },
    async readVitals(app, fromDay, toDay, metric) {
      const params = vitalsParams(app, metric, fromDay, toDay);
      return vitalsRows(
        await db.all<Raw>(q.readVitals, params),
        await db.all<Raw>(q.readVitalsVisitors, params),
      );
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
