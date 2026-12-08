import type { AsyncExecutor, Param, SyncExecutor } from '../db/types.js';

/** One hourly rollup row to write: an absolute count, never an increment. */
export interface HourRollupRow {
  app: string;
  kind: string;
  name: string;
  /** Canonical JSON (keys sorted) or `''`. */
  props: string;
  referrer_host: string;
  country: string;
  device: string;
  events: number;
}

/** One group of a day's raw events: dimensions, visitor hash and count. */
export interface DayGroup {
  app: string;
  kind: string;
  name: string;
  /** Canonical JSON (keys sorted) or `''`. */
  props: string;
  referrer_host: string;
  country: string;
  device: string;
  visitor: string | null;
  /** JSON of the events' numeric props, or `''` (decision 0017). */
  nums?: string;
  events: number;
}

/**
 * A numeric prop of one day-cell: integer sum, events, distinct visitors,
 * the largest absolute per-visitor sum and the sum of absolute per-visitor
 * sums. `total`, `top` and `absTotal` are null above 2^53 - 1.
 */
export interface DayNum {
  total: number | null;
  events: number;
  visitors: number | null;
  top: number | null;
  absTotal: number | null;
}

/** One `rollup_day` row to write: absolute values, never increments. */
export interface DayRollupRow {
  app: string;
  grouping: string;
  kind: string;
  name: string;
  props: string;
  referrer_host: string;
  country: string;
  device: string;
  events: number;
  visitors: number | null;
  /** Numeric props of this cell by key, written to `rollup_day_num`. */
  nums?: Record<string, DayNum>;
}

/**
 * What day close removes besides the salt: the closed days' raw events,
 * only their visitor hashes, or nothing.
 */
export type DayPurge = 'events' | 'hashes' | 'none';

/** What the jobs need from the database, over either dialect. */
export interface JobStorage {
  getMeta(name: string): Promise<string | undefined>;
  /** Smallest raw event `ts >= fromMs` (optionally of one app), if any. */
  firstEventAtOrAfter(
    fromMs: number,
    app?: string,
  ): Promise<number | undefined>;
  /**
   * In one transaction: aggregates the raw events of `[bucket, bucket + 1h)`,
   * upserts them into `rollup_hour` as absolute counts, then moves the meta
   * watermark `watermark` forward to `bucket` (never backwards). Returns the
   * number of rollup rows written.
   */
  rollupHour(
    bucket: number,
    watermark: string,
    now: number,
    app?: string,
  ): Promise<number>;
  /** Adds `by` to a numeric meta value, starting from 0; one statement. */
  bumpMeta(name: string, by: number, now: number): Promise<void>;
  /** Moves a numeric meta value forward only (`max`). */
  advanceMeta(name: string, value: number, now: number): Promise<void>;
  deleteRollupHourBefore(ms: number, app?: string): Promise<number>;
  /** Deletes `rollup_day` and `rollup_day_num` rows; counts `rollup_day`'s. */
  deleteRollupDayBefore(day: string, app?: string): Promise<number>;
  deleteEventsBefore(ms: number, app?: string): Promise<number>;
  /**
   * In one transaction: claims `day` by moving the meta value `marker`
   * forward to it, reads the day's raw events grouped by dimensions and
   * visitor, upserts the rows `build` makes from them into `rollup_day`,
   * deletes the salts of `day` and earlier and purges as `purge` says up to
   * the end of `day`. Returns the number of rows written, or `null` when
   * `marker` is already at or after `day` (closed by another run; nothing
   * is done).
   */
  closeDay(
    day: string,
    marker: string,
    build: (groups: DayGroup[]) => DayRollupRow[],
    purge: DayPurge,
    now: number,
  ): Promise<number | null>;
  /** Moves a `YYYY-MM-DD` meta value forward only. */
  advanceDay(name: string, day: string, now: number): Promise<void>;
  /**
   * Deletes the salts of `day` and earlier and purges as `purge` says up to
   * the end of `day`: late arrivals for days already closed.
   */
  purgeThrough(
    day: string,
    purge: DayPurge,
  ): Promise<{ salts: number; events: number }>;
  /**
   * Takes the lease `name` for `owner` until `expiresAt` when it is free,
   * released or expired at `now`; one statement, so one of several
   * concurrent callers wins. Returns whether this caller holds it.
   */
  acquireLease(
    name: string,
    owner: string,
    now: number,
    expiresAt: number,
  ): Promise<boolean>;
  /** Releases the lease `name` if `owner` still holds it. */
  releaseLease(name: string, owner: string, now: number): Promise<void>;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const DIMS = 'kind, name, props, referrer_host, country, device';

type Raw = Record<string, unknown>;

function num(v: unknown): number {
  return typeof v === 'number' ? v : Number(v);
}

/** Canonical JSON of stored props: keys sorted; `''` for none. */
export function canonicalProps(props: unknown): string {
  if (props === null || props === undefined || props === '') return '';
  const parsed: unknown = typeof props === 'string' ? JSON.parse(props) : props;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return '';
  const obj = parsed as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  if (keys.length === 0) return '';
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = obj[k];
  return JSON.stringify(out);
}

/** Merges aggregated raw groups by canonical key, sorted for stable lock order. */
function mergeGroups(rows: Raw[]): HourRollupRow[] {
  const merged = new Map<string, HourRollupRow>();
  for (const r of rows) {
    const row: HourRollupRow = {
      app: String(r.app),
      kind: String(r.kind),
      name: String(r.name),
      props: canonicalProps(r.props),
      referrer_host: String(r.referrer_host),
      country: String(r.country),
      device: String(r.device),
      events: num(r.events),
    };
    const key = JSON.stringify([
      row.app,
      row.kind,
      row.name,
      row.props,
      row.referrer_host,
      row.country,
      row.device,
    ]);
    const have = merged.get(key);
    if (have === undefined) merged.set(key, row);
    else have.events += row.events;
  }
  return [...merged.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, row]) => row);
}

