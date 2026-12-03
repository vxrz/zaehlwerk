import { StoreError, validatePrefix } from './prefix.js';
import type { AsyncExecutor, SyncExecutor } from './types.js';

export interface Migration {
  /** File name without `.sql`, for example `0001_zw_init`. */
  name: string;
  /** SQL with `{{prefix}}` placeholders. */
  sql: string;
}

/** Splits on a `;` at the end of a line and drops comment-only chunks. */
export function splitStatements(sql: string): string[] {
  return sql
    .split(/;[ \t]*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.replace(/^\s*--.*$/gm, '').trim() !== '');
}

function prepare(prefix: string, migrations: readonly Migration[]) {
  validatePrefix(prefix);
  const sorted = [...migrations].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const m of sorted) {
    if (!/^[A-Za-z0-9_.-]+$/.test(m.name)) {
      throw new StoreError('invalid_migration', `bad migration name ${m.name}`);
    }
  }
  const list = (m: Migration) =>
    splitStatements(m.sql.replaceAll('{{prefix}}', prefix));
  return { sorted, list, metaSql: `SELECT name FROM ${prefix}meta` };
}

/** SQLite "no such table" or Postgres SQLSTATE 42P01 (undefined_table). */
function isMissingTable(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null | undefined;
  return (
    e?.code === '42P01' ||
    (typeof e?.message === 'string' && e.message.includes('no such table'))
  );
}

/**
 * Applies the migrations whose `migration/<name>` row is missing from
 * `<prefix>meta`, in name order, each in one transaction. Returns the
 * names applied. Each migration records itself (see spec/schema/README.md).
 */
export function migrateSync(
  db: SyncExecutor,
  prefix: string,
  migrations: readonly Migration[],
): string[] {
  const { sorted, list, metaSql } = prepare(prefix, migrations);
  const applied: string[] = [];
  for (const m of sorted) {
    let done: Set<string>;
    try {
      done = new Set(db.all<{ name: string }>(metaSql).map((r) => r.name));
    } catch (err) {
      if (!isMissingTable(err)) throw err;
      done = new Set(); // meta does not exist yet
    }
    if (done.has(`migration/${m.name}`)) continue;
    db.tx(() => {
      for (const stmt of list(m)) db.run(stmt);
    });
    applied.push(m.name);
  }
  return applied;
}

/** Async twin of {@link migrateSync}. */
export async function migrateAsync(
  db: AsyncExecutor,
  prefix: string,
  migrations: readonly Migration[],
): Promise<string[]> {
  const { sorted, list, metaSql } = prepare(prefix, migrations);
  const applied: string[] = [];
  for (const m of sorted) {
    let done: Set<string>;
    try {
      done = new Set(
        (await db.all<{ name: string }>(metaSql)).map((r) => r.name),
      );
    } catch (err) {
      if (!isMissingTable(err)) throw err;
      done = new Set();
    }
    if (done.has(`migration/${m.name}`)) continue;
    await db.tx(async (tx) => {
      for (const stmt of list(m)) await tx.run(stmt);
    });
    applied.push(m.name);
  }
  return applied;
}
