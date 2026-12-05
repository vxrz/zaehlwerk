import { afterAll, describe, expect, it } from 'vitest';
import {
  ScenarioFailure,
  closeScenarioPool,
  scanTables,
  scenarioBackends,
} from './harness.fixture.js';

// The scan must read binary columns: node:sqlite returns BLOBs as
// Uint8Array and pg returns bytea as Buffer.
describe('forbidden-value scan', () => {
  afterAll(closeScenarioPool);

  for (const backend of scenarioBackends) {
    const skip = backend.name === 'postgres' && !process.env.ZW_TEST_PG_URL;
    it.skipIf(skip)(
      `finds a value inside a binary column on ${backend.name}`,
      async () => {
        const db = await backend.open();
        try {
          const sqlite = db.kind === 'sqlite';
          await db.exec(
            `CREATE TABLE ${db.prefix}probe (v ${sqlite ? 'BLOB' : 'BYTEA'})`,
          );
          await db.exec(
            `INSERT INTO ${db.prefix}probe (v) VALUES (${sqlite ? '?' : '$1'})`,
            [Buffer.from('client 203.0.113.7 seen')],
          );
          await expect(scanTables(db, ['203.0.113.7'])).rejects.toBeInstanceOf(
            ScenarioFailure,
          );
          await expect(scanTables(db, ['192.0.2.99'])).resolves.toBeGreaterThan(
            0,
          );
        } finally {
          await db.drop();
        }
      },
    );
  }
});