function appClause(app: string | undefined): string {
  return app === undefined ? '' : ' AND app = ?';
}

function appParam(app: string | undefined): Param[] {
  return app === undefined ? [] : [app];
}

function sqls(prefix: string) {
  return {
    getMeta: `SELECT value FROM ${prefix}meta WHERE name = ?`,
    first: (app?: string) =>
      `SELECT MIN(ts) AS ts FROM ${prefix}events WHERE ts >= ?${appClause(app)}`,
    // Without `app` the query filters on `ts` alone and cannot use the
    // `(app, ts)` index.
    aggregate: (app?: string) =>
      `SELECT app, kind, name, props, COALESCE(referrer_host, '') AS referrer_host, COALESCE(country, '') AS country, device, COUNT(*) AS events FROM ${prefix}events WHERE ts >= ? AND ts < ?${appClause(app)} GROUP BY app, kind, name, props, referrer_host, country, device`,
    upsertHour: `INSERT INTO ${prefix}rollup_hour (bucket, app, ${DIMS}, events) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (app, bucket, kind, name, props, referrer_host, country, device) DO UPDATE SET events = excluded.events`,
    advance: `INSERT INTO ${prefix}meta (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = CASE WHEN CAST(${prefix}meta.value AS BIGINT) < CAST(excluded.value AS BIGINT) THEN excluded.value ELSE ${prefix}meta.value END, updated_at = excluded.updated_at`,
    bump: `INSERT INTO ${prefix}meta (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = CAST(CAST(${prefix}meta.value AS BIGINT) + CAST(excluded.value AS BIGINT) AS TEXT), updated_at = excluded.updated_at`,
    deleteHour: (app?: string) =>
      `DELETE FROM ${prefix}rollup_hour WHERE bucket < ?${appClause(app)}`,
    deleteDay: (app?: string) =>
      `DELETE FROM ${prefix}rollup_day WHERE day < ?${appClause(app)}`,
    deleteDayNum: (app?: string) =>
      `DELETE FROM ${prefix}rollup_day_num WHERE day < ?${appClause(app)}`,
    deleteEvents: (app?: string) =>
      `DELETE FROM ${prefix}events WHERE ts < ?${appClause(app)}`,
    dayGroups: `SELECT app, kind, name, props, COALESCE(referrer_host, '') AS referrer_host, COALESCE(country, '') AS country, device, visitor, COALESCE(nums, '') AS nums, COUNT(*) AS events FROM ${prefix}events WHERE ts >= ? AND ts < ? GROUP BY app, kind, name, props, referrer_host, country, device, visitor, nums`,
    // A rerun of a day leaves no keys of an earlier run behind.
    clearDayNum: `DELETE FROM ${prefix}rollup_day_num WHERE day = ?`,
    upsertDayNum: `INSERT INTO ${prefix}rollup_day_num (day, app, grouping, ${DIMS}, num_key, total, events, visitors, top, abs_total) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (app, day, grouping, kind, name, props, referrer_host, country, device, num_key) DO UPDATE SET total = excluded.total, events = excluded.events, visitors = excluded.visitors, top = excluded.top, abs_total = excluded.abs_total`,
    upsertDay: `INSERT INTO ${prefix}rollup_day (day, app, grouping, ${DIMS}, events, visitors) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (app, day, grouping, kind, name, props, referrer_host, country, device) DO UPDATE SET events = excluded.events, visitors = excluded.visitors`,
    // The marker row exists before the claim; '' sorts before every day.
    ensureMarker: `INSERT INTO ${prefix}meta (name, value, updated_at) VALUES (?, '', ?) ON CONFLICT (name) DO NOTHING`,
    // Takes the row lock: a concurrent claim of the same day waits, then
    // sees the new value and changes nothing.
    claimDay: `UPDATE ${prefix}meta SET value = ?, updated_at = ? WHERE name = ? AND (value IS NULL OR value < ?)`,
    advanceDay: `INSERT INTO ${prefix}meta (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = CASE WHEN ${prefix}meta.value IS NULL OR ${prefix}meta.value < excluded.value THEN excluded.value ELSE ${prefix}meta.value END, updated_at = excluded.updated_at`,
    deleteSalts: `DELETE FROM ${prefix}salt WHERE day <= ?`,
    // Only a free (NULL) or expired lease is taken over; `changes` is 0 else.
    acquireLease: `INSERT INTO ${prefix}meta (name, value, expires_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at, updated_at = excluded.updated_at WHERE ${prefix}meta.expires_at IS NULL OR ${prefix}meta.expires_at <= ?`,
    releaseLease: `UPDATE ${prefix}meta SET expires_at = NULL, updated_at = ? WHERE name = ? AND value = ?`,
    nullHashes: `UPDATE ${prefix}events SET visitor = NULL WHERE ts < ? AND visitor IS NOT NULL`,
  };
}

