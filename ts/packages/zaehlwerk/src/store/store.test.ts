import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { splitStatements } from '../db/migrate.js';
import { pgAsync } from '../db/pg.js';
import { pgSyncBridge } from '../db/pg-sync.fixture.js';
import { sqliteAsync } from '../db/sqlite-async.fixture.js';
import { sqliteSync } from '../db/sqlite.js';
import type { AsyncExecutor, SyncExecutor } from '../db/types.js';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { ingest } from '../ingest/index.js';
import type { EventRow } from '../ingest/index.js';
import { META_DAY_CLOSE_LAST } from '../jobs/keys.js';
import { loadProfiles } from '../profiles.js';
import {
  asyncStore,
  loadMigrations,
  postgresStore,
  sqliteStore,
  syncStore,
} from './index.js';
import type { Dialect, Store } from './index.js';

const TABLES = [
  'events',
  'salt',
  'rollup_hour',
  'rollup_day',
  'access_log',
  'annotations',
  'meta',
];

interface Backend {
  dialect: Dialect;
  /** A fresh database (SQLite) or a fresh prefix on a shared one (Postgres). */
  fresh(): Handle;
}

interface Handle {
  prefix: string;
  /** Opens another store on the same database and prefix. */
  open(prefix?: string): Store;
  all(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  run(sql: string): Promise<void>;
  /** Names of the tables this handle's prefix family created. */
  tables(): Promise<string[]>;
  /** Drops those tables. */
  cleanup(): Promise<void>;
}

/** Turns a synchronous throw into a rejection. */
function attempt<T>(fn: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(fn());
  });
}

function sqliteBackend(): Backend {
  return {
    dialect: 'sqlite',
    fresh() {
      const ex: SyncExecutor = sqliteSync(new DatabaseSync(':memory:'));
      return {
        prefix: 'zw_',
        open: (prefix) =>
          sqliteStore(ex, prefix === undefined ? {} : { prefix }),
        all: (sql) => attempt(() => ex.all(sql)),
        run: (sql) =>
          attempt(() => {
            ex.run(sql);
          }),
        tables: () =>
          attempt(() =>
            ex
              .all<{ name: string }>(
                `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
              )
              .map((r) => r.name),
          ),
        cleanup: () => Promise.resolve(),
      };
    },
  };
}

/** SQLite behind an asynchronous executor, `dialect: 'sqlite'`. */
function sqliteAsyncBackend(): Backend {
  return {
    dialect: 'sqlite',
    fresh() {
      const sync = sqliteSync(new DatabaseSync(':memory:'));
      const ex = sqliteAsync(sync);
      return {
        prefix: 'zw_',
        open: (prefix) =>
          asyncStore(ex, 'sqlite', prefix === undefined ? {} : { prefix }),
        all: (sql) => ex.all(sql),
        run: async (sql) => {
          await ex.run(sql);
        },
        tables: async () =>
          (
            await ex.all<{ name: string }>(
              `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
            )
          ).map((r) => r.name),
        cleanup: () => Promise.resolve(),
      };
    },
  };
}

/** A salt that must exist: the day is open. */
function must(salt: Uint8Array | null): Uint8Array {
  if (salt === null) throw new Error('no salt for an open day');
  return salt;
}

const pgUrl = process.env.ZW_TEST_PG_URL;
const pool =
  pgUrl === undefined ? undefined : new pg.Pool({ connectionString: pgUrl });
const handles: Handle[] = [];
afterEach(async () => {
  for (const h of handles.splice(0)) await h.cleanup();
});
afterAll(async () => {
  await pool?.end();
});

function postgresBackend(): Backend {
  return {
    dialect: 'postgres',
    fresh() {
      if (pool === undefined) throw new Error('ZW_TEST_PG_URL is not set');
      const ex: AsyncExecutor = pgAsync(pool);
      const prefix = `t${randomBytes(6).toString('hex')}_`;
      const root = prefix.slice(0, 10);
      const handle: Handle = {
        prefix,
        open: (p) => postgresStore(ex, { prefix: p ?? prefix }),
        all: (sql) => ex.all(sql),
        run: async (sql) => {
          await ex.run(sql);
        },
        tables: async () => {
          const rows = await ex.all<{ table_name: string }>(
            `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, ${String(root.length)}) = '${root}'`,
          );
          return rows.map((r) => r.table_name);
        },
        cleanup: async () => {
          const rows = await ex.all<{ table_name: string }>(
            `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, ${String(root.length)}) = '${root}'`,
          );
          for (const r of rows)
            await ex.run(`DROP TABLE IF EXISTS ${r.table_name}`);
        },
      };
      handles.push(handle);
      return handle;
    },
  };
}

