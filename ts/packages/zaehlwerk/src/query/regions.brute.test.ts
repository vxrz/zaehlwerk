import { describe, expect, it } from 'vitest';
import { setKey, suppressSets } from './regions.js';
import type { GoalSet } from './regions.js';

/*
 * Brute force over every region a reader can derive (decision 0020).
 * Goals are bits 0..n-1, a set of goals is a bit mask, and an atom is the
 * exact set of goals one person reached. A set S counts the atoms that
 * contain it; a reader who knows the counts of a family K can derive the
 * size of a region (a set of atoms) exactly when its indicator is a linear
 * combination of the indicators of K. These tests enumerate all of them.
 */

const NAMES = ['a', 'b', 'c', 'd', 'e'];
const ones = (m: number) => {
  let c = 0;
  for (let x = m; x > 0; x &= x - 1) c++;
  return c;
};
const name = (m: number) =>
  NAMES.filter((_, i) => (m >> i) & 1).join('') || '∅';

/** Indicator rows of the sets of `fam` over the 2^n atoms. */
const rows = (n: number, fam: readonly number[]) =>
  fam.map((s) =>
    Array.from({ length: 1 << n }, (_, p) => ((p & s) === s ? 1 : 0)),
  );

/** Reduced row echelon form; returns the nonzero rows. */
function echelon(m: number[][]): number[][] {
  const a = m.map((r) => [...r]);
  const width = a[0]?.length ?? 0;
  let r = 0;
  for (let c = 0; c < width && r < a.length; c++) {
    const p = a.findIndex((row, i) => i >= r && Math.abs(row[c] ?? 0) > 1e-9);
    if (p < 0) continue;
    [a[r], a[p]] = [a[p] ?? [], a[r] ?? []];
    const pivot = a[r] ?? [];
    const f = pivot[c] ?? 1;
    for (let j = 0; j < width; j++) pivot[j] = (pivot[j] ?? 0) / f;
    for (const [i, row] of a.entries()) {
      const g = row[c] ?? 0;
      if (i === r || Math.abs(g) < 1e-9) continue;
      for (let j = 0; j < width; j++)
        row[j] = (row[j] ?? 0) - g * (pivot[j] ?? 0);
    }
    r++;
  }
  return a.slice(0, r);
}

/**
 * Every region derivable from `fam`, as a bit mask over atoms: a 0/1
 * vector in the row space has its values on the pivot columns as its
 * coefficients, so trying every 0/1 choice of them finds all.
 */
function derivable(n: number, fam: readonly number[]): number[] {
  const basis = echelon(rows(n, fam));
  const out: number[] = [];
  for (let choice = 0; choice < 1 << basis.length; choice++) {
    let region = 0;
    let ok = true;
    for (let p = 0; p < 1 << n && ok; p++) {
      let v = 0;
      basis.forEach((row, i) => {
        if ((choice >> i) & 1) v += row[p] ?? 0;
      });
      if (Math.abs(v - 1) < 1e-6) region |= 1 << p;
      else if (Math.abs(v) > 1e-6) ok = false;
    }
    if (ok) out.push(region);
  }
  return out;
}

/** Every union-closed subfamily of `fam`; with the empty set if it is in. */
function closedFamilies(fam: readonly number[]): number[][] {
  const known = new Set(fam);
  const others = [...known].filter((s) => s !== 0).sort((a, b) => a - b);
  const start = known.has(0) ? [0] : [];
  const out: number[][] = [];
  const walk = (i: number, cur: Set<number>) => {
    if (i === others.length) {
      out.push([...cur]);
      return;
    }
    walk(i + 1, cur);
    const t = others[i] ?? 0;
    if (cur.has(t)) return;
    const grown = new Set(cur);
    grown.add(t);
    for (const x of cur) grown.add(x | t);
    if ([...grown].every((s) => known.has(s))) walk(i + 1, grown);
  };
  walk(0, new Set(start));
  return out;
}

