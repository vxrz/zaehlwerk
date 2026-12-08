import mysql from 'mysql2/promise';
import { mysqlAsync } from './mysql.js';
import type { AsyncExecutor } from './types.js';

/**
 * The MySQL-family servers to test against: `ZW_TEST_MYSQL_URL` and
 * `ZW_TEST_MARIADB_URL` (`mysql://user:password@host:port/database`).
 * Without them the MySQL tests are skipped, so `make check` needs neither.
 */
export const mysqlServers: { label: string; url: string | undefined }[] = [
  { label: 'mysql', url: process.env.ZW_TEST_MYSQL_URL },
  { label: 'mariadb', url: process.env.ZW_TEST_MARIADB_URL },
];

const pools = new Map<string, mysql.Pool>();

/** A pool per URL, kept until {@link endMysqlPools}. */
export function mysqlPool(url: string): mysql.Pool {
  let pool = pools.get(url);
  if (pool === undefined) {
    pool = mysql.createPool({ uri: url, connectionLimit: 10 });
    pools.set(url, pool);
  }
  return pool;
}

/** An executor on the pool for `url`. */
export function mysqlExecutor(url: string): AsyncExecutor {
  return mysqlAsync(mysqlPool(url));
}

/** Drops every table whose name starts with `prefix`. */
export async function dropMysqlTables(
  ex: AsyncExecutor,
  prefix: string,
): Promise<void> {
  const rows = await ex.all<{ t: string }>(
    'SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND LEFT(table_name, ?) = ?',
    [prefix.length, prefix],
  );
  for (const r of rows) await ex.run(`DROP TABLE IF EXISTS ${r.t}`);
}

export async function endMysqlPools(): Promise<void> {
  for (const p of pools.values()) await p.end();
  pools.clear();
}
