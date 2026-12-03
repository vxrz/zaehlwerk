import type { AsyncExecutor, Param, RunResult } from './types.js';

/** What `pg` accepts as a query config, as far as the driver uses it. */
interface QueryConfig {
  text: string;
  values: unknown[];
  types: TypeParsers;
}

interface TypeParsers {
  getTypeParser(oid: number, format?: 'text' | 'binary'): unknown;
}

/** Something with `query`: a `pg` Client, PoolClient or Pool. */
export interface PgQueryable {
  query(
    config: QueryConfig,
  ): Promise<{ rows: unknown[]; rowCount: number | null }>;
}

export interface PgClientLike extends PgQueryable {
  release(err?: Error | boolean): void;
}

/** A `pg` Pool, typed structurally. */
export interface PgPoolLike extends PgQueryable {
  connect(): Promise<PgClientLike>;
  totalCount: number;
}

/**
 * Rewrites `?` placeholders to `$1…$n`, leaving `?` inside single-quoted
 * strings, double-quoted identifiers and `--` / `/* *\/` comments alone.
 * Limits: no `$$` / `$tag$` dollar quoting and no `E'...'` backslash
 * escapes are understood, and the jsonb operators `?`, `?|` and `?&` are
 * taken as placeholders. Avoid them in statements passed to the executor.
 */
