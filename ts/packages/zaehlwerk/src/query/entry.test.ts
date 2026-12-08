import { describe, expect, it } from 'vitest';
import type { ViewGroup } from '../store/jobs-storage.js';
import { buildEntryRows, suppressEntries } from './entry.js';
import type { EntryDay } from './entry.js';

const H = 3_600_000;
const v = (
  visitor: string,
  name: string,
  first: number,
  views = 1,
  app = 'a',
): ViewGroup => ({ app, visitor, name, first, views });

/** The stored rows as `grouping name: visitors`, per app. */
function rows(views: ViewGroup[]): string[] {
  return buildEntryRows(views)
    .map(
      (r) =>
        `${r.app} ${r.grouping} ${r.name}: ${String(r.visitors)}` +
        (r.events === 0 && r.kind === '' && r.props === '' ? '' : ' !'),
    )
    .sort();
}

describe('entry rows at day close', () => {
  it('takes the route of the first time bucket, and "" when it holds several', () => {
    expect(
      rows([
        // One route first, then others later: entry /a.
        v('p1', '/a', 9 * H),
        v('p1', '/b', 10 * H, 2),
        // Two routes in the first hour: unknown.
        v('p2', '/a', 9 * H),
        v('p2', '/b', 9 * H),
        // Reloads of one route in the first hour: still known.
        v('p3', '/b', 11 * H, 3),
        v('p3', '/a', 12 * H),
        // One view only: a single-page visitor.
        v('p4', '/c', 8 * H),
      ]),
    ).toEqual([
      'a entry /a: 1',
      'a entry /b: 1',
      'a entry /c: 1',
      'a entry : 1',
      'a single_page : 1',
    ]);
  });

  it('counts a single-page visitor by views, not routes, and per app', () => {
    expect(
      rows([
        v('p1', '/a', 9 * H, 2),
        v('p2', '/a', 9 * H),
        v('p2', '/a', 9 * H, 1, 'b'),
        v('p3', '/a', 9 * H, 1, 'b'),
        v('p4', '/x', 7 * H, 1, 'b'),
        v('p4', '/a', 9 * H, 1, 'b'),
      ]),
    ).toEqual([
      'a entry /a: 2',
      'a single_page : 1',
      'b entry /a: 2',
      'b entry /x: 1',
      'b single_page : 2',
    ]);
  });

  it('writes a single-page row of 0 for an app with views, and nothing without', () => {
    expect(rows([v('p1', '/a', 9 * H, 2)])).toEqual([
      'a entry /a: 1',
      'a single_page : 0',
    ]);
    expect(rows([])).toEqual([]);
  });
});

const K = 5;
function day(d: Partial<EntryDay>): EntryDay {
  return {
    views: 40,
    entries: new Map(),
    single: undefined,
    routes: new Map(),
    modules: new Map(),
    ...d,
  };
}
const hidden = (d: Partial<EntryDay>) => {
  const s = suppressEntries(day(d), K);
  return {
    entries: Object.fromEntries([...s.entries].sort()),
    single: s.single,
  };
};

describe('suppression of entry cells and single-page visitors', () => {
  it('shows cells of k or more that no shown cell exceeds by 1 to k - 1', () => {
    expect(
      hidden({
        entries: new Map([
          ['/a', 20],
          ['/b', 20],
        ]),
        routes: new Map([
          ['/a', 20],
          ['/b', 30],
        ]),
        modules: new Map([
          ['/a', 20],
          ['/b', 25],
        ]),
        single: 10,
      }),
    ).toEqual({ entries: {}, single: undefined });
  });

  it('hides a cell below k, and the smallest other one with it', () => {
    expect(
      hidden({
        entries: new Map([
          ['/a', 3],
          ['/b', 7],
          ['/c', 30],
        ]),
      }),
    ).toEqual({
      entries: { '/a': 'below_k', '/b': 'complementary' },
      single: undefined,
    });
  });

  it('hides an entry cell whose route or module exceeds it by 1 to k - 1', () => {
    expect(
      hidden({
        views: 60,
        entries: new Map([
          ['/a', 20],
          ['/b', 20],
          ['/c', 20],
        ]),
        routes: new Map([['/a', 22]]),
        modules: new Map([['/b', 24]]),
      }).entries,
    ).toEqual({ '/a': 'complementary', '/b': 'complementary' });
    // A route hidden in its own breakdown is not compared.
    expect(
      hidden({
        entries: new Map([
          ['/a', 20],
          ['/b', 20],
        ]),
      }).entries,
    ).toEqual({});
  });

  it('never leaves one hidden entry cell, or a hidden sum below k', () => {
    // Two cells of 1 each would add up to 2: a third is hidden.
    expect(
      hidden({
        views: 52,
        entries: new Map([
          ['/a', 1],
          ['/b', 1],
          ['/c', 20],
          ['/d', 30],
        ]),
      }).entries,
    ).toEqual({
      '/a': 'below_k',
      '/b': 'below_k',
      '/c': 'complementary',
    });
    // One cell hidden by a gap alone takes the smallest shown one along.
    expect(
      hidden({
        views: 60,
        entries: new Map([
          ['', 10],
          ['/a', 20],
          ['/b', 30],
        ]),
        routes: new Map([['/b', 31]]),
      }).entries,
    ).toEqual({ '': 'complementary', '/b': 'complementary' });
  });

  it('breaks ties between equal cells by route bytes', () => {
    expect(
      hidden({
        views: 33,
        entries: new Map([
          ['/b', 10],
          ['/a', 10],
          ['/z', 2],
          ['/c', 11],
        ]),
      }).entries,
    ).toEqual({ '/a': 'complementary', '/z': 'below_k' });
  });

  it('hides everything when the view cell is hidden', () => {
    expect(
      hidden({
        views: undefined,
        entries: new Map([
          ['/a', 3],
          ['/b', 20],
        ]),
        single: 6,
      }),
    ).toEqual({
      entries: { '/a': 'below_k', '/b': 'complementary' },
      single: 'complementary',
    });
  });

  it('hides a single-page count of 0 as complementary when the view cell is hidden', () => {
    expect(hidden({ views: undefined, single: 0 }).single).toBe(
      'complementary',
    );
    expect(hidden({ views: undefined, single: 3 }).single).toBe('below_k');
  });

  it('hides single-page visitors below k, or 1 to k - 1 apart from the views', () => {
    expect(hidden({ single: 3 }).single).toBe('below_k');
    expect(hidden({ single: 37 }).single).toBe('complementary');
    expect(hidden({ single: 40 }).single).toBeUndefined();
    expect(hidden({ single: 0 }).single).toBeUndefined();
    // With the unknown entries shown: V - E('') - S is checked too.
    expect(
      hidden({
        single: 20,
        entries: new Map([
          ['', 18],
          ['/a', 22],
        ]),
      }).single,
    ).toBe('complementary');
    // With them hidden, that difference cannot be formed.
    expect(
      hidden({
        single: 20,
        entries: new Map([
          ['', 3],
          ['/a', 15],
          ['/b', 22],
        ]),
      }),
    ).toEqual({
      entries: { '': 'below_k', '/a': 'complementary' },
      single: undefined,
    });
  });
});
