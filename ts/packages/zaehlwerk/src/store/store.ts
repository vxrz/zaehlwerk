import { randomBytes } from 'node:crypto';
import {
  migrateAsync,
  migrateSync,
  validatePrefix,
  type AsyncExecutor,
  type SyncExecutor,
} from 'laufzettel/store';
import type { EventRow, SaltSource } from '../ingest/types.js';
import { loadMigrations } from './migrations.js';

export interface StoreOptions {
  /** Table prefix, `[a-z0-9_]{1,16}`. Default `zw_`. */
  prefix?: string;
}

/** The one async interface over both dialects. */
export interface Store {
  /** Applies pending migrations; returns the names applied. */
  migrate(): Promise<string[]>;
  /** Day salts shared by every process using the same database. */
  salts: SaltSource & { saltFor(day: string): Promise<Uint8Array> };
  insertEvent(row: EventRow): Promise<void>;
}

interface SaltRow {
  salt: Uint8Array;
}

function bytes(v: Uint8Array): Uint8Array {
  return new Uint8Array(v);
}

function eventParams(row: EventRow) {
  return [
    row.ts,
    row.app,
    row.kind,
    row.name,
    row.props === null ? null : JSON.stringify(row.props),
    row.visitor,
    row.referrer_host,
    row.country,
    row.device,
  ];
}

function sqls(prefix: string) {
  return {
    selectSalt: `SELECT salt FROM ${prefix}salt WHERE day = ?`,
    insertSalt: `INSERT INTO ${prefix}salt (day, salt, created_at) VALUES (?, ?, ?) ON CONFLICT (day) DO NOTHING`,
    insertEvent: `INSERT INTO ${prefix}events (ts, app, kind, name, props, visitor, referrer_host, country, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  };
}

/** Store over a synchronous SQLite executor (`sqliteSync`). */
export function sqliteStore(
  db: SyncExecutor,
  opts: StoreOptions = {},
): Store {
  const prefix = validatePrefix(opts.prefix ?? 'zw_');
  const q = sqls(prefix);
  const migrations = loadMigrations('sqlite');
  return {
    migrate: () => Promise.resolve(migrateSync(db, prefix, migrations)),
    salts: {
      saltFor(day) {
        let row = db.get<SaltRow>(q.selectSalt, [day]);
        if (row === undefined) {
          db.run(q.insertSalt, [day, randomBytes(32), Date.now()]);
          row = db.get<SaltRow>(q.selectSalt, [day]);
        }
        if (row === undefined) throw new Error('salt row missing after insert');
        return Promise.resolve(bytes(row.salt));
      },
    },
    insertEvent(row) {
      db.run(q.insertEvent, eventParams(row));
      return Promise.resolve();
    },
  };
}

/** Store over an asynchronous PostgreSQL executor (`pgAsync`). */
export function postgresStore(
  db: AsyncExecutor,
  opts: StoreOptions = {},
): Store {
  const prefix = validatePrefix(opts.prefix ?? 'zw_');
  const q = sqls(prefix);
  const migrations = loadMigrations('postgres');
  return {
    migrate: () => migrateAsync(db, prefix, migrations),
    salts: {
      async saltFor(day) {
        let row = await db.get<SaltRow>(q.selectSalt, [day]);
        if (row === undefined) {
          await db.run(q.insertSalt, [day, randomBytes(32), Date.now()]);
          row = await db.get<SaltRow>(q.selectSalt, [day]);
        }
        if (row === undefined) throw new Error('salt row missing after insert');
        return bytes(row.salt);
      },
    },
    async insertEvent(row) {
      await db.run(q.insertEvent, eventParams(row));
    },
  };
}