/** PostgreSQL behind a synchronous executor, `dialect: 'postgres'`. */
function postgresSyncBackend(): Backend {
  return {
    dialect: 'postgres',
    fresh() {
      if (pgUrl === undefined) throw new Error('ZW_TEST_PG_URL is not set');
      const ex = pgSyncBridge(pgUrl);
      const prefix = `t${randomBytes(6).toString('hex')}_`;
      const root = prefix.slice(0, 10);
      const list = () =>
        ex
          .all<{ table_name: string }>(
            `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, ${String(root.length)}) = '${root}'`,
          )
          .map((r) => r.table_name);
      const handle: Handle = {
        prefix,
        open: (p) => syncStore(ex, 'postgres', { prefix: p ?? prefix }),
        all: (sql) => attempt(() => ex.all(sql)),
        run: (sql) =>
          attempt(() => {
            ex.run(sql);
          }),
        tables: () => attempt(list),
        cleanup: async () => {
          for (const t of list()) ex.run(`DROP TABLE IF EXISTS ${t}`);
          await ex.close();
        },
      };
      handles.push(handle);
      return handle;
    },
  };
}

const AT = Date.UTC(2026, 11, 1, 9, 15, 42, 123);

function row(extra: Partial<EventRow> = {}): EventRow {
  return {
    ts: AT,
    app: 'steward',
    kind: 'event',
    name: 'process.run_started',
    props: { trigger: 'manual', count: 3, dry: false },
    visitor: 'abcdef0123456789',
    referrer_host: 'example.org',
    country: 'DE',
    device: 'desktop',
    ...extra,
  };
}

describe('migration files', () => {
  it.each(['sqlite', 'postgres'] as const)(
    '%s: split into statements without stray semicolons',
    (dialect) => {
      const all = loadMigrations(dialect);
      expect(all.map((m) => m.name)).toEqual([
        '0001_zw_init',
        '0002_zw_access_log_outcome',
        '0004_zw_annotations',
      ]);
      for (const m of all) {
        const stmts = splitStatements(m.sql);
        expect(stmts.length).toBeGreaterThan(m.name.startsWith('0001') ? 5 : 1);
        for (const s of stmts) expect(s).not.toContain(';');
        expect(m.sql).not.toMatch(/\bCHECK\b|\bREFERENCES\b/i);
      }
    },
  );
});

const backends: [string, Backend, boolean][] = [
  ['sqlite (in memory)', sqliteBackend(), false],
  ['postgres', postgresBackend(), pgUrl === undefined],
  ['sqlite (async executor)', sqliteAsyncBackend(), false],
  ['postgres (sync executor)', postgresSyncBackend(), pgUrl === undefined],
];