export function rewritePlaceholders(sql: string): string {
  let out = '';
  let n = 0;
  let i = 0;
  while (i < sql.length) {
    const c = sql[i] as string;
    const next = sql[i + 1];
    let end = -1;
    if (c === "'" || c === '"') {
      end = i + 1;
      // a doubled quote is an escaped quote, so it simply re-opens
      while (end < sql.length && sql[end] !== c) end++;
      end++;
    } else if (c === '-' && next === '-') {
      end = sql.indexOf('\n', i);
      end = end === -1 ? sql.length : end;
    } else if (c === '/' && next === '*') {
      end = sql.indexOf('*/', i + 2);
      end = end === -1 ? sql.length : end + 2;
    }
    if (end !== -1) {
      out += sql.slice(i, end);
      i = end;
    } else if (c === '?') {
      out += `$${String(++n)}`;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const INT8 = 20;

// int8 as a number when it is a safe integer, otherwise as a bigint.
function parseInt8(text: string): number | bigint {
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : BigInt(text);
}

let parsers: Promise<TypeParsers> | undefined;

/** Parsers that only know int8; everything else stays a string. */
const fallbackParsers: TypeParsers = {
  getTypeParser: (oid, format) =>
    oid === INT8 && (format ?? 'text') === 'text' ? parseInt8 : String,
};

/**
 * Per-query type parsers: int8 as above, everything else as `pg` would
 * have it. Passed as the `types` option of each query, so the host's own
 * queries are untouched. `pg` is loaded lazily: it is the host's driver.
 * If it cannot be imported, other columns come back unparsed (strings) and
 * the failure is not cached, so a later query tries again.
 */
export async function createTypeParsers(
  load: () => Promise<{ default: { types: TypeParsers } }>,
): Promise<TypeParsers> {
  try {
    const base = (await load()).default.types;
    return {
      getTypeParser: (oid, format) =>
        oid === INT8 && (format ?? 'text') === 'text'
          ? parseInt8
          : base.getTypeParser(oid, format),
    };
  } catch {
    return fallbackParsers;
  }
}

async function typeParsers(): Promise<TypeParsers> {
  if (parsers) return parsers;
  const loaded = createTypeParsers(() => import('pg'));
  const result = await loaded;
  // cache only a real load, not the fallback
  if (result !== fallbackParsers) parsers = loaded;
  return result;
}

function values(params: readonly Param[]): unknown[] {
  return params.map((p) =>
    p instanceof Uint8Array && !Buffer.isBuffer(p) ? Buffer.from(p) : p,
  );
}

function over(q: PgQueryable) {
  const query = async (sql: string, params: readonly Param[] = []) =>
    q.query({
      text: rewritePlaceholders(sql),
      values: values(params),
      types: await typeParsers(),
    });
  return {
    async run(sql: string, params?: readonly Param[]): Promise<RunResult> {
      return { changes: (await query(sql, params)).rowCount ?? 0 };
    },
    async get<T>(sql: string, params?: readonly Param[]) {
      return (await query(sql, params)).rows[0] as T | undefined;
    },
    async all<T>(sql: string, params?: readonly Param[]) {
      return (await query(sql, params)).rows as T[];
    },
  };
}

// Transaction control has no parameters and no result rows.
const control = (client: PgQueryable, text: string) =>
  client.query({ text, values: [], types: { getTypeParser: () => String } });

/**
 * A transaction on one client; nested `tx` calls become savepoints.
 * Sibling `tx` calls run concurrently (`Promise.all`) inside one
 * transaction are not supported: they share a savepoint name.
 */
function bound(client: PgQueryable, depth: number): AsyncExecutor {
  return {
    ...over(client),
    async tx<T>(fn: (tx: AsyncExecutor) => Promise<T>): Promise<T> {
      const sp = `zw_sp_${String(depth)}`;
      await control(client, `SAVEPOINT ${sp}`);
      try {
        const r = await fn(bound(client, depth + 1));
        await control(client, `RELEASE ${sp}`);
        return r;
      } catch (err) {
        try {
          await control(client, `ROLLBACK TO ${sp}`);
          await control(client, `RELEASE ${sp}`);
        } catch {
          // the original failure is the one to report
        }
        throw err;
      }
    },
  };
}

async function transact<T>(
  client: PgQueryable,
  fn: (tx: AsyncExecutor) => Promise<T>,
  onBroken?: () => void,
): Promise<T> {
  await control(client, 'BEGIN');
  try {
    const r = await fn(bound(client, 0));
    await control(client, 'COMMIT');
    return r;
  } catch (err) {
    try {
      await control(client, 'ROLLBACK');
    } catch {
      // the original failure is the one to report; the connection is
      // in an unknown state, so a pooled client is discarded
      onBroken?.();
    }
    throw err;
  }
}

/**
 * Executor for `pg`. Given a Pool, statements outside `tx` use any pooled
 * connection and `tx` checks out one dedicated client for the whole
 * transaction. Given a single Client, everything runs on it (do not run
 * two `tx` at once).
 *
 * BIGINT (int8) columns come back as a number when the value is a safe
 * integer and as a bigint otherwise (plain `pg` returns strings). Other
 * types use the default parsers of the `pg` this package resolves; global
 * parsers set on a different `pg` copy are not seen.
 */
export function pgAsync(poolOrClient: PgPoolLike | PgQueryable): AsyncExecutor {
  const obj = poolOrClient as unknown as Record<string, unknown>;
  // A Pool has counters (pg and compatible clients such as Neon's); a
  // single connection has `release` (PoolClient) or `processID` (Client).
  // Never guess: BEGIN on an arbitrary pooled connection would leak it.
  const isPool = ['totalCount', 'idleCount', 'waitingCount'].some(
    (k) => typeof obj[k] === 'number',
  );
  if (!isPool && typeof obj.release !== 'function' && !('processID' in obj)) {
    throw new TypeError(
      'pgAsync: cannot tell a pg Pool from a Client (a Pool needs totalCount, idleCount or waitingCount). Pass a pg Pool, Client or PoolClient, or a custom executor.',
    );
  }
  return {
    ...over(poolOrClient),
    async tx<T>(fn: (tx: AsyncExecutor) => Promise<T>): Promise<T> {
      if (!isPool) return transact(poolOrClient, fn);
      const client = await (poolOrClient as PgPoolLike).connect();
      let broken = false;
      try {
        return await transact(client, fn, () => (broken = true));
      } finally {
        client.release(broken);
      }
    },
  };
}
