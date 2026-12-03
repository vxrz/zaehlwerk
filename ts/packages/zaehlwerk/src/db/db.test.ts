import { DatabaseSync } from 'node:sqlite';
import BetterSqlite3 from 'better-sqlite3';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { toExecutor } from './index.js';
import { createTypeParsers, rewritePlaceholders } from './pg.js';
import type { AsyncExecutor, SyncExecutor } from './types.js';

const PG_URL = process.env.ZW_TEST_PG_URL;

describe('rewritePlaceholders', () => {
  it('numbers placeholders', () => {
    expect(rewritePlaceholders('a = ? AND b = ?')).toBe('a = $1 AND b = $2');
  });
  it('leaves literals, escapes, identifiers and comments alone', () => {
    const sql = `SELECT '?', 'it''s ?', "co?l", ? -- why?\n, ? /* ? */ , ?`;
    expect(rewritePlaceholders(sql)).toBe(
      `SELECT '?', 'it''s ?', "co?l", $1 -- why?\n, $2 /* ? */ , $3`,
    );
  });
});

describe('toExecutor detection', () => {
  it('recognises node:sqlite', () => {
    const e = toExecutor(new DatabaseSync(':memory:'));
    expect(e.get('SELECT 1 AS a')).toEqual({ a: 1 });
  });
  it('recognises better-sqlite3', () => {
    const e = toExecutor(new BetterSqlite3(':memory:'));
    expect(e.get('SELECT 1 AS a')).toEqual({ a: 1 });
  });
  it('passes custom executors through', () => {
    const sync = {
      run: () => ({ changes: 0 }),
      get: () => undefined,
      all: () => [],
      tx: <T>(f: () => T) => f(),
    } satisfies SyncExecutor;
    expect(toExecutor({ sync })).toBe(sync);
    const async: AsyncExecutor = {
      run: () => Promise.resolve({ changes: 0 }),
      get: () => Promise.resolve(undefined),
      all: () => Promise.resolve([]),
      tx: (f) => f(async),
    };
    expect(toExecutor({ async })).toBe(async);
  });
  it('recognises pg Pool and Client without connecting', () => {
    const pool = new pg.Pool({
      connectionString: 'postgresql://x@127.0.0.1/x',
    });
    expect(typeof toExecutor(pool).tx).toBe('function');
    void pool.end();
    const client = new pg.Client({ connectionString: 'postgresql://x@h/x' });
    expect(typeof toExecutor(client).tx).toBe('function');
  });
  it('names what it got when it cannot tell', () => {
    expect(() => toExecutor(42 as never)).toThrow(
      /unsupported database \(got number\)/,
    );
    expect(() => toExecutor(null as never)).toThrow(/got null/);
    expect(() => toExecutor(new Map() as never)).toThrow(/got Map/);
    expect(() => toExecutor({} as never)).toThrow(/got an object/);
    expect(() => toExecutor({ sync: {} } as never)).toThrow(/\{ sync \}/);
  });
});

describe('type parsers without pg', () => {
  it('falls back to int8-only parsing and does not throw', async () => {
    const p = await createTypeParsers(() => Promise.reject(new Error('no pg')));
    const int8 = p.getTypeParser(20, 'text') as (s: string) => unknown;
    expect(int8('5')).toBe(5);
    expect(int8('4611686018427387904')).toBe(4611686018427387904n);
    expect(p.getTypeParser(1184, 'text')).toBe(String);
  });
});

describe('pg pool detection', () => {
  it('refuses a connect-capable object that is neither pool nor client', () => {
    const odd = {
      query: () => Promise.resolve({ rows: [], rowCount: 0 }),
      connect: () => Promise.resolve(),
    };
    expect(() => toExecutor(odd as never)).toThrow(
      /cannot tell a pg Pool from a Client/,
    );
  });
  it('treats a pool with only idleCount as a pool', () => {
    const odd = {
      query: () => Promise.resolve({ rows: [], rowCount: 0 }),
      connect: () => Promise.resolve(),
      idleCount: 0,
    };
    expect(typeof toExecutor(odd as never).tx).toBe('function');
  });
});

const sqliteBackends: [string, () => SyncExecutor][] = [
  ['node:sqlite', () => toExecutor(new DatabaseSync(':memory:'))],
  ['better-sqlite3', () => toExecutor(new BetterSqlite3(':memory:'))],
];

