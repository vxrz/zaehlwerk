import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { moduleOf } from '../query/module.js';
import type { Question } from '../query/types.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

/*
 * Brute force over real visitors (decision 0016): random small populations
 * view random routes at random hours on several days; day close and the
 * query layer then answer every entry route, the single-page count and
 * share, and the cells they can be compared with: the day's total, the
 * `view` cell of `[kind]`, and the `[route]` and `[module]` breakdowns.
 * Every shown number must be true; no shown number that contains another
 * may exceed it by 1 to k - 1; the hidden entry cells of a day add up to 0
 * or at least k and are never one alone; and the share divides by the
 * views of exactly the days whose count it shows.
 */

const K = 5;
const DAYS = ['2026-12-01', '2026-12-02', '2026-12-03'];
const ROUTES = ['/a', '/a/x', '/a/y', '/b', '/b/z', '/c'];
const HOURS = [9, 10, 11];

/** A small seeded generator (mulberry32), so a failure can be replayed. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Row = Record<string, unknown>;
interface Answer {
  rows: Row[];
  suppressed: { cell: Record<string, string>; reason: string }[];
  partial: { cell: Record<string, string> }[];
}

const open: Zaehlwerk[] = [];
const seen = { shown: 0, hidden: 0, unknown: 0, single: 0 };
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

/** One person's views on one day: route and hour. */
type Views = { route: string; hour: number }[];

function truth(people: Views[]) {
  const entries = new Map<string, number>();
  let single = 0;
  let views = 0;
  for (const v of people) {
    if (v.length === 0) continue;
    views++;
    if (v.length === 1) single++;
    const first = Math.min(...v.map((x) => x.hour));
    const routes = new Set(
      v.filter((x) => x.hour === first).map((x) => x.route),
    );
    const [only] = routes;
    const entry = routes.size === 1 && only !== undefined ? only : '';
    entries.set(entry, (entries.get(entry) ?? 0) + 1);
  }
  return { entries, single, views };
}

const small = (gap: number) => gap >= 1 && gap < K;

