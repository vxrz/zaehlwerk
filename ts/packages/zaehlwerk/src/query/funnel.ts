import { createHash } from 'node:crypto';
import type { DayGroup, DayRollupRow } from '../store/jobs-storage.js';
import type { SuppressionReason } from './types.js';

/**
 * A goal (spec "Goals and funnels", decision 0015): an event name,
 * optionally with one allow-listed prop key and value, or a route.
 */
export type Goal =
  { event: string; prop?: Record<string, string> } | { route: string };

/** A configured funnel with its goals resolved, as day close needs it. */
export interface FunnelDef {
  id: string;
  /** Goal ids, in order. */
  steps: string[];
  goals: Goal[];
  /** Key of the steps' goal definitions, stored with every step row. */
  def: string;
}

/** The grouping that holds funnel steps in `rollup_day`. */
export const FUNNEL_GROUPING = 'funnel';

/** A goal as canonical JSON: keys sorted, no white space. */
function goalJson(g: Goal): string {
  if ('route' in g) return JSON.stringify({ route: g.route });
  const prop = g.prop === undefined ? undefined : Object.entries(g.prop)[0];
  return prop === undefined
    ? JSON.stringify({ event: g.event })
    : `{"event":${JSON.stringify(g.event)},"prop":{${JSON.stringify(prop[0])}:${JSON.stringify(prop[1])}}}`;
}

/**
 * The first 16 hex characters of the SHA-256 of the canonical JSON of the
 * list of the steps' goal definitions.
 */
export function definitionKey(goals: readonly Goal[]): string {
  return createHash('sha256')
    .update(`[${goals.map(goalJson).join(',')}]`)
    .digest('hex')
    .slice(0, 16);
}

/** Resolves configured funnels against their goals. */
export function funnelDefs(
  goals: Record<string, Goal>,
  funnels: Record<string, readonly string[]>,
): FunnelDef[] {
  return Object.keys(funnels)
    .sort()
    .map((id) => {
      const steps = [...(funnels[id] ?? [])];
      const defs = steps.map((s) => goals[s] as Goal);
      return { id, steps, goals: defs, def: definitionKey(defs) };
    });
}

/** The `props` value of one stored step row. */
export function stepProps(def: string, step: number): string {
  return JSON.stringify({ def, step: String(step) });
}

/**
 * The filters of the question a goal stands for: `kind` = `event` and
 * `name` (and `prop.<key>`), or `route`.
 */
export function goalFilters(g: Goal): Record<string, string[]> {
  if ('route' in g) return { route: [g.route] };
  const out: Record<string, string[]> = { kind: ['event'], name: [g.event] };
  for (const [key, value] of Object.entries(g.prop ?? {}))
    out[`prop.${key}`] = [value];
  return out;
}

/** A prop value as a dimension value: strings as they are, others as JSON. */
function propValue(v: unknown): string {
  if (v === null || v === undefined) return '';
  return typeof v === 'string' ? v : JSON.stringify(v);
}

function matches(g: Goal, group: DayGroup, props: () => unknown): boolean {
  if ('route' in g) return group.kind === 'view' && group.name === g.route;
  if (group.kind !== 'event' || group.name !== g.event) return false;
  for (const [key, value] of Object.entries(g.prop ?? {})) {
    const obj = props();
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj))
      return false;
    if (!Object.hasOwn(obj, key)) return false;
    if (propValue((obj as Record<string, unknown>)[key]) !== value)
      return false;
  }
  return true;
}

/**
 * The step rows of one day: per app and funnel, step `i` counts the
 * distinct visitors who reached steps 1 to `i` that day, whatever the
 * order of their events. Events without a visitor count for no step, and
 * only steps with at least one visitor get a row.
 */