describe.each(sqliteBackends)('%s executor', (_name, make) => {
  it('reports changes, binds Uint8Array and returns plain rows', () => {
    const e = make();
    e.run('CREATE TABLE t (id INTEGER, b BLOB, s TEXT)');
    expect(
      e.run('INSERT INTO t VALUES (?, ?, ?)', [
        1,
        new Uint8Array([1, 2]),
        null,
      ]),
    ).toEqual({ changes: 1 });
    e.run('INSERT INTO t VALUES (?, ?, ?)', [2, new Uint8Array([3]), 'x']);
    const row = e.get<{ id: number; b: Uint8Array }>(
      'SELECT * FROM t WHERE id = ?',
      [1],
    );
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    expect([...(row?.b ?? [])]).toEqual([1, 2]);
    expect(e.all('SELECT id FROM t ORDER BY id')).toEqual([
      { id: 1 },
      { id: 2 },
    ]);
    expect(Object.getPrototypeOf(e.all('SELECT id FROM t')[0])).toBe(
      Object.prototype,
    );
    expect(e.get('SELECT * FROM t WHERE id = 9')).toBeUndefined();
    expect(e.run('UPDATE t SET s = ?', ['y']).changes).toBe(2);
  });
  it('rejects an async fn in tx and rolls back', () => {
    const e = make();
    e.run('CREATE TABLE t (n INTEGER)');
    expect(() =>
      e.tx(() => {
        e.run('INSERT INTO t VALUES (1)');
        return Promise.resolve();
      }),
    ).toThrow(/must be synchronous/);
    expect(e.all('SELECT n FROM t')).toEqual([]);
  });
  it('nests tx as savepoints', () => {
    const e = make();
    e.run('CREATE TABLE t (n INTEGER)');
    e.tx(() => {
      e.run('INSERT INTO t VALUES (1)');
      expect(() =>
        e.tx(() => {
          e.run('INSERT INTO t VALUES (2)');
          throw new Error('inner');
        }),
      ).toThrow('inner');
      e.tx(() => e.run('INSERT INTO t VALUES (3)'));
    });
    expect(e.all('SELECT n FROM t ORDER BY n')).toEqual([{ n: 1 }, { n: 3 }]);
    expect(() =>
      e.tx(() => {
        e.run('INSERT INTO t VALUES (4)');
        throw new Error('outer');
      }),
    ).toThrow('outer');
    expect(e.all('SELECT n FROM t')).toHaveLength(2);
  });
});

describe.skipIf(!PG_URL)('pg executor', () => {
  const pool = new pg.Pool({ connectionString: PG_URL, max: 3 });
  const table = `zw_db_${Math.random().toString(36).slice(2, 8)}`;
  const e = toExecutor(pool);
  afterAll(async () => {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.end();
  });

  it('sets up', async () => {
    await e.run(`CREATE TABLE ${table} (id BIGINT, b BYTEA, s TEXT)`);
  });
  it('rewrites placeholders, skipping literals, and counts changes', async () => {
    expect(
      await e.run(`INSERT INTO ${table} VALUES (?, ?, '?')`, [
        1,
        new Uint8Array([7, 8]),
      ]),
    ).toEqual({ changes: 1 });
    const row = await e.get<{ id: number; b: Buffer }>(
      `SELECT id, b, '?' AS q FROM ${table} WHERE id = ?`,
      [1],
    );
    expect(row).toMatchObject({ id: 1, q: '?' });
    expect([...(row?.b ?? [])]).toEqual([7, 8]);
    expect(
      await e.get(`SELECT 1 FROM ${table} WHERE id = ?`, [99]),
    ).toBeUndefined();
  });
  it('returns int8 as number when safe, else bigint, per query only', async () => {
    const big = 2n ** 62n;
    await e.run(`INSERT INTO ${table} (id) VALUES (?), (?)`, [big, 5]);
    const rows = await e.all<{ id: number | bigint }>(
      `SELECT id FROM ${table} WHERE id <> 1 ORDER BY id`,
    );
    expect(rows.map((r) => r.id)).toEqual([5, big]);
    expect(
      (await e.get<{ n: unknown }>('SELECT COUNT(*) AS n FROM ' + table))?.n,
    ).toBe(3);
    // the host's own queries keep pg's default: int8 as a string
    const raw = await pool.query<{ v: string }>('SELECT 5::bigint AS v');
    expect(raw.rows[0]?.v).toBe('5');
  });
  it('rolls a nested tx back to its savepoint', async () => {
    await e.tx(async (tx) => {
      await tx.run(`INSERT INTO ${table} (id) VALUES (?)`, [100]);
      await expect(
        tx.tx(async (inner) => {
          await inner.run(`INSERT INTO ${table} (id) VALUES (?)`, [101]);
          throw new Error('inner');
        }),
      ).rejects.toThrow('inner');
    });
    const ids = (
      await e.all<{ id: number }>(
        `SELECT id FROM ${table} WHERE id BETWEEN 100 AND 101`,
      )
    ).map((r) => r.id);
    expect(ids).toEqual([100]);
  });
  it('rolls the whole tx back on error', async () => {
    await expect(
      e.tx(async (tx) => {
        await tx.run(`INSERT INTO ${table} (id) VALUES (?)`, [200]);
        throw new Error('outer');
      }),
    ).rejects.toThrow('outer');
    expect(
      await e.get(`SELECT 1 FROM ${table} WHERE id = 200`),
    ).toBeUndefined();
  });
  it('uses one client for a whole tx on a Pool', async () => {
    await e.tx(async (tx) => {
      const a = await tx.get<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const b = await tx.get<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      expect(a?.pid).toBe(b?.pid);
      // work on the outer executor does not see the uncommitted row
      await tx.run(`INSERT INTO ${table} (id) VALUES (?)`, [300]);
      expect(
        await e.get(`SELECT 1 FROM ${table} WHERE id = 300`),
      ).toBeUndefined();
      expect(
        await tx.get(`SELECT 1 FROM ${table} WHERE id = 300`),
      ).toBeDefined();
    });
    expect(await e.get(`SELECT 1 FROM ${table} WHERE id = 300`)).toBeDefined();
  });
});
