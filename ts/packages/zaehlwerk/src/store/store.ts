import { randomBytes } from 'node:crypto';
import { migrateAsync, migrateSync } from '../db/migrate.js';
import { validatePrefix } from '../db/prefix.js';
import type { AsyncExecutor, SyncExecutor } from '../db/types.js';
import type { EventRow, SaltSource } from '../ingest/types.js';
import { postgresJobs, sqliteJobs } from './jobs-storage.js';
import type { JobStorage } from './jobs-storage.js';
import { loadMigrations } from './migrations.js';

export interface StoreOptions {
  /** Table prefix, `[a-z0-9_]{1,16}`. Default `zw_`. */
  prefix?: string;
}

/** The one async interface over both dialects. */
export interface Store {
  /** Applies pending migrations; returns the names applied. */
  migrate(): Promise<string[]>;
  /** Day salts shared by every process using the same database. */
  salts: SaltSource & { saltFor(day: string): Promise<Uint8Array> };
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
  /** Access-log entries of `app`, newest first, with `id < before` if given. */
  readAccess(
    app: string,
    limit: number,
    before?: number,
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

export interface RollupHourRow extends RollupDims {
  bucket: number;
  events: number;
}

export interface AccessRow {
  at: number;
  app: string;
  actor: string;
  action: string;
  /** The question's shape as JSON text. */
  question: string;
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

function accessRow(r: Raw): StoredAccessRow {
  return {
    id: num(r.id),
    at: num(r.at),
    app: String(r.app),
    actor: String(r.actor),
    action: String(r.action),
    question: String(r.question),
  };
}

function sqls(prefix: string) {
  return {
    selectSalt: `SELECT salt FROM ${prefix}salt WHERE day = ?`,
    insertSalt: `INSERT INTO ${prefix}salt (day, salt, created_at) VALUES (?, ?, ?) ON CONFLICT (day) DO NOTHING`,
    insertEvent: `INSERT INTO ${prefix}events (ts, app, kind, name, props, visitor, referrer_host, country, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    readDay: `SELECT day, ${DIMS}, events, visitors FROM ${prefix}rollup_day WHERE app = ? AND grouping = ? AND day >= ? AND day <= ?`,
    readHour: `SELECT bucket, ${DIMS}, events FROM ${prefix}rollup_hour WHERE app = ? AND bucket >= ? AND bucket < ?`,
    readAccess: `SELECT id, at, app, actor, action, question FROM ${prefix}access_log WHERE app = ? ORDER BY id DESC LIMIT ?`,
    readAccessBefore: `SELECT id, at, app, actor, action, question FROM ${prefix}access_log WHERE app = ? AND id < ? ORDER BY id DESC LIMIT ?`,
    insertAccess: `INSERT INTO ${prefix}access_log (at, app, actor, action, question) VALUES (?, ?, ?, ?, ?)`,
  };
}

/** Store over a synchronous SQLite executor (`sqliteSync`). */
export function sqliteStore(db: SyncExecutor, opts: StoreOptions = {}): Store {
  const prefix = validatePrefix(opts.prefix ?? 'zw_');
  const q = sqls(prefix);
  const migrations = loadMigrations('sqlite');
  return {
    migrate: () => Promise.resolve(migrateSync(db, prefix, migrations)),
    jobs: sqliteJobs(db, prefix),
    salts: {
      saltFor(day) {
        let row = db.get<SaltRow>(q.selectSalt, [day]);
        if (row === undefined) {
          db.run(q.insertSalt, [day, randomBytes(32), Date.now()]);
          row = db.get<SaltRow>(q.selectSalt, [day]);
        }
        if (row === undefined) throw new Error('salt row missing after insert');
        return Promise.resolve(bytes(row.salt));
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
      db.run(q.insertAccess, [r.at, r.app, r.actor, r.action, r.question]);
      return Promise.resolve();
    },
    readAccess(app, limit, before) {
      const rows =
        before === undefined
          ? db.all<Raw>(q.readAccess, [app, limit])
          : db.all<Raw>(q.readAccessBefore, [app, before, limit]);
      return Promise.resolve(rows.map(accessRow));
    },
  };
}

/** Store over an asynchronous PostgreSQL executor (`pgAsync`). */
export function postgresStore(
  db: AsyncExecutor,
  opts: StoreOptions = {},
): Store {
  const prefix = validatePrefix(opts.prefix ?? 'zw_');
  const q = sqls(prefix);
  const migrations = loadMigrations('postgres');
  return {
    migrate: () => migrateAsync(db, prefix, migrations),
    jobs: postgresJobs(db, prefix),
    salts: {
      async saltFor(day) {
        let row = await db.get<SaltRow>(q.selectSalt, [day]);
        if (row === undefined) {
          await db.run(q.insertSalt, [day, randomBytes(32), Date.now()]);
          row = await db.get<SaltRow>(q.selectSalt, [day]);
        }
        if (row === undefined) throw new Error('salt row missing after insert');
        return bytes(row.salt);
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
    async readAccess(app, limit, before) {
      const rows =
        before === undefined
          ? await db.all<Raw>(q.readAccess, [app, limit])
          : await db.all<Raw>(q.readAccessBefore, [app, before, limit]);
      return rows.map(accessRow);
    },
    async insertAccess(r) {
      await db.run(q.insertAccess, [
        r.at,
        r.app,
        r.actor,
        r.action,
        r.question,
      ]);
    },
  };
}
