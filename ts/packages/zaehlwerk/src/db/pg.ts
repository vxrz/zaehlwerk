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

/**
 * Per-query type parsers: int8 as above, everything else as `pg` would
 * have it (including any global parsers the host set). Passed as the
 * `types` option of each query, so the host's own queries are untouched.
 * `pg` is loaded lazily: it is the host's driver, not our dependency.
 */
function typeParsers(): Promise<TypeParsers> {
  parsers ??= import('pg').then((mod) => {
    const base = mod.default.types as TypeParsers;
    return {
      getTypeParser: (oid, format) =>
        oid === INT8 && (format ?? 'text') === 'text'
          ? parseInt8
          : base.getTypeParser(oid, format),
    };
  });
  return parsers;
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

/** A transaction on one client; nested `tx` calls become savepoints. */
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
        await control(client, `ROLLBACK TO ${sp}`);
        await control(client, `RELEASE ${sp}`);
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
 * integer and as a bigint otherwise (plain `pg` returns strings).
 */
export function pgAsync(poolOrClient: PgPoolLike | PgQueryable): AsyncExecutor {
  const isPool = typeof (poolOrClient as PgPoolLike).totalCount === 'number';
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