export function buildFunnelRows(
  groups: readonly DayGroup[],
  funnels: readonly FunnelDef[],
): DayRollupRow[] {
  const out: DayRollupRow[] = [];
  if (funnels.length === 0) return out;
  const parsed = groups.map((g) => {
    let cache: unknown;
    let done = false;
    return () => {
      if (!done) {
        done = true;
        try {
          cache = g.props === '' ? undefined : JSON.parse(g.props);
        } catch {
          cache = undefined;
        }
      }
      return cache;
    };
  });
  for (const f of funnels) {
    // app -> visitor -> steps reached (as a bit set)
    const reached = new Map<string, Map<string, number>>();
    groups.forEach((g, gi) => {
      if (g.visitor === null) return;
      const props = parsed[gi] ?? (() => undefined);
      let bits = 0;
      f.goals.forEach((goal, i) => {
        if (matches(goal, g, props)) bits |= 1 << i;
      });
      if (bits === 0) return;
      const perApp = reached.get(g.app) ?? new Map<string, number>();
      reached.set(g.app, perApp);
      perApp.set(g.visitor, (perApp.get(g.visitor) ?? 0) | bits);
    });
    for (const [app, visitors] of reached) {
      const counts = f.steps.map(() => 0);
      for (const bits of visitors.values())
        for (let i = 0; i < counts.length && bits & (1 << i); i++)
          counts[i] = (counts[i] ?? 0) + 1;
      counts.forEach((visitors, i) => {
        if (visitors === 0) return;
        out.push({
          app,
          grouping: FUNNEL_GROUPING,
          kind: '',
          name: f.id,
          props: stepProps(f.def, i + 1),
          referrer_host: '',
          country: '',
          device: '',
          events: 0,
          visitors,
        });
      });
    }
  }
  return out;
}

/** One set of people on one day, named by the goal ids they all reached. */
export interface GoalSet {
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

const isStrictSubset = (a: readonly string[], b: readonly string[]) =>
  a.length < b.length && a.every((id) => b.includes(id));

/**
 * Suppression of every goal set of one day, across all funnels and goals
 * (spec "Goals and funnels"). A one-goal set is a goal's own day-cell and
 * keeps its state. A set of two or more goals is suppressed below k
 * (`below_k`), and as `complementary` when a shown strict subset differs
 * from it by 1 to k − 1 people. Sets are decided in canonical order
 * (fewer ids first, then by ids) and each depends only on smaller sets, so
 * the result does not depend on the order of funnels or steps; the loop
 * runs until nothing changes. Returns the reason per suppressed set key.
 */
export function suppressSets(
  sets: readonly GoalSet[],
  k: number,
): Map<string, SuppressionReason> {
  const byKey = new Map<string, GoalSet>();
  for (const s of sets) {
    const key = setKey(s.ids);
    const seen = byKey.get(key);
    const ids = key.split('\u0000');
    // One set has one count; if two ever differed, neither is shown.
    if (seen === undefined) byKey.set(key, { ...s, ids });
    else if (seen.visitors !== s.visitors || s.hidden !== undefined)
      byKey.set(key, { ...seen, hidden: s.hidden ?? 'complementary' });
  }
  const all = [...byKey.entries()].sort(([, a], [, b]) =>
    canonical(a.ids, b.ids),
  );
  const out = new Map<string, SuppressionReason>();
  for (const [key, s] of all) {
    if (s.hidden !== undefined) out.set(key, s.hidden);
    else if (s.ids.length > 1 && s.visitors < k) out.set(key, 'below_k');
  }
  const small = (d: number) => d > 0 && d < k;
  for (let changed = true; changed;) {
    changed = false;
    for (const [key, s] of all) {
      if (s.ids.length < 2 || out.has(key)) continue;
      const exposed = all.some(
        ([sub, a]) =>
          !out.has(sub) &&
          isStrictSubset(a.ids, s.ids) &&
          small(a.visitors - s.visitors),
      );
      if (exposed) {
        out.set(key, 'complementary');
        changed = true;
      }
    }
  }
  return out;
}

/** `a / b` rounded to four decimal places, half up; null when `b` is 0. */
export function ratio(a: number, b: number): number | null {
  if (b === 0) return null;
  return Math.round((10000 * a) / b) / 10000;
}
