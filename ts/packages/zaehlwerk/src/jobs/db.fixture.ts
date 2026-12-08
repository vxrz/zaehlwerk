import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { afterAll, afterEach } from 'vitest';
import {
  dropMysqlTables,
  endMysqlPools,
  mysqlExecutor,
  mysqlServers,
} from '../db/mysql.fixture.js';
import { pgAsync } from '../db/pg.js';
import { pgSyncBridge } from '../db/pg-sync.fixture.js';
import { sqliteAsync } from '../db/sqlite-async.fixture.js';
import { sqliteSync } from '../db/sqlite.js';
import type { Param } from '../db/types.js';
import type { EventRow } from '../ingest/index.js';
import {
  asyncStore,
  mysqlStore,
  postgresStore,
  sqliteStore,
  syncStore,
} from '../store/index.js';
import type { Store } from '../store/index.js';

/** A migrated store on a fresh database, with raw access for checks. */
export interface Db {
  store: Store;
  /** A second store on the same database, for concurrent runs. */
  other(): Store;
  prefix: string;
  run(sql: string, params?: Param[]): Promise<void>;
  all(sql: string): Promise<Record<string, unknown>[]>;
  /** The names of this store's tables. */
  tables(): Promise<string[]>;
  /** The `grouping` column as raw SQL names it: a reserved word in MySQL. */
  grouping: string;
}

const names = (rows: Record<string, unknown>[]) =>
  rows.map((r) => String(r.name));
const SQLITE_TABLES = `SELECT name FROM sqlite_master WHERE type = 'table'`;
const pgTables = (prefix: string) =>
  `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, 14) = '${prefix}'`;
const mysqlTables = (prefix: string) =>
  `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND LEFT(table_name, 14) = '${prefix}'`;

export const APP = 'steward';
export const HOUR = 3_600_000;
export const T = (iso: string) => Date.parse(iso);

const pgUrl = process.env.ZW_TEST_PG_URL;
const pool =
  pgUrl === undefined ? undefined : new pg.Pool({ connectionString: pgUrl });
const cleanups: (() => Promise<void>)[] = [];

/** Registers the hooks that drop test tables and close the pool. */
export function useDbs(): void {
  afterEach(async () => {
    for (const c of cleanups.splice(0)) await c();
  });
  afterAll(async () => {
    await pool?.end();
    await endMysqlPools();
  });
}

async function sqliteDb(): Promise<Db> {
  const ex = sqliteSync(new DatabaseSync(':memory:'));
  const store = sqliteStore(ex);
  await store.migrate();
  return {
    store,
    other: () => sqliteStore(ex),
    prefix: 'zw_',
    grouping: 'grouping',
    run: (sql, params) => {
      ex.run(sql, params);
      return Promise.resolve();
    },
    all: (sql) => Promise.resolve(ex.all(sql)),
    tables: () => Promise.resolve(names(ex.all(SQLITE_TABLES))),
  };
}