/** The end of a UTC day `YYYY-MM-DD`, exclusive, in ms. */
function dayEnd(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) + DAY_MS;
}

function dayGroup(r: Raw): DayGroup {
  return {
    app: String(r.app),
    kind: String(r.kind),
    name: String(r.name),
    props: canonicalProps(r.props),
    referrer_host: String(r.referrer_host),
    country: String(r.country),
    device: String(r.device),
    visitor: typeof r.visitor === 'string' ? r.visitor : null,
    ...(typeof r.nums === 'string' && r.nums !== '' ? { nums: r.nums } : {}),
    events: num(r.events),
  };
}

/** The `rollup_day_num` rows of one day-cell row, sorted by key. */
function dayNumParams(day: string, r: DayRollupRow): Param[][] {
  const head = dayParams(day, r).slice(0, 9);
  return Object.keys(r.nums ?? {})
    .sort()
    .map((key) => {
      const n = (r.nums ?? {})[key] as DayNum;
      return [...head, key, n.total, n.events, n.visitors, n.top, n.absTotal];
    });
}

function dayParams(day: string, r: DayRollupRow): Param[] {
  return [
    day,
    r.app,
    r.grouping,
    r.kind,
    r.name,
    r.props,
    r.referrer_host,
    r.country,
    r.device,
    r.events,
    r.visitors,
  ];
}

