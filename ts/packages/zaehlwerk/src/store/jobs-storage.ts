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
  /** Moves a numeric meta value forward only (`max`). */
  advanceMeta(name: string, value: number, now: number): Promise<void>;
  deleteRollupHourBefore(ms: number, app?: string): Promise<number>;
  deleteRollupDayBefore(day: string, app?: string): Promise<number>;
  deleteEventsBefore(ms: number, app?: string): Promise<number>;
}

const HOUR_MS = 3_600_000;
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
    deleteHour: (app?: string) =>
      `DELETE FROM ${prefix}rollup_hour WHERE bucket < ?${appClause(app)}`,
    deleteDay: (app?: string) =>
      `DELETE FROM ${prefix}rollup_day WHERE day < ?${appClause(app)}`,
    deleteEvents: (app?: string) =>
      `DELETE FROM ${prefix}events WHERE ts < ?${appClause(app)}`,
  };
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

export function sqliteJobs(db: SyncExecutor, prefix: string): JobStorage {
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
    advanceMeta(name, value, now) {
      db.run(q.advance, [name, String(value), now]);
      return Promise.resolve();
    },
    deleteRollupHourBefore: (ms, app) =>
      Promise.resolve(
        db.run(q.deleteHour(app), [ms, ...appParam(app)]).changes,
      ),
    deleteRollupDayBefore: (day, app) =>
      Promise.resolve(
        db.run(q.deleteDay(app), [day, ...appParam(app)]).changes,
      ),
    deleteEventsBefore: (ms, app) =>
      Promise.resolve(
        db.run(q.deleteEvents(app), [ms, ...appParam(app)]).changes,
      ),
  };
}

export function postgresJobs(db: AsyncExecutor, prefix: string): JobStorage {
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
    async advanceMeta(name, value, now) {
      await db.run(q.advance, [name, String(value), now]);
    },
    async deleteRollupHourBefore(ms, app) {
      return (await db.run(q.deleteHour(app), [ms, ...appParam(app)])).changes;
    },
    async deleteRollupDayBefore(day, app) {
      return (await db.run(q.deleteDay(app), [day, ...appParam(app)])).changes;
    },
    async deleteEventsBefore(ms, app) {
      return (await db.run(q.deleteEvents(app), [ms, ...appParam(app)]))
        .changes;
    },
  };
}
