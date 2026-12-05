// Runs the jobs through a real Laufzettel on the host's own database.
// Laufzettel is private and optional, so these tests skip when it cannot
// be resolved; the `laufzettel` CI job sets ZW_REQUIRE_LAUFZETTEL=1 to
// fail instead of skipping.
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk } from '../core/index.js';
import { laufzettel } from './index.js';
import type { LaufzettelLike } from './index.js';

/** What the tests use of the real Laufzettel, typed here on purpose. */
interface RealLaufzettel extends LaufzettelLike {
  migrate(): Promise<string[]>;
  worker(): {
    start(): Promise<void>;
    stop(): Promise<void>;
    runUntilIdle(): Promise<void>;
  };
  inspect(runId: string): Promise<{ status: string; result: unknown }>;
}
interface Module {
  Laufzettel: new (opts: {
    store: unknown;
    clock?: () => number;
  }) => RealLaufzettel;
  sqliteSync: (db: DatabaseSync) => unknown;
}

const specifier = 'laufzettel';
const mod = await import(/* @vite-ignore */ specifier).then(
  (m: unknown) => m as Module,
  (e: unknown) => {
    if (process.env.ZW_REQUIRE_LAUFZETTEL === '1') throw e;
    return undefined;
  },
);

const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

describe.skipIf(mod === undefined)('with Laufzettel', () => {
  async function setup() {
    if (mod === undefined) throw new Error('unreachable: skipped');
    const { Laufzettel, sqliteSync } = mod;
    // One host database for both libraries.
    const db = new DatabaseSync(':memory:');
    const lz = new Laufzettel({ store: sqliteSync(db) });
    const zw = createZaehlwerk({
      profile: 'product',
      database: db,
      jobs: laufzettel(lz),
      authorize: () => true,
      onWarning: () => {},
    });
    open.push(zw);
    await zw.ready;
    await lz.migrate();
    const count = (table: string) =>
      (
        db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
          n: number;
        }
      ).n;
    return { db, lz, zw, count };
  }

  it('queues the jobs, and the worker runs them to success', async () => {
    const { lz, zw, count } = await setup();
    await zw.track('signup');
    expect(count('zw_rollup_hour')).toBe(0);

    const later = Date.now() + 3 * 86_400_000;
    const report = await zw.runJobs(later);
    for (const job of [report.rollup, report.dayClose, report.retention]) {
      expect(job).toMatchObject({ ran: false, reason: 'queued' });
    }
    // Queued only: nothing ran yet.
    expect(count('zw_rollup_hour')).toBe(0);

    const worker = lz.worker();
    await worker.start();
    await worker.runUntilIdle();
    await worker.stop();

    expect(count('zw_rollup_hour')).toBeGreaterThan(0);
    expect(count('zw_rollup_day')).toBeGreaterThan(0);
    for (const job of [report.rollup, report.dayClose, report.retention]) {
      const runId = (job as { runId: string }).runId;
      expect(await lz.inspect(runId)).toMatchObject({ status: 'succeeded' });
    }
    const rolled = await lz.inspect((report.rollup as { runId: string }).runId);
    expect(rolled.result).toMatchObject({ skipped: false });
  });

  it('starts a round once however often it is asked for', async () => {
    const { zw } = await setup();
    const at = Date.parse('2026-12-02T10:30:00Z');
    const first = await zw.runJobs(at);
    const again = await zw.runJobs(at + 60_000);
    expect(again).toEqual(first);
  });
});