/** The statement that purges raw data up to an end, or none. */
function purgeSql(q: ReturnType<typeof sqls>, purge: DayPurge): string | null {
  if (purge === 'events') return q.deleteEvents();
  if (purge === 'hashes') return q.nullHashes;
  return null;
}

function hourParams(bucket: number, r: HourRollupRow): Param[] {
  return [
    bucket,
    r.app,
    r.kind,
    r.name,
    r.props,
    r.referrer_host,
    r.country,
    r.device,
    r.events,
  ];
}

function firstTs(row: Raw | undefined): number | undefined {
  return row === undefined || row.ts === null || row.ts === undefined
    ? undefined
    : num(row.ts);
}

/** Jobs over a synchronous executor of either dialect. */
export function syncJobs(db: SyncExecutor, prefix: string): JobStorage {
  const q = sqls(prefix);
  return {
    getMeta: (name) =>
      Promise.resolve(
        db.get<Raw>(q.getMeta, [name])?.value as string | undefined,
      ),
    firstEventAtOrAfter: (from, app) =>
      Promise.resolve(
        firstTs(db.get<Raw>(q.first(app), [from, ...appParam(app)])),
      ),
    rollupHour(bucket, watermark, now, app) {
      return Promise.resolve(
        db.tx(() => {
          const groups = db.all<Raw>(q.aggregate(app), [
            bucket,
            bucket + HOUR_MS,
            ...appParam(app),
          ]);
          const rows = mergeGroups(groups);
          for (const r of rows) db.run(q.upsertHour, hourParams(bucket, r));
          db.run(q.advance, [watermark, String(bucket), now]);
          return rows.length;
        }),
      );
    },
    bumpMeta(name, by, now) {
      db.run(q.bump, [name, String(by), now]);
      return Promise.resolve();
    },
    advanceMeta(name, value, now) {
      db.run(q.advance, [name, String(value), now]);
      return Promise.resolve();
    },
    deleteRollupHourBefore: (ms, app) =>
      Promise.resolve(
        db.run(q.deleteHour(app), [ms, ...appParam(app)]).changes,
      ),
    deleteRollupDayBefore(day, app) {
      db.run(q.deleteDayNum(app), [day, ...appParam(app)]);
      return Promise.resolve(
        db.run(q.deleteDay(app), [day, ...appParam(app)]).changes,
      );
    },
    deleteEventsBefore: (ms, app) =>
      Promise.resolve(
        db.run(q.deleteEvents(app), [ms, ...appParam(app)]).changes,
      ),
    closeDay(day, marker, build, purge, now) {
      return Promise.resolve(
        db.tx(() => {
          db.run(q.ensureMarker, [marker, now]);
          if (db.run(q.claimDay, [day, now, marker, day]).changes === 0)
            return null;
          const end = dayEnd(day);
          const groups = db.all<Raw>(q.dayGroups, [end - DAY_MS, end]);
          const rows = build(groups.map(dayGroup));
          db.run(q.clearDayNum, [day]);
          for (const r of rows) {
            db.run(q.upsertDay, dayParams(day, r));
            for (const n of dayNumParams(day, r)) db.run(q.upsertDayNum, n);
          }
          db.run(q.deleteSalts, [day]);
          const sql = purgeSql(q, purge);
          if (sql !== null) db.run(sql, [end]);
          return rows.length;
        }),
      );
    },
    advanceDay(name, day, now) {
      db.run(q.advanceDay, [name, day, now]);
      return Promise.resolve();
    },
    purgeThrough(day, purge) {
      const salts = db.run(q.deleteSalts, [day]).changes;
      const sql = purgeSql(q, purge);
      const events = sql === null ? 0 : db.run(sql, [dayEnd(day)]).changes;
      return Promise.resolve({ salts, events });
    },
    acquireLease(name, owner, now, expiresAt) {
      return Promise.resolve(
        db.run(q.acquireLease, [name, owner, expiresAt, now, now]).changes ===
          1,
      );
    },
    releaseLease(name, owner, now) {
      db.run(q.releaseLease, [now, name, owner]);
      return Promise.resolve();
    },
  };
}

