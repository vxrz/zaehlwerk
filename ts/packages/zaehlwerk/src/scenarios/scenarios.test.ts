// Runs every file in spec/scenarios once per profile in its `profiles` list
// and per backend: SQLite always, PostgreSQL when ZW_TEST_PG_URL is set.
//
//   cd ts && npm test                              # SQLite only
//   ZW_TEST_PG_URL=postgresql://postgres@127.0.0.1:5433/zw_test npm test
//
// Known failures are listed in KNOWN_FAILING below; each must fail at the
// stated step with the stated check, or the test fails.
import { readFileSync, readdirSync } from 'node:fs';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  closeScenarioPool,
  loadScenario,
  runScenario,
  scenarioBackends,
} from './harness.fixture.js';
import type { ScenarioFailure } from './harness.fixture.js';

const dir = new URL('../../../../../spec/scenarios/', import.meta.url);
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.yaml'))
  .sort();
const pgUrl = process.env.ZW_TEST_PG_URL;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(async () => {
  await closeScenarioPool();
});

/**
 * Known failures, keyed by "file profile backend". Each runs with its
 * expected failure: the scenario must fail at `step` with a check of `kind`
 * (see ScenarioFailure). A pass, or any other failure, fails the test.
 */
const KNOWN_FAILING: Record<
  string,
  { step: number; kind: string; reason: string }
> = {
  'Z06-visitor-days.yaml internal-betrvg sqlite': {
    step: 3,
    kind: 'tables:zw_events',
    reason:
      'step 3 (12-02 09:00) expects the raw 12-01 events; the request finds day close overdue (Z13 rule), which removes them first; 5 rows found, 10 expected',
  },
  'Z06-visitor-days.yaml internal-betrvg postgres': {
    step: 3,
    kind: 'tables:zw_events',
    reason: 'same as the sqlite case',
  },
};

describe('conformance scenarios (spec/scenarios)', () => {
  const generated = new Set<string>();

  it('finds the scenario files', () => {
    expect(files).toContain('Z02-route-template.yaml');
    expect(files.length).toBeGreaterThanOrEqual(15);
  });

  for (const file of files) {
    const s = loadScenario(readFileSync(new URL(file, dir), 'utf8'));
    describe(file, () => {
      it('names its own id', () => {
        expect(file.startsWith(`${s.id}-`)).toBe(true);
      });
      for (const profile of s.profiles)
        for (const backend of scenarioBackends) {
          const name = `${profile} on ${backend.name}`;
          const key = `${file} ${profile} ${backend.name}`;
          generated.add(key);
          const skip = backend.name === 'postgres' && pgUrl === undefined;
          const known = KNOWN_FAILING[key];
          const body = () => runScenario(s, profile, backend);
          if (skip) it.skip(name, body);
          else if (known !== undefined)
            it(
              name,
              async () => {
                const err: unknown = await body().then(
                  () => undefined,
                  (e: unknown) => e,
                );
                expect(err).toBeInstanceOf(Error);
                const f = err as ScenarioFailure;
                expect({ step: f.step, kind: f.kind }).toEqual({
                  step: known.step,
                  kind: known.kind,
                });
              },
              30_000,
            );
          else
            it(
              name,
              async () => {
                await body();
              },
              30_000,
            );
        }
    });
  }

  it('lists only cases that exist', () => {
    for (const key of Object.keys(KNOWN_FAILING))
      expect(generated).toContain(key);
  });
});
