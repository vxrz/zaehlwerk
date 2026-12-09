import type { Migration } from '../db/migrate.js';
import { migrationsByDialect } from '../generated/migrations.js';

export type Dialect = 'sqlite' | 'postgres';

/**
 * The migrations of `dialect`, in file order. They are embedded in the
 * package at build time from the repository's `spec/schema/<dialect>/*.sql`
 * (`scripts/generate.js`), so nothing is read from disk and the package can
 * be bundled into one file.
 */
export function loadMigrations(dialect: Dialect): Migration[] {
  const found = migrationsByDialect[dialect];
  if (found === undefined)
    throw new Error(`migrations: no schema for dialect ${dialect}`);
  return found.map((m) => ({ name: m.name, sql: m.sql }));
}