/** The blocks of every union-closed subfamily: its sets minus larger ones. */
function blocks(n: number, fam: readonly number[]): Set<number> {
  const out = new Set<number>();
  for (const g of closedFamilies(fam)) {
    const cls = new Map<number, number>();
    for (let p = 0; p < 1 << n; p++) {
      let top = -1;
      for (const s of g) if ((p & s) === s) top = top < 0 ? s : top | s;
      if (top >= 0) cls.set(top, (cls.get(top) ?? 0) | (1 << p));
    }
    for (const b of cls.values()) out.add(b);
  }
  return out;
}

/** Regions that are disjoint unions of blocks. */
function blockUnions(n: number, fam: readonly number[]): Set<number> {
  const reach = new Set<number>([0]);
  for (const b of blocks(n, fam))
    for (const r of [...reach]) if ((r & b) === 0) reach.add(r | b);
  return reach;
}

/** The regions not made of blocks: what the block rule cannot see. */
function residual(n: number, fam: readonly number[]): number[] {
  const unions = blockUnions(n, fam);
  const full = (1 << (1 << n)) - 1;
  return derivable(n, fam).filter(
    (r) => r !== 0 && r !== full && !unions.has(r),
  );
}

/** Rule 2 holds: shared goals of two known sets are a known set. */
const meetHolds = (fam: readonly number[]) =>
  fam.every((x) => fam.every((y) => (x & y) === 0 || fam.includes(x & y)));

/** Rule 3 holds: goals can be removed one by one where sets nest. */
function acyclic(fam: readonly number[]): boolean {
  let edges = fam.filter((s) => s !== 0);
  let left = edges.reduce((m, s) => m | s, 0);
  while (left !== 0) {
    let v = 1;
    for (; v <= left; v <<= 1) {
      if ((left & v) === 0) continue;
      const hold = edges.filter((e) => e & v).sort((a, b) => ones(a) - ones(b));
      if (
        hold.every(
          (e, i) => i === 0 || ((hold[i - 1] ?? 0) & e) === hold[i - 1],
        )
      )
        break;
    }
    if (v > left) return false;
    left &= ~v;
    edges = edges.map((e) => e & ~v).filter((e) => e !== 0);
  }
  return true;
}

/** A known set holds two known sets of 2+ goals whose union is unknown. */
const joinGap = (fam: readonly number[]) =>
  fam.some((x) =>
    fam.some(
      (y) =>
        ones(x) > 1 &&
        ones(y) > 1 &&
        !fam.includes(x | y) &&
        fam.some((z) => ((x | y) & z) === (x | y)),
    ),
  );

/**
 * Every family of known sets of n goals that holds ∅, and all one-goal
 * sets unless `singles` is false.
 */
function* families(n: number, singles = true): Generator<number[]> {
  const multi = Array.from({ length: 1 << n }, (_, s) => s).filter(
    (s) => ones(s) > 1,
  );
  const one = Array.from({ length: n }, (_, i) => 1 << i);
  for (let sm = singles ? (1 << n) - 1 : 0; sm < 1 << n; sm++)
    for (let mm = 0; mm < 1 << multi.length; mm++)
      yield [
        0,
        ...one.filter((_, i) => (sm >> i) & 1),
        ...multi.filter((_, i) => (mm >> i) & 1),
      ];
}

describe('regions: what a family of known sets lets a reader derive', () => {
  it('finds the regions of the issue: the day total and a three-way overlap', () => {
    const a = 1;
    const b = 2;
    const c = 4;
    // V - a - b + ab: nobody's pattern holds a or b.
    expect(derivable(3, [0, a, b, a | b])).toContain((1 << 0) | (1 << c));
    // a - ab - ac + abc: the pattern {a} alone.
    expect(derivable(3, [0, a, a | b, a | c, a | b | c])).toContain(1 << a);
  });

  it('three goals: every family that passes rules 2 and 3 is made of blocks', () => {
    for (const fam of families(3, false)) {
      if (!meetHolds(fam) || !acyclic(fam)) continue;
      expect(residual(3, fam), fam.map(name).join(' ')).toEqual([]);
    }
  });

  it('four goals: only three pairs on a path inside a known four-goal set remain', () => {
    const remain: string[] = [];
    for (const fam of families(4)) {
      if (!meetHolds(fam) || !acyclic(fam)) continue;
      if (residual(4, fam).length === 0) continue;
      // Decision 0020: a residual needs a join gap.
      expect(joinGap(fam), fam.map(name).join(' ')).toBe(true);
      remain.push(
        fam
          .filter((s) => ones(s) > 1)
          .map(name)
          .join(' '),
      );
    }
    expect(remain).toHaveLength(12);
    for (const f of remain) {
      const sets = f.split(' ');
      expect(sets).toContain('abcd');
      const pairs = sets.filter((s) => s.length === 2);
      expect(pairs).toHaveLength(3);
      expect(sets).toHaveLength(4);
      // The pairs join four goals in a path: two goals in one pair only.
      const degree = (g: string) => pairs.filter((p) => p.includes(g)).length;
      expect(['a', 'b', 'c', 'd'].map(degree).sort()).toEqual([1, 1, 2, 2]);
    }
  });
});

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

