import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { loadProfiles } from '../profiles.js';
import { createQuery } from '../query/index.js';
import { loadMigrations } from '../store/migrations.js';
import { mysqlCollation, sqliteStore } from '../store/store.js';
import { toExecutor } from './index.js';
import { migrateAsync, migrateSync, splitStatements } from './migrate.js';
import {
  dropMysqlTables,
  endMysqlPools,
  mysqlExecutor,
  mysqlServers,
} from './mysql.fixture.js';
import { mysqlAsync } from './mysql.js';
import { pgAsync } from './pg.js';
import { StoreError, validatePrefix } from './prefix.js';
import { sqliteSync } from './sqlite.js';
import type { Param, RunResult, SyncExecutor } from './types.js';

const pgUrl = process.env.ZW_TEST_PG_URL;
const pool =
  pgUrl === undefined ? undefined : new pg.Pool({ connectionString: pgUrl });
afterAll(async () => {
  await pool?.end();
  await endMysqlPools();
});

interface MetaRow {
  name: string;
  value: string | null;
  expires_at: number | null;
  updated_at: number | string;
}

/** The rows Laufzettel's migrator left for each migration (verified against it). */
function expectInitRows(rows: MetaRow[], before: number, after: number) {
  expect(rows).toHaveLength(2);
  const sorted = [...rows].sort((a, b) => (a.name < b.name ? -1 : 1));
  const names = [
    'migration/0001_zw_init',
    'migration/0002_zw_access_log_outcome',
  ];
  sorted.forEach((row, i) => {
    expect(Object.keys(row).sort()).toEqual([
      'expires_at',
      'name',
      'updated_at',
      'value',
    ]);
    expect(row.name).toBe(names[i]);
    expect(row.value).toBe('applied');
    expect(row.expires_at).toBeNull();
    const at = Number(row.updated_at); // BIGINT is a string in pg
    expect(Number.isInteger(at)).toBe(true);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(after);
  });
}

/** The expression a migration stamps its meta row with. */
function stampExpression(sql: string): string {
  const m = /'applied', (.+)\)\s*ON CONFLICT/.exec(sql);
  if (m?.[1] === undefined) throw new Error('no stamp in migration');
  return m[1];
}

/** 2 000 consecutive milliseconds around a fixed instant. */
const INSTANTS = Array.from(
  { length: 2000 },
  (_, i) => Date.UTC(2026, 11, 6, 13, 2, 23, 0) + i,
);

describe('migration stamps are the exact millisecond', () => {
  // Integer ms UTC, as Date.now() gives it. Truncating SQLite's floating
  // julianday lost a millisecond for about half of all instants.
  it('sqlite', () => {
    const db = new DatabaseSync(':memory:');
    for (const m of loadMigrations('sqlite')) {
      const expr = stampExpression(m.sql).replace(
        "julianday('now')",
        'julianday(?)',
      );
      const stmt = db.prepare(`SELECT ${expr} AS at`);
      const wrong = INSTANTS.filter((ms) => {
        const text = new Date(ms).toISOString().slice(0, 23).replace('T', ' ');
        return (stmt.get(text) as { at: number }).at !== ms;
      });
      expect(wrong, m.name).toEqual([]);
    }
  });

  it.skipIf(pool === undefined)('postgres', async () => {
    if (pool === undefined) return;
    for (const m of loadMigrations('postgres')) {
      const expr = stampExpression(m.sql).replace(
        'clock_timestamp()',
        '$1::timestamptz',
      );
      // Exactly on the millisecond, and 0.9 ms past it (rounding would
      // give the next one).
      const cases = INSTANTS.slice(0, 200).flatMap<[number, string]>((ms) => [
        [ms, '000'],
        [ms, '900'],
      ]);
      for (const [ms, micros] of cases) {
        const at = new Date(ms).toISOString().replace('Z', `${micros}+00`);
        const { rows } = await pool.query<{ at: string }>(
          `SELECT ${expr} AS at`,
          [at],
        );
        expect(Number(rows[0]?.at), `${m.name} at ${at}`).toBe(ms);
      }
    }
  });
});

