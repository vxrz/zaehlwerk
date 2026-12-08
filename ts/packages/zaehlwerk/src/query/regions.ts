import type { SuppressionReason } from './types.js';

/** One set of people on one day, named by the goal ids they all reached. */
export interface GoalSet {
  /** Goal ids; none for the day's total. */
  ids: readonly string[];
  /** Distinct visitors in the set. */
  visitors: number;
  /**
   * For a one-goal set: the reason its goal day-cell is suppressed in the
   * goal's own question, which hides it here too.
   */
  hidden?: SuppressionReason;
}

const compareIds = (a: string, b: string) =>
  Buffer.compare(Buffer.from(a), Buffer.from(b));

/** The key of a goal set: its distinct ids in byte order, joined. */
export const setKey = (ids: readonly string[]): string =>
  [...new Set(ids)].sort(compareIds).join('\u0000');

/** Canonical order of sets: fewer ids first, then id by id in byte order. */
function canonical(a: readonly string[], b: readonly string[]): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) {
    const c = compareIds(a[i] ?? '', b[i] ?? '');
    if (c !== 0) return c;
  }
  return 0;
}

/**
 * Steps the search for families may take per check before it gives up
 * and hides every set it could (decision 0020).
 */
export const SEARCH_BUDGET = 200_000;

interface Entry {
  key: string;
  ids: readonly string[];
  visitors: number;
  hidden?: SuppressionReason;
  /** The goals as a bit set, bit i for the i-th goal id in byte order. */
  mask: bigint;
}

/** A known set: shown, or a set the reader knows to be empty. */
interface Known {
  entry: Entry;
  mask: bigint;
  /** Whether hiding it is possible: two or more goals, someone in it. */
  hideable: boolean;
}

const bits = (m: bigint): number => {
  let n = 0;
  for (let x = m; x > 0n; x &= x - 1n) n++;
  return n;
};

const within = (a: bigint, b: bigint) => (a & b) === a;

/**
 * Suppression of every goal set of one day, across all funnels and goals
 * (spec "Goals and funnels", decisions 0015 and 0020). A one-goal set is a
 * goal's own day-cell and keeps its state; the set without goals is the
 * day's total and is never hidden here. A set of two or more goals is
 * suppressed below k (`below_k`), and as `complementary` by four rules,
 * tried in this order until none hides anything:
 *
 * 1. gap: a known strict subset differs from it by 1 to k − 1 people;
 * 2. meet: two known sets share goals whose set is not known;
 * 3. cycle: the known sets do not reduce to nothing by removing, one at a
 *    time, a goal whose sets form a chain (the family is not β-acyclic);
 * 4. block: for a maximal union-closed family of known sets, the people in
 *    one of its sets and in none of its larger sets are 1 to k − 1.
 *
 * Known sets are the shown ones and those of no visitor, which are shown
 * as absent. Each rule hides one set and starts over; a set with no
 * visitor is never hidden, nor a goal's own set. Sets are taken in
 * canonical order (fewer ids first, then by ids), so the result does not
 * depend on the order of funnels or steps. Returns the reason per
 * suppressed set key.
 */
export function suppressSets(
  sets: readonly GoalSet[],
  k: number,
  budget = SEARCH_BUDGET,
): Map<string, SuppressionReason> {
  const byKey = new Map<string, Omit<Entry, 'mask'>>();
  for (const s of sets) {
    const key = setKey(s.ids);
    const seen = byKey.get(key);
    const ids = key === '' ? [] : key.split('\u0000');
    // One set has one count; if two ever differed, neither is shown.
    if (seen === undefined) byKey.set(key, { ...s, key, ids });
    else if (seen.visitors !== s.visitors || s.hidden !== undefined)
      byKey.set(key, { ...seen, hidden: s.hidden ?? 'complementary' });
  }
  const goals = [...new Set([...byKey.values()].flatMap((s) => s.ids))].sort(
    compareIds,
  );
  const bit = new Map(goals.map((g, i) => [g, 1n << BigInt(i)]));
  const all: Entry[] = [...byKey.values()]
    .sort((a, b) => canonical(a.ids, b.ids))
    .map((s) => ({
      ...s,
      mask: s.ids.reduce((m, id) => m | (bit.get(id) ?? 0n), 0n),
    }));

  const out = new Map<string, SuppressionReason>();
  for (const s of all) {
    if (s.ids.length === 0) continue;
    if (s.hidden !== undefined) out.set(s.key, s.hidden);
    else if (s.ids.length > 1 && s.visitors > 0 && s.visitors < k)
      out.set(s.key, 'below_k');
  }

  for (;;) {
    const known: Known[] = all
      .filter((s) => s.ids.length === 0 || !out.has(s.key))
      .map((s) => ({
        entry: s,
        mask: s.mask,
        hideable: s.ids.length > 1 && s.visitors > 0,
      }));
    const next =
      gapRule(known, k) ??
      meetRule(known) ??
      cycleRule(known) ??
      blockRule(known, k, budget);
    if (next === undefined) break;
    if (next === 'overflow') {
      for (const s of known)
        if (s.hideable) out.set(s.entry.key, 'complementary');
      break;
    }
    out.set(next.entry.key, 'complementary');
  }
  return out;
}

const small = (d: number, k: number) => d > 0 && d < k;

/** Rule 1: the first set a known strict subset differs from by 1 to k − 1. */
function gapRule(known: Known[], k: number): Known | undefined {
  return known.find(
    (s) =>
      s.hideable &&
      known.some(
        (a) =>
          a.mask !== s.mask &&
          within(a.mask, s.mask) &&
          small(a.entry.visitors - s.entry.visitors, k),
      ),
  );
}