describe('entry pages: brute force over visitors', () => {
  it.each(Array.from({ length: 16 }, (_, i) => i + 1))(
    'seed %i: shown values are true, and no difference is below k',
    async (seed) => {
      const next = rng(seed);
      const zw = createZaehlwerk({
        profile: 'product',
        database: new DatabaseSync(':memory:'),
        app: 'brute',
        jobs: 'manual',
        k: K,
        identify: (req) => (req as { user: string }).user,
        authorize: () => true,
        events: ['e'],
        entryPages: true,
        now: () => Date.parse('2026-12-01T09:00:00Z'),
      });
      open.push(zw);

      const done = new Map<string, Views[]>();
      for (const [d, day] of DAYS.entries()) {
        const people = Math.floor(next() * 70);
        // Quiet days have many single-page visitors and few entry routes.
        const quiet = next() < 0.5;
        const sameHour = next() < 0.5;
        const pick = () => HOURS[Math.floor(next() * HOURS.length)] ?? 9;
        const p = ROUTES.map(() =>
          next() < 0.4 ? 0 : quiet ? 0.03 + next() * 0.3 : 0.1 + next() * 0.5,
        );
        const today: Views[] = [];
        for (let u = 0; u < people; u++) {
          const request = {
            headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Zw/1.0' },
            remoteAddress: '198.51.100.7',
            request: { user: `s${String(seed)}-d${String(d)}-u${String(u)}` },
          };
          const views: Views = [];
          // On some days most people view all their pages within one hour.
          const oneHour = sameHour && next() < 0.9 ? pick() : undefined;
          for (const [r, route] of ROUTES.entries()) {
            if (next() >= (p[r] ?? 0)) continue;
            const times = next() < 0.3 ? 2 : 1;
            for (let t = 0; t < times; t++) {
              const hour = oneHour ?? pick();
              const at = Date.parse(
                `${day}T${String(hour).padStart(2, '0')}:${String(u % 60).padStart(2, '0')}:00Z`,
              );
              await zw.record({
                method: 'GET',
                route,
                status: 200,
                contentType: 'text/html',
                at,
                ...request,
              });
              views.push({ route, hour });
            }
          }
          // Events play no part in entry pages, but share the [kind] line.
          if (next() < 0.6) await zw.track('e', undefined, { request });
          today.push(views);
        }
        done.set(day, today);
      }
      await zw.runJobs(
        Date.parse(`${DAYS.at(-1) ?? ''}T00:10:00Z`) + 86_400_000,
      );

      const ask = async (q: Question) => {
        const a = (await zw.ask('admin', q)) as unknown as Answer;
        expect(a).toHaveProperty('rows');
        return a;
      };
      /** Shown values of one dimension, as value to row (null when hidden). */
      const byDim = (a: Answer, dim: string) =>
        new Map(a.rows.map((r) => [String(r[dim]), r]));

      for (const day of DAYS) {
        const period = { from: day, to: day };
        const t = truth(done.get(day) ?? []);
        const entry = byDim(
          await ask({
            metrics: ['visitors'],
            dimensions: ['entry_route'],
            period,
          }),
          'entry_route',
        );
        const route = byDim(
          await ask({
            metrics: ['visitors', 'events'],
            dimensions: ['route'],
            period,
          }),
          'route',
        );
        const module = byDim(
          await ask({ metrics: ['visitors'], dimensions: ['module'], period }),
          'module',
        );
        const kind = byDim(
          await ask({ metrics: ['visitors'], dimensions: ['kind'], period }),
          'kind',
        );
        const total = (await ask({ metrics: ['visitors'], period })).rows[0]
          ?.visitors as number | null | undefined;
        const single = (
          await ask({
            metrics: ['single_page_visitors', 'single_page_share'],
            period,
          })
        ).rows[0];

        const V = kind.get('view')?.visitors as number | null | undefined;
        const shownE = new Map<string, number>();
        for (const [r, row] of entry) {
          const value = row.visitors as number | null;
          if (r === '' && value !== null) seen.unknown++;
          seen[value === null ? 'hidden' : 'shown']++;
          if (value === null) continue;
          shownE.set(r, value);
          expect(value, `${day} ${r}`).toBe(t.entries.get(r));
          expect(value).toBeGreaterThanOrEqual(K);
          const label = `${day} entry ${r}=${String(value)}`;
          // Every shown cell that contains the entry cell. The total minus
          // an entry cell is small only where it equals the total minus V,
          // which the total and [kind] already show.
          if (typeof V === 'number')
            expect(small(V - value), `${label} vs V ${String(V)}`).toBe(false);
          if (typeof total === 'number' && small(total - value))
            expect(V).toBe(value);
          if (r === '') continue;
          const R = route.get(r);
          const Rv = R?.visitors as number | null | undefined;
          if (typeof Rv === 'number') {
            expect(small(Rv - value), `${label} vs route ${String(Rv)}`).toBe(
              false,
            );
            // Views minus entries is small only where the route's own row
            // already shows it: all its visitors entered there.
            const Re = R?.events as number;
            if (small(Re - value)) expect(Rv).toBe(value);
          }
          const M = module.get(moduleOf(r, 1))?.visitors;
          if (typeof M === 'number')
            expect(small(M - value), `${label} vs module ${String(M)}`).toBe(
              false,
            );
        }
        // Entry cells partition V: the hidden ones are never one alone and
        // never add up to 1 to k - 1.
        if (typeof V === 'number') {
          const hiddenRoutes = [...entry.keys()].filter((r) => !shownE.has(r));
          const hiddenSum = V - [...shownE.values()].reduce((s, v) => s + v, 0);
          expect(hiddenRoutes.length, `${day} hidden entries`).not.toBe(1);
          expect(
            small(hiddenSum),
            `${day} hidden sum ${String(hiddenSum)}`,
          ).toBe(false);
        } else expect(shownE.size, `${day}: view cell hidden`).toBe(0);

        const S = single?.single_page_visitors as number | null | undefined;
        if (typeof S === 'number') {
          seen.single++;
          expect(S, `${day} single`).toBe(t.single);
          expect(S === 0 || S >= K).toBe(true);
          expect(typeof V).toBe('number');
          const views = V as number;
          expect(
            small(views - S),
            `${day} S=${String(S)} V=${String(views)}`,
          ).toBe(false);
          if (typeof total === 'number' && small(total - S)) expect(S).toBe(V);
          const unknown = shownE.get('') ?? (entry.has('') ? undefined : 0);
          if (unknown !== undefined)
            expect(small(views - unknown - S), `${day} V-E('')-S`).toBe(false);
          expect(single?.single_page_share).toBe(
            Math.round((10000 * S) / views) / 10000,
          );
        }
      }

      // Several days add up only the shown days; the share uses the views
      // of exactly the days whose count it shows.
      const period = { from: DAYS[0] ?? '', to: DAYS.at(-1) ?? '' };
      const perDay = await ask({
        metrics: ['single_page_visitors'],
        period,
        granularity: 'day',
      });
      const kindDays = await ask({
        metrics: ['visitors'],
        dimensions: ['kind'],
        period,
        granularity: 'day',
      });
      const all = (
        await ask({
          metrics: ['single_page_visitors', 'single_page_share'],
          period,
        })
      ).rows[0];
      const shownDays = perDay.rows.filter(
        (r) => r.single_page_visitors !== null,
      );
      const S = shownDays.reduce(
        (s, r) => s + (r.single_page_visitors as number),
        0,
      );
      const V = shownDays.reduce((s, r) => {
        const v = kindDays.rows.find(
          (x) => x.bucket === r.bucket && x.kind === 'view',
        )?.visitors;
        expect(typeof v).toBe('number');
        return s + (v as number);
      }, 0);
      if (all !== undefined)
        expect(all).toMatchObject(
          shownDays.length === 0
            ? { single_page_visitors: null, single_page_share: null }
            : {
                single_page_visitors: S,
                single_page_share: Math.round((10000 * S) / V) / 10000,
              },
        );
      const entryDays = await ask({
        metrics: ['visitors'],
        dimensions: ['entry_route'],
        period,
        granularity: 'day',
      });
      const entryAll = await ask({
        metrics: ['visitor_days'],
        dimensions: ['entry_route'],
        period,
      });
      for (const row of entryAll.rows) {
        const days = entryDays.rows.filter(
          (r) => r.entry_route === row.entry_route,
        );
        const shown = days.filter((r) => r.visitors !== null);
        expect(row.visitor_days, String(row.entry_route)).toBe(
          shown.length === 0
            ? null
            : shown.reduce((s, r) => s + (r.visitors as number), 0),
        );
        expect(
          entryAll.partial.some((p) => p.cell.entry_route === row.entry_route),
        ).toBe(shown.length > 0 && shown.length < days.length);
      }
    },
  );

  it('met shown, hidden and unknown entries, and shown single-page counts', () => {
    expect(seen.shown).toBeGreaterThan(20);
    expect(seen.hidden).toBeGreaterThan(20);
    expect(seen.unknown).toBeGreaterThan(5);
    expect(seen.single).toBeGreaterThan(5);
  });
});