describe('migrator meta rows', () => {
  it('sqlite: writes migration/<name> = applied with integer ms', () => {
    const ex = sqliteSync(new DatabaseSync(':memory:'));
    const before = Date.now();
    expect(migrateSync(ex, 'zw_', loadMigrations('sqlite'))).toEqual([
      '0001_zw_init',
      '0002_zw_access_log_outcome',
    ]);
    expectInitRows(
      ex.all<MetaRow>('SELECT * FROM zw_meta'),
      before,
      Date.now(),
    );
  });

  it('sqlite: a database migrated before is left alone', () => {
    const ex = sqliteSync(new DatabaseSync(':memory:'));
    const migrations = loadMigrations('sqlite');
    migrateSync(ex, 'zw_', migrations);
    const first = ex.all('SELECT * FROM zw_meta');
    expect(migrateSync(ex, 'zw_', migrations)).toEqual([]);
    expect(ex.all('SELECT * FROM zw_meta')).toEqual(first);
  });

  it('sqlite: a hand-made meta row (old code) means nothing re-runs', () => {
    const ex = sqliteSync(new DatabaseSync(':memory:'));
    ex.run(
      'CREATE TABLE zw_meta (name TEXT NOT NULL PRIMARY KEY, value TEXT, expires_at INTEGER, updated_at INTEGER NOT NULL)',
    );
    ex.run(
      "INSERT INTO zw_meta (name, value, updated_at) VALUES ('migration/0001_zw_init', 'applied', 1)",
    );
    // Only 0001 is marked: a later migration would need the real tables.
    expect(
      migrateSync(ex, 'zw_', loadMigrations('sqlite').slice(0, 1)),
    ).toEqual([]);
    expect(
      ex.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE name = 'zw_events'",
      ),
    ).toEqual([]);
  });

  it.skipIf(pool === undefined)(
    'postgres: writes migration/<name> = applied with integer ms',
    async () => {
      if (pool === undefined) return;
      const ex = pgAsync(pool);
      const prefix = `t${randomBytes(6).toString('hex')}_`;
      const before = Date.now();
      try {
        expect(
          await migrateAsync(ex, prefix, loadMigrations('postgres')),
        ).toEqual(['0001_zw_init', '0002_zw_access_log_outcome']);
        expectInitRows(
          await ex.all<MetaRow>(`SELECT * FROM ${prefix}meta`),
          before,
          Date.now(),
        );
        expect(
          await migrateAsync(ex, prefix, loadMigrations('postgres')),
        ).toEqual([]);
      } finally {
        for (const t of [
          'events',
          'salt',
          'rollup_hour',
          'rollup_day',
          'access_log',
          'meta',
        ]) {
          await ex.run(`DROP TABLE IF EXISTS ${prefix}${t}`);
        }
      }
    },
  );

  it('applies migrations in name order and skips applied ones', () => {
    const ex = sqliteSync(new DatabaseSync(':memory:'));
    const make = (name: string) => ({
      name,
      sql: `CREATE TABLE IF NOT EXISTS {{prefix}}meta (name TEXT NOT NULL PRIMARY KEY, value TEXT, expires_at INTEGER, updated_at INTEGER NOT NULL);
INSERT INTO {{prefix}}meta (name, value, updated_at) VALUES ('migration/${name}', 'applied', 1);
`,
    });
    const all = [make('0002_b'), make('0001_a')];
    expect(migrateSync(ex, 'x_', all)).toEqual(['0001_a', '0002_b']);
    expect(migrateSync(ex, 'x_', all)).toEqual([]);
  });

  it('rolls a failing migration back', () => {
    const ex = sqliteSync(new DatabaseSync(':memory:'));
    const bad = {
      name: '0001_bad',
      sql: 'CREATE TABLE {{prefix}}a (x);\nBOOM;\n',
    };
    expect(() => migrateSync(ex, 'x_', [bad])).toThrow();
    expect(ex.all("SELECT name FROM sqlite_master WHERE name = 'x_a'")).toEqual(
      [],
    );
  });

  it('rejects bad prefixes and migration names', () => {
    const ex = sqliteSync(new DatabaseSync(':memory:'));
    expect(() => migrateSync(ex, 'Bad; DROP', [])).toThrow(StoreError);
    expect(() => validatePrefix('')).toThrow(/prefix/);
    expect(() => validatePrefix('x'.repeat(17))).toThrow(/prefix/);
    expect(validatePrefix('zw_')).toBe('zw_');
    expect(() => migrateSync(ex, 'zw_', [{ name: '../x', sql: '' }])).toThrow(
      /bad migration name/,
    );
  });

  it('splits statements at line-ending semicolons, dropping comments', () => {
    expect(splitStatements('A;\nB (x;y);\n-- end\n')).toEqual(['A', 'B (x;y)']);
  });
});