/** The later of two sets that can be hidden, if any. */
const later = (a: Known, b: Known): Known | undefined =>
  b.hideable ? b : a.hideable ? a : undefined;

/** Rule 2: two known sets whose shared goals are not a known set. */
function meetRule(known: Known[]): Known | undefined {
  const masks = new Set(known.map((s) => s.mask));
  for (const [j, y] of known.entries())
    for (const x of known.slice(0, j)) {
      const shared = x.mask & y.mask;
      if (shared === 0n || masks.has(shared)) continue;
      const pick = later(x, y);
      if (pick !== undefined) return pick;
    }
  return undefined;
}

/**
 * Rule 3: removes, one at a time, the first goal whose known sets form a
 * chain (each inside the next), from every set. If goals remain and none
 * can go, the family has a cycle: the last set that still holds two or
 * more of them and can be hidden is hidden.
 */
function cycleRule(known: Known[]): Known | undefined {
  let edges = known
    .filter((s) => s.mask !== 0n)
    .map((s) => ({ set: s, rest: s.mask }));
  let left = edges.reduce((m, e) => m | e.rest, 0n);
  while (left !== 0n) {
    let removed = false;
    for (let v = 1n; v <= left; v <<= 1n) {
      if ((left & v) === 0n) continue;
      const holding = edges
        .filter((e) => (e.rest & v) !== 0n)
        .map((e) => e.rest)
        .sort((a, b) => bits(a) - bits(b));
      if (holding.every((m, i) => i === 0 || within(holding[i - 1] ?? 0n, m))) {
        left &= ~v;
        edges = edges
          .map((e) => ({ ...e, rest: e.rest & ~v }))
          .filter((e) => e.rest !== 0n);
        removed = true;
        break;
      }
    }
    if (removed) continue;
    const pick = edges
      .filter((e) => e.set.hideable && bits(e.rest) > 1)
      .at(-1)?.set;
    return pick;
  }
  return undefined;
}

class Overflow extends Error {}

/**
 * Every maximal union-closed family of known sets, as lists of indexes
 * into `known` (decision 0020): include-first search over the sets in
 * canonical order, with the bound of Bron and Kerbosch.
 */
function* families(known: Known[], steps: number): Generator<number[]> {
  const at = new Map(known.map((s, i) => [s.mask, i]));
  let budget = steps;
  const addable = (d: readonly number[], t: number) =>
    d.every((x) => at.has((known[x]?.mask ?? 0n) | (known[t]?.mask ?? 0n)));
  const fits = (t: number, others: readonly number[]) =>
    others.every((x) =>
      at.has((known[x]?.mask ?? 0n) | (known[t]?.mask ?? 0n)),
    );
  const seen = new Set<string>();

  function* search(
    d: number[],
    cand: number[],
    excl: number[],
  ): Generator<number[]> {
    if (--budget < 0) throw new Overflow();
    const [t, ...rest] = cand;
    if (t === undefined) {
      if (excl.length > 0) return;
      const key = [...d].sort((a, b) => a - b).join(',');
      if (!seen.has(key)) {
        seen.add(key);
        yield d;
      }
      return;
    }
    // A set left out that fits with everything still possible would make
    // every family below this point not maximal.
    const possible = [...cand, ...excl];
    if (excl.some((x) => fits(x, possible))) return;
    const tMask = known[t]?.mask ?? 0n;
    const grown = new Set(d);
    grown.add(t);
    for (const x of d) {
      const u = at.get((known[x]?.mask ?? 0n) | tMask);
      if (u !== undefined) grown.add(u);
    }
    const g = [...grown];
    yield* search(
      g,
      rest.filter((c) => !grown.has(c) && addable(g, c)),
      excl.filter((c) => !grown.has(c) && addable(g, c)),
    );
    yield* search(d, rest, [...excl, t]);
  }

  yield* search([], [...known.keys()], []);
}

/**
 * Rule 4: for each maximal union-closed family, the people of each set in
 * none of the family's larger sets (a block, computed by Möbius inversion
 * from the larger sets down). If a block is 1 to k − 1, the last set that
 * can be hidden among the set and the unions of its smallest larger sets
 * in the family is hidden.
 */
function blockRule(
  known: Known[],
  k: number,
  steps: number,
): Known | 'overflow' | undefined {
  try {
    for (const family of families(known, steps)) {
      const sets = family
        .map((i) => known[i])
        .filter((s): s is Known => s !== undefined)
        .sort((a, b) => canonical(a.entry.ids, b.entry.ids));
      const block = new Map<bigint, number>();
      for (const s of [...sets].reverse()) {
        let n = s.entry.visitors;
        for (const u of sets)
          if (u.mask !== s.mask && within(s.mask, u.mask))
            n -= block.get(u.mask) ?? 0;
        block.set(s.mask, n);
      }
      for (const s of sets) {
        if (!small(block.get(s.mask) ?? 0, k)) continue;
        const above = sets.filter(
          (u) => u.mask !== s.mask && within(s.mask, u.mask),
        );
        const least = above.filter(
          (u) =>
            !above.some((v) => v.mask !== u.mask && within(v.mask, u.mask)),
        );
        const reach = above.filter((u) =>
          within(
            u.mask,
            least.reduce(
              (m, l) => (within(l.mask, u.mask) ? m | l.mask : m),
              0n,
            ),
          ),
        );
        const pick = [s, ...reach]
          .filter((u) => u.hideable)
          .sort((a, b) => canonical(a.entry.ids, b.entry.ids))
          .at(-1);
        if (pick !== undefined) return pick;
      }
    }
  } catch (e) {
    if (e instanceof Overflow) return 'overflow';
    throw e;
  }
  return undefined;
}