/** Jobs over an asynchronous executor of either dialect. */
export function asyncJobs(db: AsyncExecutor, prefix: string): JobStorage {
  const q = sqls(prefix);
  return {
    async getMeta(name) {
      return (await db.get<Raw>(q.getMeta, [name]))?.value as
        string | undefined;
    },
    async firstEventAtOrAfter(from, app) {
      return firstTs(await db.get<Raw>(q.first(app), [from, ...appParam(app)]));
    },
    rollupHour(bucket, watermark, now, app) {
      return db.tx(async (tx) => {
        const groups = await tx.all<Raw>(q.aggregate(app), [
          bucket,
          bucket + HOUR_MS,
          ...appParam(app),
        ]);
        const rows = mergeGroups(groups);
        for (const r of rows) await tx.run(q.upsertHour, hourParams(bucket, r));
        await tx.run(q.advance, [watermark, String(bucket), now]);
        return rows.length;
      });
    },
    async bumpMeta(name, by, now) {
      await db.run(q.bump, [name, String(by), now]);
    },
    async advanceMeta(name, value, now) {
      await db.run(q.advance, [name, String(value), now]);
    },
    async deleteRollupHourBefore(ms, app) {
      return (await db.run(q.deleteHour(app), [ms, ...appParam(app)])).changes;
    },
    async deleteRollupDayBefore(day, app) {
      await db.run(q.deleteDayNum(app), [day, ...appParam(app)]);
      return (await db.run(q.deleteDay(app), [day, ...appParam(app)])).changes;
    },
    async deleteEventsBefore(ms, app) {
      return (await db.run(q.deleteEvents(app), [ms, ...appParam(app)]))
        .changes;
    },
    closeDay(day, marker, build, purge, now) {
      return db.tx(async (tx) => {
        await tx.run(q.ensureMarker, [marker, now]);
        if ((await tx.run(q.claimDay, [day, now, marker, day])).changes === 0)
          return null;
        const end = dayEnd(day);
        const groups = await tx.all<Raw>(q.dayGroups, [end - DAY_MS, end]);
        const rows = build(groups.map(dayGroup));
        await tx.run(q.clearDayNum, [day]);
        for (const r of rows) {
          await tx.run(q.upsertDay, dayParams(day, r));
          for (const n of dayNumParams(day, r)) await tx.run(q.upsertDayNum, n);
        }
        await tx.run(q.deleteSalts, [day]);
        const sql = purgeSql(q, purge);
        if (sql !== null) await tx.run(sql, [end]);
        return rows.length;
      });
    },
    async advanceDay(name, day, now) {
      await db.run(q.advanceDay, [name, day, now]);
    },
    async purgeThrough(day, purge) {
      const salts = (await db.run(q.deleteSalts, [day])).changes;
      const sql = purgeSql(q, purge);
      const events =
        sql === null ? 0 : (await db.run(sql, [dayEnd(day)])).changes;
      return { salts, events };
    },
    async acquireLease(name, owner, now, expiresAt) {
      return (
        (await db.run(q.acquireLease, [name, owner, expiresAt, now, now]))
          .changes === 1
      );
    },
    async releaseLease(name, owner, now) {
      await db.run(q.releaseLease, [now, name, owner]);
    },
  };
}
