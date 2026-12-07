import type { SuppressionReason } from './types.js';

export interface Cell {
  /** The values of the question's dimensions, in question order. */
  values: readonly string[];
  /** Distinct visitors (the k check); `null` when not known. */
  visitors: number | null;
  events: number;
}

/** Compares two strings by their UTF-8 bytes (spec "Day-cells"). */
export function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** Compares value lists member by member in byte order; a prefix sorts first. */
export function compareMembers(
  a: readonly string[],
  b: readonly string[],
): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const c = compareBytes(a[i] ?? '', b[i] ?? '');
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

function smaller(a: Cell, b: Cell): boolean {
  const va = a.visitors ?? 0;
  const vb = b.visitors ?? 0;
  if (va !== vb) return va < vb;
  if (a.events !== b.events) return a.events < b.events;
  return compareMembers(a.values, b.values) < 0;
}

/**
 * All cells together and, with two or more dimensions, every line along
 * one dimension: the cells that share the values of all the others (with
 * two dimensions, each row and each column).
 */
function lines(cells: readonly Cell[]): number[][] {
  const out = [cells.map((_, i) => i)];
  const width = cells[0]?.values.length ?? 0;
  if (width < 2) return out;
  for (let d = 0; d < width; d++) {
    const byRest = new Map<string, number[]>();
    cells.forEach((c, i) => {
      const key = c.values.filter((_, j) => j !== d).join('\u0000');
      byRest.set(key, [...(byRest.get(key) ?? []), i]);
    });
    out.push(...byRest.values());
  }
  return out;
}

/**
 * Suppresses the cells of one bucket (spec "Day-cells"): cells with fewer
 * than k visitors (unless `initial` already decides them), then, in every
 * line holding exactly one suppressed cell, the smallest other cell, until
 * no such line is left. `extra` adds lines of cell indexes (module lines,
 * spec "Day-cells"). `exempt` holds the cells with no person behind them:
 * never below k, and picked as the other cell only when a line has no
 * other one. Returns the reason per suppressed cell index.
 */
export function suppress(
  cells: readonly Cell[],
  k: number,
  initial?: ReadonlyMap<number, SuppressionReason>,
  extra: readonly (readonly number[])[] = [],
  exempt: ReadonlySet<number> = new Set(),
): Map<number, SuppressionReason> {
  const hidden = new Map<number, SuppressionReason>(initial ?? []);
  if (initial === undefined && k > 1) {
    cells.forEach((c, i) => {
      if (!exempt.has(i) && (c.visitors ?? 0) < k) hidden.set(i, 'below_k');
    });
  }
  // A cell with a person behind it goes first; then the smallest.
  const before = (i: number, j: number): boolean => {
    const a = cells[i];
    const b = cells[j];
    if (a === undefined || b === undefined) return false;
    if (exempt.has(i) !== exempt.has(j)) return exempt.has(j);
    return smaller(a, b);
  };
  if (hidden.size === 0) return hidden;
  const all: (readonly number[])[] = [...lines(cells), ...extra];
  for (let changed = true; changed;) {
    changed = false;
    for (const line of all) {
      if (line.length < 2) continue;
      if (line.filter((i) => hidden.has(i)).length !== 1) continue;
      let pick: number | undefined;
      for (const i of line) {
        if (hidden.has(i) || cells[i] === undefined) continue;
        if (pick === undefined || before(i, pick)) pick = i;
      }
      if (pick !== undefined) {
        hidden.set(pick, 'complementary');
        changed = true;
      }
    }
  }
  return hidden;
}