async function postgresDb(): Promise<Db> {
  if (pool === undefined) throw new Error('ZW_TEST_PG_URL is not set');
  const ex = pgAsync(pool);
  const prefix = `t${randomBytes(6).toString('hex')}_`;
  const store = postgresStore(ex, { prefix });
  await store.migrate();
  cleanups.push(async () => {
    const rows = await ex.all<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, 14) = '${prefix}'`,
    );
    for (const r of rows) await ex.run(`DROP TABLE IF EXISTS ${r.table_name}`);
  });
  return {
    store,
    other: () => postgresStore(pgAsync(pool), { prefix }),
    prefix,
    grouping: 'grouping',
    run: async (sql, params) => {
      await ex.run(sql, params);
    },
    all: (sql) => ex.all(sql),
    tables: async () => names(await ex.all(pgTables(prefix))),
  };
}

/** SQLite behind an asynchronous executor, `dialect: 'sqlite'`. */
async function sqliteAsyncDb(): Promise<Db> {
  const sync = sqliteSync(new DatabaseSync(':memory:'));
  const ex = sqliteAsync(sync);
  const store = asyncStore(ex, 'sqlite');
  await store.migrate();
  return {
    store,
    other: () => asyncStore(ex, 'sqlite'),
    prefix: 'zw_',
    grouping: 'grouping',
    run: async (sql, params) => {
      await ex.run(sql, params);
    },
    all: (sql) => ex.all(sql),
    tables: async () => names(await ex.all(SQLITE_TABLES)),
  };
}

/** PostgreSQL behind a synchronous executor, `dialect: 'postgres'`. */
async function postgresSyncDb(): Promise<Db> {
  if (pgUrl === undefined) throw new Error('ZW_TEST_PG_URL is not set');
  const ex = pgSyncBridge(pgUrl);
  const prefix = `t${randomBytes(6).toString('hex')}_`;
  const store = syncStore(ex, 'postgres', { prefix });
  await store.migrate();
  cleanups.push(async () => {
    const rows = ex.all<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, 14) = '${prefix}'`,
    );
    for (const r of rows) ex.run(`DROP TABLE IF EXISTS ${r.table_name}`);
    await ex.close();
  });
  return {
    store,
    other: () => syncStore(ex, 'postgres', { prefix }),
    prefix,
    grouping: 'grouping',
    run: (sql, params) => {
      ex.run(sql, params);
      return Promise.resolve();
    },
    all: (sql) => Promise.resolve(ex.all(sql)),
    tables: () => Promise.resolve(names(ex.all(pgTables(prefix)))),
  };
}

/** MySQL or MariaDB through mysql2, `dialect: 'mysql'`. */
function mysqlDb(url: string | undefined): () => Promise<Db> {
  return async () => {
    if (url === undefined) throw new Error('no MySQL URL is set');
    const ex = mysqlExecutor(url);
    const prefix = `t${randomBytes(6).toString('hex')}_`;
    const store = mysqlStore(ex, { prefix });
    await store.migrate();
    cleanups.push(() => dropMysqlTables(ex, prefix));
    return {
      store,
      other: () => mysqlStore(mysqlExecutor(url), { prefix }),
      prefix,
      grouping: '`grouping`',
      run: async (sql, params) => {
        await ex.run(sql, params);
      },
      all: (sql) => ex.all(sql),
      tables: async () => names(await ex.all(mysqlTables(prefix))),
    };
  };
}

/** `[label, fresh database, skip]` for `describe.each`. */
export const backends: [string, () => Promise<Db>, boolean][] = [
  ['sqlite (in memory)', sqliteDb, false],
  ['postgres', postgresDb, pgUrl === undefined],
  ['sqlite (async executor)', sqliteAsyncDb, false],
  ['postgres (sync executor)', postgresSyncDb, pgUrl === undefined],
  ...mysqlServers.map(
    ({ label, url }): [string, () => Promise<Db>, boolean] => [
      label,
      mysqlDb(url),
      url === undefined,
    ],
  ),
];

export function ev(ts: number, extra: Partial<EventRow> = {}): EventRow {
  return {
    ts,
    app: APP,
    kind: 'view',
    name: '/processes',
    props: null,
    visitor: 'v1',
    referrer_host: null,
    country: null,
    device: 'desktop',
    ...extra,
  };
}

export async function add(
  db: Db,
  ts: number,
  n = 1,
  extra: Partial<EventRow> = {},
): Promise<void> {
  for (let i = 0; i < n; i++) await db.store.insertEvent(ev(ts, extra));
}

export async function meta(db: Db, name: string): Promise<unknown> {
  const rows = await db.all(
    `SELECT value FROM ${db.prefix}meta WHERE name = '${name}'`,
  );
  return rows[0]?.value;
}

export async function setMeta(
  db: Db,
  name: string,
  value: string,
): Promise<void> {
  await db.run(
    `INSERT INTO ${db.prefix}meta (name, value, updated_at) VALUES (?, ?, ?)`,
    [name, value, 0],
  );
}

export async function count(db: Db, table: string): Promise<number> {
  const rows = await db.all(`SELECT COUNT(*) AS n FROM ${db.prefix}${table}`);
  return Number(rows[0]?.n);
}
