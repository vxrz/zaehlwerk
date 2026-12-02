import { readdirSync, readFileSync } from 'node:fs';
import type { Migration } from 'laufzettel/store';

export type Dialect = 'sqlite' | 'postgres';

/**
 * Reads `spec/schema/<dialect>/*.sql`. The default path points into the
 * repository checkout; packaging the files for publishing is a later
 * build task.
 */
export function loadMigrations(dialect: Dialect): Migration[] {
  const dir = new URL(
    `../../../../../spec/schema/${dialect}/`,
    import.meta.url,
  );
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => ({
      name: f.slice(0, -'.sql'.length),
      sql: readFileSync(new URL(f, dir), 'utf8'),
    }));
}