/**
 * Structurally the same as Laufzettel's SyncExecutor, written by hand over
 * node:sqlite the way a host application would.
 */
function handWritten(db: DatabaseSync): SyncExecutor {
  let depth = 0;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- caller-chosen row type
  const plain = <T>(r: unknown) => ({ ...(r as object) }) as T;
  return {
    run(sql: string, params: readonly Param[] = []): RunResult {
      const r = db.prepare(sql).run(...(params as never[]));
      return { changes: Number(r.changes) };
    },
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- implements the generic SyncExecutor
    get<T>(sql: string, params: readonly Param[] = []) {
      const r = db.prepare(sql).get(...(params as never[]));
      return r === undefined ? undefined : plain<T>(r);
    },
    all<T>(sql: string, params: readonly Param[] = []) {
      return db
        .prepare(sql)
        .all(...(params as never[]))
        .map((r) => plain<T>(r));
    },
    tx<T>(fn: () => T): T {
      const sp = `hw_${String(depth)}`;
      db.exec(depth === 0 ? 'BEGIN' : `SAVEPOINT ${sp}`);
      depth++;
      try {
        const out = fn();
        depth--;
        db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
        return out;
      } catch (err) {
        depth--;
        db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}`);
        throw err;
      }
    },
  };
}

describe('a hand-written executor of Laufzettel shape', () => {
  async function run(ex: SyncExecutor) {
    const store = sqliteStore(ex);
    const migrated = await store.migrate();
    await store.insertEvent({
      ts: Date.UTC(2026, 11, 1, 10),
      app: 'demo',
      kind: 'view',
      name: '/home',
      props: null,
      visitor: null,
      referrer_host: null,
      country: null,
      device: 'desktop',
    });
    ex.run(
      "INSERT INTO zw_rollup_day (day, app, grouping, kind, name, events, visitors) VALUES (?, ?, 'kind,name', 'view', ?, ?, ?)",
      ['2026-12-01', 'demo', '/home', 9, 9],
    );
    const profile = loadProfiles()['internal-betrvg'];
    const answer = await createQuery({
      profileId: 'internal-betrvg',
      profile,
      app: 'demo',
      store,
      props: {},
    }).ask('admin', {
      metrics: ['events'],
      dimensions: ['route'],
      period: { from: '2026-12-01', to: '2026-12-01' },
    });
    return {
      migrated,
      meta: ex
        .all<MetaRow>('SELECT name, value, expires_at FROM zw_meta')
        .map((r) => ({ ...r })),
      events: ex.all('SELECT app, kind, name FROM zw_events'),
      rows: 'rows' in answer ? answer.rows : answer,
    };
  }

  it('gives the same results as the built-in driver', async () => {
    const builtIn = await run(sqliteSync(new DatabaseSync(':memory:')));
    const custom = await run(handWritten(new DatabaseSync(':memory:')));
    expect(custom).toEqual(builtIn);
    expect(custom.migrated).toEqual([
      '0001_zw_init',
      '0002_zw_access_log_outcome',
    ]);
    expect(custom.events).toEqual([
      { app: 'demo', kind: 'view', name: '/home' },
    ]);
    expect(custom.rows).toEqual([{ route: '/home', events: 9 }]);
  });

  it('is accepted by toExecutor as { sync }', () => {
    const ex = handWritten(new DatabaseSync(':memory:'));
    expect(toExecutor({ sync: ex })).toBe(ex);
  });
});

describe('migrate on MySQL-family servers', () => {
  const ALL = ['0001_zw_init', '0002_zw_access_log_outcome'];

  it('refuses a placeholder value that is not a plain word', async () => {
    const never = () => Promise.reject(new Error('not reached'));
    const ex = { run: never, get: never, all: never, tx: never };
    await expect(
      migrateAsync(ex, 'zw_', loadMigrations('mysql'), {
        vars: { collation: 'utf8mb4_bin; DROP TABLE x' },
      }),
    ).rejects.toBeInstanceOf(StoreError);
  });

  describe.each(mysqlServers)('$label', ({ url }) => {
    const run = async (
      body: (prefix: string, vars: { collation: string }) => Promise<void>,
    ) => {
      if (url === undefined) return;
      const ex = mysqlExecutor(url);
      const prefix = `t${randomBytes(6).toString('hex')}_`;
      try {
        await body(prefix, { collation: await mysqlCollation(ex) });
      } finally {
        await dropMysqlTables(ex, prefix);
      }
    };

    it.skipIf(url === undefined)(
      'writes migration/<name> = applied with integer ms, once',
      () =>
        run(async (prefix, vars) => {
          const ex = mysqlExecutor(url ?? '');
          const opts = { mysql: true, vars };
          const before = Date.now();
          expect(
            await migrateAsync(ex, prefix, loadMigrations('mysql'), opts),
          ).toEqual(ALL);
          expectInitRows(
            await ex.all<MetaRow>(`SELECT * FROM ${prefix}meta`),
            before,
            Date.now(),
          );
          expect(
            await migrateAsync(ex, prefix, loadMigrations('mysql'), opts),
          ).toEqual([]);
        }),
    );

    it.skipIf(url === undefined)(
      'lets concurrent migrators apply each migration once',
      () =>
        run(async (prefix, vars) => {
          // Two pools: two sessions that race for the named lock.
          const { createPool } = await import('mysql2/promise');
          const pools = [createPool(url ?? ''), createPool(url ?? '')];
          try {
            const results = await Promise.all(
              pools.map((p) =>
                migrateAsync(mysqlAsync(p), prefix, loadMigrations('mysql'), {
                  mysql: true,
                  vars,
                }),
              ),
            );
            expect(results.flat().sort()).toEqual(ALL);
          } finally {
            for (const p of pools) await p.end();
          }
        }),
    );

    it.skipIf(url === undefined)(
      'finishes a migration whose DDL committed before its marker',
      () =>
        run(async (prefix, vars) => {
          const ex = mysqlExecutor(url ?? '');
          const opts = { mysql: true, vars };
          await migrateAsync(ex, prefix, loadMigrations('mysql'), opts);
          // As after a crash between ADD COLUMN (committed at once) and
          // the marker insert.
          await ex.run(`DELETE FROM ${prefix}meta WHERE name = ?`, [
            'migration/0002_zw_access_log_outcome',
          ]);
          expect(
            await migrateAsync(ex, prefix, loadMigrations('mysql'), opts),
          ).toEqual(['0002_zw_access_log_outcome']);
          expect(
            await ex.all(`SELECT name FROM ${prefix}meta ORDER BY name`),
          ).toEqual(ALL.map((n) => ({ name: `migration/${n}` })));
        }),
    );
  });
});