describe('regions: brute force over people and funnels', () => {
  const K = 3;
  const N = 4;
  const seen = { regions: 0, small: 0, residual: 0, hidden: 0 };

  it.each(Array.from({ length: 1000 }, (_, i) => i + 1))(
    'seed %i: no derivable region is between 1 and k - 1',
    (seed) => {
      const next = rng(seed);
      // People per atom: few, so small regions are common.
      const people = Array.from({ length: 1 << N }, () =>
        next() < 0.45 ? 0 : Math.floor(next() * 6),
      );
      const count = (s: number) =>
        people.reduce((sum, m, p) => ((p & s) === s ? sum + m : sum), 0);
      const funnels: number[][] = [];
      for (let f = 0, nf = 1 + Math.floor(next() * 4); f < nf; f++) {
        const order = [0, 1, 2, 3].sort(() => next() - 0.5);
        funnels.push(order.slice(0, 2 + Math.floor(next() * 3)));
      }
      const hiddenGoal = next() < 0.2 ? Math.floor(next() * N) : -1;
      const sets: GoalSet[] = [{ ids: [], visitors: count(0) }];
      for (let g = 0; g < N; g++)
        sets.push({
          ids: [NAMES[g] ?? ''],
          visitors: count(1 << g),
          ...(g === hiddenGoal ? { hidden: 'below_k' as const } : {}),
        });
      const masks = new Map<string, number>([['', 0]]);
      for (let g = 0; g < N; g++) masks.set(NAMES[g] ?? '', 1 << g);
      for (const f of funnels)
        f.forEach((_, i) => {
          const m = f.slice(0, i + 1).reduce((acc, g) => acc | (1 << g), 0);
          const ids = f.slice(0, i + 1).map((g) => NAMES[g] ?? '');
          masks.set(setKey(ids), m);
          sets.push({ ids, visitors: count(m) });
        });

      const out = suppressSets(sets, K);
      seen.hidden += [...out.keys()].filter((k) => k.includes('\u0000')).length;
      const known = [...masks]
        .filter(([key]) => !out.has(key))
        .map(([, m]) => m);
      const fixed = known.filter((m) => ones(m) <= 1 || count(m) === 0);
      const sizeOf = (r: number) =>
        people.reduce((s, m, p) => ((r >> p) & 1 ? s + m : s), 0);
      // What cannot be hidden already tells: the day total, the goals' own
      // cells and the steps nobody reached.
      const told = derivable(N, fixed);
      const unions = blockUnions(N, known);
      for (const r of derivable(N, known)) {
        seen.regions++;
        const size = sizeOf(r);
        if (size === 0 || size >= K) continue;
        seen.small++;
        // The small part of r is a region that is told anyway; the rest of
        // r is empty.
        if (told.some((f) => (f & ~r) === 0 && sizeOf(f) === size)) continue;
        // Otherwise only decision 0020's known limit: not made of blocks,
        // with a join gap.
        seen.residual++;
        expect(unions.has(r), `seed ${String(seed)}`).toBe(false);
        expect(joinGap(known), `seed ${String(seed)}`).toBe(true);
      }
    },
  );

  it('met small regions and hidden sets, so the checks were not empty', () => {
    expect(seen.small).toBeGreaterThan(100);
    expect(seen.hidden).toBeGreaterThan(100);
    expect(seen.residual).toBeLessThan(seen.small / 10);
  });
});
