import { readdirSync, readFileSync } from 'node:fs';
import type { Migration } from '../db/migrate.js';

export type Dialect = 'sqlite' | 'postgres' | 'mysql';

/**
 * Reads `schema/<dialect>/*.sql` from the copy inside the package
 * (`<package>/spec/`, made from the repository's `spec/` at build time),
 * which resolves the same from `src/` and from `dist/`.
 */
export function loadMigrations(dialect: Dialect): Migration[] {
  const dir = new URL(`../../spec/schema/${dialect}/`, import.meta.url);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => ({
      name: f.slice(0, -'.sql'.length),
      sql: readFileSync(new URL(f, dir), 'utf8'),
    }));
}
