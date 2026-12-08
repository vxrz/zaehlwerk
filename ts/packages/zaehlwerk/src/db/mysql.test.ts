import { describe, expect, it } from 'vitest';
import { toExecutor } from './index.js';
import { changesOf, isMysql2, mysqlAsync } from './mysql.js';
import type { MysqlValue } from './mysql.js';

/** A fake mysql2/promise connection that records what it was sent. */
function fakeConn(log: string[], fail: (sql: string) => boolean = () => false) {
  const answer = (sql: string): Promise<[unknown, unknown]> => {
    if (fail(sql)) return Promise.reject(new Error(`failed: ${sql}`));
    return Promise.resolve([
      sql.startsWith('SELECT')
        ? [{ n: 1 }]
        : { affectedRows: 0, info: 'Rows matched: 2  Changed: 0  Warnings: 0' },
      [],
    ]);
  };
  return {
    released: 0,
    destroyed: 0,
    execute(sql: string, values: MysqlValue[]) {
      log.push(`execute ${sql} ${JSON.stringify(values)}`);
      return answer(sql);
    },
    query(sql: string) {
      log.push(`query ${sql}`);
      return answer(sql);
    },
    beginTransaction() {
      return Promise.resolve();
    },
    release() {
      this.released++;
    },
    destroy() {
      this.destroyed++;
    },
  };
}

function fakePool(conn: ReturnType<typeof fakeConn>, log: string[]) {
  return {
    execute: (sql: string, values: MysqlValue[]) => {
      log.push(`pool execute ${sql}`);
      return conn.execute(sql, values);
    },
    query: (sql: string) => {
      log.push(`pool query ${sql}`);
      return conn.query(sql);
    },
    getConnection: () => Promise.resolve(conn),
  };
}

describe('mysql2 executor', () => {
  it('recognises mysql2 shapes and not pg or SQLite ones', () => {
    const log: string[] = [];
    const conn = fakeConn(log);
    expect(isMysql2(conn)).toBe(true);
    expect(isMysql2(fakePool(conn, log))).toBe(true);
    expect(isMysql2({ query: () => 0, connect: () => 0 })).toBe(false);
    expect(isMysql2({ prepare: () => 0, exec: () => 0 })).toBe(false);
    expect(isMysql2(null)).toBe(false);
  });

  it('counts matched rows, as SQLite and PostgreSQL do', () => {
    expect(
      changesOf({
        affectedRows: 0,
        info: 'Rows matched: 1  Changed: 0  Warnings: 0',
      }),
    ).toBe(1);
    expect(changesOf({ affectedRows: 3, info: '' })).toBe(3);
    expect(changesOf({ affectedRows: 1 })).toBe(1);
  });

  it('binds parameters as a prepared statement and runs the rest as text', async () => {
    const log: string[] = [];
    const ex = mysqlAsync(fakeConn(log));
    const r = await ex.run('UPDATE t SET a = ? WHERE b = ?', [
      1n,
      new Uint8Array([1, 2]),
    ]);
    expect(r.changes).toBe(2);
    await ex.all('SELECT 1');
    expect(log).toEqual([
      'execute UPDATE t SET a = ? WHERE b = ? ["1",{"type":"Buffer","data":[1,2]}]',
      'query SELECT 1',
    ]);
  });

  it('runs a pool transaction on one connection, READ COMMITTED, with savepoints', async () => {
    const log: string[] = [];
    const conn = fakeConn(log);
    const ex = mysqlAsync(fakePool(conn, log));
    const n = await ex.tx(async (tx) => {
      await tx.run('DELETE FROM t WHERE a = ?', [1]);
      return tx.tx(async (inner) => (await inner.all('SELECT 1')).length);
    });
    expect(n).toBe(1);
    expect(log).toEqual([
      'query SET TRANSACTION ISOLATION LEVEL READ COMMITTED',
      'query START TRANSACTION',
      'execute DELETE FROM t WHERE a = ? [1]',
      'query SAVEPOINT zw_sp_0',
      'query SELECT 1',
      'query RELEASE SAVEPOINT zw_sp_0',
      'query COMMIT',
    ]);
    expect(conn.released).toBe(1);
  });

  it('rolls back on failure and releases the connection', async () => {
    const log: string[] = [];
    const conn = fakeConn(log);
    const ex = mysqlAsync(fakePool(conn, log));
    await expect(
      ex.tx(async (tx) => {
        await tx.tx(() => Promise.reject(new Error('inner')));
      }),
    ).rejects.toThrow('inner');
    expect(log.slice(2)).toEqual([
      'query SAVEPOINT zw_sp_0',
      'query ROLLBACK TO SAVEPOINT zw_sp_0',
      'query ROLLBACK',
    ]);
    expect([conn.released, conn.destroyed]).toEqual([1, 0]);
  });

  it('destroys a pooled connection whose rollback failed', async () => {
    const log: string[] = [];
    const conn = fakeConn(log, (sql) => sql === 'ROLLBACK');
    const ex = mysqlAsync(fakePool(conn, log));
    await expect(
      ex.tx(() => Promise.reject(new Error('work'))),
    ).rejects.toThrow('work');
    expect([conn.released, conn.destroyed]).toEqual([0, 1]);
  });

  it('unwraps a callback-style object through promise()', async () => {
    const log: string[] = [];
    const conn = fakeConn(log);
    const ex = mysqlAsync({ promise: () => conn });
    await ex.get('SELECT 1');
    expect(log).toEqual(['query SELECT 1']);
  });

  it('toExecutor picks the mysql2 executor for a mysql2 object', async () => {
    const log: string[] = [];
    const ex = toExecutor(fakeConn(log));
    await ex.run('INSERT INTO t VALUES (?)', ['x']);
    expect(log).toEqual(['execute INSERT INTO t VALUES (?) ["x"]']);
  });

  it('refuses something that is not mysql2', () => {
    expect(() => mysqlAsync({ promise: () => ({}) } as never)).toThrow(
      /mysql2 Pool or Connection/,
    );
  });
});