describe.each(backends)('store on %s', (_label, backend, skip) => {
  describe.skipIf(skip)('suite', () => {
    it('migrate creates all tables and records the migration', async () => {
      const h = backend.fresh();
      expect(await h.open().migrate()).toEqual([
        '0001_zw_init',
        '0002_zw_access_log_outcome',
        '0004_zw_annotations',
      ]);
      for (const t of TABLES) {
        await expect(
          h.all(`SELECT COUNT(*) AS n FROM ${h.prefix}${t}`),
        ).resolves.toHaveLength(1);
      }
      const meta = await h.all(
        `SELECT name, value FROM ${h.prefix}meta ORDER BY name`,
      );
      expect(meta).toEqual([
        { name: 'migration/0001_zw_init', value: 'applied' },
        { name: 'migration/0002_zw_access_log_outcome', value: 'applied' },
        { name: 'migration/0004_zw_annotations', value: 'applied' },
      ]);
    });

    it('a second migrate applies nothing', async () => {
      const h = backend.fresh();
      const store = h.open();
      await store.migrate();
      expect(await store.migrate()).toEqual([]);
      expect(await h.open().migrate()).toEqual([]);
    });

    it('applies 0004 on top of a database that has 0001 and 0002, and keeps its rows', async () => {
      const h = backend.fresh();
      for (const m of loadMigrations(backend.dialect).slice(0, 2))
        for (const s of splitStatements(
          m.sql.replaceAll('{{prefix}}', h.prefix),
        ))
          await h.run(s);
      await h.run(
        `INSERT INTO ${h.prefix}access_log (at, app, actor, action, question, outcome) VALUES (1, 'a', 'anna', 'stats', '{}', 'answered')`,
      );
      const store = h.open();
      expect(await store.migrate()).toEqual(['0004_zw_annotations']);
      expect(await store.migrate()).toEqual([]);
      expect(await store.readAccess('a', 10)).toHaveLength(1);
      expect(
        await store.readAnnotations('a', '2000-01-01', '2999-12-31', 10),
      ).toEqual([]);
      const meta = await h.all(
        `SELECT name FROM ${h.prefix}meta ORDER BY name`,
      );
      expect(meta.map((r) => r.name)).toEqual([
        'migration/0001_zw_init',
        'migration/0002_zw_access_log_outcome',
        'migration/0004_zw_annotations',
      ]);
    });

    it('stores annotations, reads a period oldest first and deletes per app', async () => {
      const h = backend.fresh();
      const store = h.open();
      await store.migrate();
      const row = (app: string, day: string, text: string) => ({
        app,
        day,
        text,
        created_at: AT,
      });
      const b = await store.insertAnnotation(row('a', '2026-12-03', 'Outage'));
      const a = await store.insertAnnotation(row('a', '2026-11-20', 'Release'));
      const c = await store.insertAnnotation(row('a', '2026-12-03', 'Fixed'));
      await store.insertAnnotation(row('other', '2026-12-03', 'Not mine'));
      expect(new Set([a, b, c]).size).toBe(3);
      expect(typeof a).toBe('number');
      const all = await store.readAnnotations(
        'a',
        '2026-11-01',
        '2026-12-31',
        10,
      );
      expect(all.map((r) => [r.id, r.day, r.text, r.created_at])).toEqual([
        [a, '2026-11-20', 'Release', AT],
        [b, '2026-12-03', 'Outage', AT],
        [c, '2026-12-03', 'Fixed', AT],
      ]);
      // Days are inclusive and the limit applies after the order.
      expect(
        (await store.readAnnotations('a', '2026-12-03', '2026-12-03', 10)).map(
          (r) => r.id,
        ),
      ).toEqual([b, c]);
      expect(
        (await store.readAnnotations('a', '2026-11-01', '2026-12-31', 2)).map(
          (r) => r.id,
        ),
      ).toEqual([a, b]);
      expect(await store.deleteAnnotation('other', a)).toBe(false);
      expect(await store.deleteAnnotation('a', a)).toBe(true);
      expect(await store.deleteAnnotation('a', a)).toBe(false);
      expect(
        (await store.readAnnotations('a', '2026-11-01', '2026-12-31', 10)).map(
          (r) => r.id,
        ),
      ).toEqual([b, c]);
    });

    it('running the raw SQL file twice is harmless', async () => {
      const h = backend.fresh();
      const [m] = loadMigrations(backend.dialect);
      const stmts = splitStatements(
        (m?.sql ?? '').replaceAll('{{prefix}}', h.prefix),
      );
      for (let i = 0; i < 2; i++) for (const s of stmts) await h.run(s);
      const meta = await h.all(`SELECT name FROM ${h.prefix}meta`);
      expect(meta).toHaveLength(1);
    });

    it('writes the access-log outcome, reads old rows as null and filters exactly', async () => {
      const h = backend.fresh();
      const store = h.open();
      await store.migrate();
      const base = { at: 1, app: 'a', question: '{}' };
      // A row from before migration 0002 has no outcome.
      await h.run(
        `INSERT INTO ${h.prefix}access_log (at, app, actor, action, question) VALUES (1, 'a', 'old', 'stats', '{}')`,
      );
      await store.insertAccess({
        ...base,
        actor: 'anna',
        action: 'stats',
        outcome: 'answered',
      });
      await store.insertAccess({
        ...base,
        actor: 'anna',
        action: 'stats',
        outcome: 'invalid_question',
      });
      await store.insertAccess({
        ...base,
        actor: 'bert',
        action: 'access_log',
        outcome: 'answered',
      });
      await store.insertAccess({
        ...base,
        app: 'other',
        actor: 'anna',
        action: 'stats',
        outcome: 'answered',
      });
      const read = async (
        before?: number,
        filter?: { actor?: string; outcome?: string },
      ) =>
        (await store.readAccess('a', 10, before, filter)).map((r) => [
          r.actor,
          r.outcome,
        ]);
      expect(await read()).toEqual([
        ['bert', 'answered'],
        ['anna', 'invalid_question'],
        ['anna', 'answered'],
        ['old', null],
      ]);
      expect(await read(undefined, { actor: 'anna' })).toEqual([
        ['anna', 'invalid_question'],
        ['anna', 'answered'],
      ]);
      expect(await read(undefined, { outcome: 'answered' })).toEqual([
        ['bert', 'answered'],
        ['anna', 'answered'],
      ]);
      expect(
        await read(undefined, { actor: 'anna', outcome: 'answered' }),
      ).toEqual([['anna', 'answered']]);
      const [newest] = await store.readAccess('a', 1);
      expect(await read(newest?.id, { actor: 'anna' })).toEqual([
        ['anna', 'invalid_question'],
        ['anna', 'answered'],
      ]);
      // Exact match: no prefix, no pattern, no injection.
      expect(await read(undefined, { actor: 'ann' })).toEqual([]);
      expect(await read(undefined, { actor: '%' })).toEqual([]);
      expect(await read(undefined, { actor: "x' OR '1'='1" })).toEqual([]);
    });

    it('works with a custom prefix and keeps prefixes apart', async () => {
      const h = backend.fresh();
      const other = `${h.prefix.slice(0, 10)}x_`;
      const a = h.open(other);
      await a.migrate();
      await a.insertEvent(row());
      const rows = await h.all(`SELECT COUNT(*) AS n FROM ${other}events`);
      expect(Number(rows[0]?.n)).toBe(1);
      // the default-prefix store is not migrated, so it has no tables
      await expect(
        h.all(`SELECT COUNT(*) AS n FROM ${h.prefix}events`),
      ).rejects.toThrow();
    });

    it('rejects an invalid prefix', () => {
      const h = backend.fresh();
      expect(() => h.open('Bad; DROP')).toThrow(/prefix/);
      expect(() => h.open('')).toThrow(/prefix/);
      expect(() => h.open('x'.repeat(17))).toThrow(/prefix/);
    });

    it('salts are 32 bytes, stable per day, different across days', async () => {
      const h = backend.fresh();
      const store = h.open();
      await store.migrate();
      const a = must(await store.salts.saltFor('2026-12-01'));
      expect(a).toBeInstanceOf(Uint8Array);
      expect(a.length).toBe(32);
      expect(await store.salts.saltFor('2026-12-01')).toEqual(a);
      const b = must(await store.salts.saltFor('2026-12-02'));
      expect(b.length).toBe(32);
      expect(b).not.toEqual(a);
    });

    it('returns a salt row that already exists for the day', async () => {
      const h = backend.fresh();
      const store = h.open();
      await store.migrate();
      const hex = 'ab'.repeat(32);
      const literal =
        backend.dialect === 'sqlite' ? `X'${hex}'` : `decode('${hex}', 'hex')`;
      await h.run(
        `INSERT INTO ${h.prefix}salt (day, salt, created_at) VALUES ('2026-12-01', ${literal}, 1)`,
      );
      const salt = must(await store.salts.saltFor('2026-12-01'));
      expect(Buffer.from(salt).toString('hex')).toBe(hex);
    });

    it('never creates a salt for a closed day', async () => {
      const h = backend.fresh();
      const store = h.open();
      await store.migrate();
      await store.jobs.advanceDay(META_DAY_CLOSE_LAST, '2026-12-01', 1);
      expect(await store.salts.saltFor('2026-11-30')).toBeNull();
      expect(await store.salts.saltFor('2026-12-01')).toBeNull();
      expect(await h.all(`SELECT day FROM ${h.prefix}salt`)).toEqual([]);
      expect(await store.salts.saltFor('2026-12-02')).toHaveLength(32);
    });

    // Only the async pg backend lets the two calls interleave. On SQLite
    // and the synchronous PostgreSQL executor each call runs to the end,
    // so there this checks agreement, not the insert race.
    it('two stores on the same database agree on the salt', async () => {
      const h = backend.fresh();
      const one = h.open();
      const two = h.open();
      await one.migrate();
      const [a, b] = await Promise.all([
        one.salts.saltFor('2026-12-01'),
        two.salts.saltFor('2026-12-01'),
      ]);
      expect(a).toEqual(b);
      const n = await h.all(`SELECT COUNT(*) AS n FROM ${h.prefix}salt`);
      expect(Number(n[0]?.n)).toBe(1);
    });

    it('insertEvent round-trips all columns', async () => {
      const h = backend.fresh();
      const store = h.open();
      await store.migrate();
      await store.insertEvent(row());
      await store.insertEvent(
        row({
          props: null,
          visitor: null,
          referrer_host: null,
          country: null,
          device: 'mobile',
          kind: 'view',
        }),
      );
      const rows = await h.all(`SELECT * FROM ${h.prefix}events ORDER BY id`);
      expect(rows).toHaveLength(2);
      const [first, second] = rows;
      expect(Number(first?.ts)).toBe(AT);
      expect(first).toMatchObject({
        app: 'steward',
        kind: 'event',
        name: 'process.run_started',
        visitor: 'abcdef0123456789',
        referrer_host: 'example.org',
        country: 'DE',
        device: 'desktop',
      });
      expect(JSON.parse(first?.props as string)).toEqual({
        trigger: 'manual',
        count: 3,
        dry: false,
      });
      expect(second).toMatchObject({
        kind: 'view',
        props: null,
        visitor: null,
        referrer_host: null,
        country: null,
        device: 'mobile',
      });
      expect(Number(first?.id)).toBeLessThan(Number(second?.id));
    });

    it('works end to end and stores no identifying value', async () => {
      const h = backend.fresh();
      const store = h.open();
      await store.migrate();
      const profiles = loadProfiles();
      const secrets = [
        '203.0.113.7',
        'ZwTest/1.0',
        'user-4711-secret',
        '/private/page',
        'token=abc123',
        '/processes/98765',
      ];
      const ctx = (id: 'public-site' | 'internal-betrvg') => ({
        profile: profiles[id],
        app: 'steward',
        props: {},
        salts: store.salts,
      });
      const input = {
        kind: 'view' as const,
        route: '/processes/:id',
        ip: '203.0.113.7',
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64) ZwTest/1.0',
        userId: 'user-4711-secret',
        referrer: 'https://ref.example.net/private/page?token=abc123',
        at: AT,
      };
      const r1 = await ingest(input, ctx('public-site'));
      const r2 = await ingest(input, ctx('public-site'));
      const r3 = await ingest(input, ctx('internal-betrvg'));
      expect(r1).not.toBeNull();
      if (r1 === null || r2 === null || r3 === null) return;
      expect(r1.visitor).not.toBeNull();
      expect(r1.visitor).toBe(r2.visitor);
      for (const r of [r1, r3]) await store.insertEvent(r);

      const rows = await h.all(
        `SELECT visitor, name FROM ${h.prefix}events ORDER BY id`,
      );
      expect(rows[0]).toEqual({ visitor: r1.visitor, name: r1.name });

      // scan every column of every row of every table
      const tables = await h.tables();
      expect(tables.length).toBeGreaterThanOrEqual(TABLES.length);
      let scanned = 0;
      for (const t of tables) {
        for (const r of await h.all(`SELECT * FROM ${t}`)) {
          scanned++;
          const text = JSON.stringify(r, (_k, v: unknown) =>
            typeof v === 'bigint' ? v.toString() : v,
          );
          for (const secret of secrets) expect(text).not.toContain(secret);
        }
      }
      expect(scanned).toBeGreaterThan(3);
    });
  });
});

describe.skipIf(pool === undefined)('salts and day close on postgres', () => {
  it('a salt asked for while day close runs waits for it and is not created', async () => {
    if (pool === undefined) return;
    const h = postgresBackend().fresh();
    const store = h.open();
    await store.migrate();
    await store.jobs.advanceDay(META_DAY_CLOSE_LAST, '2026-11-30', 1);
    // Day close, as closeDay does it: claim the day, delete its salt, and
    // commit only after the salt was asked for.
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`UPDATE ${h.prefix}meta SET value = $1 WHERE name = $2`, [
        '2026-12-01',
        META_DAY_CLOSE_LAST,
      ]);
      await c.query(`DELETE FROM ${h.prefix}salt WHERE day <= $1`, [
        '2026-12-01',
      ]);
      const pending = store.salts.saltFor('2026-12-01');
      await new Promise((r) => setTimeout(r, 200));
      await c.query('COMMIT');
      expect(await pending).toBeNull();
    } finally {
      c.release();
    }
    expect(await h.all(`SELECT day FROM ${h.prefix}salt`)).toEqual([]);
  });
});
