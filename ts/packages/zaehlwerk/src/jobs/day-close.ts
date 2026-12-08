import type { Profile } from '../profiles.js';
import { buildEntryRows } from '../query/entry.js';
import { buildFunnelRows } from '../query/funnel.js';
import type { FunnelDef } from '../query/funnel.js';
import { isModuleMember, moduleMember, moduleOf } from '../query/module.js';
import { MAX_GROUPED } from '../query/plan.js';
import type { Member } from '../query/plan.js';
import { compareBytes } from '../query/suppress.js';
import type { Store } from '../store/index.js';
import type {
  DayGroup,
  DayPurge,
  DayRollupRow,
  ViewGroup,
} from '../store/jobs-storage.js';
import { META_DAY_CLOSE_LAST, ROLLUP_GRACE_MS } from './keys.js';

const DAY_MS = 86_400_000;

export interface DayCloseOptions {
  /** Current time, integer ms UTC. */
  now: number;
  profile: Profile;
  /**
   * The props allow-list (event name to keys), as given to ingestion and
   * the query layer. Every allow-listed key gets its groupings, also on
   * days where no event carries it; keys found in the day's events are
   * added.
   */
  props?: Record<string, readonly string[]>;
  /** Route segments that form a module; default 1 (decision 0008). */
  modules?: { depth: number };
  /** Configured funnels, whose steps day close counts (decision 0015). */
  funnels?: readonly FunnelDef[];
  /** Count entry pages and single-page visitors (decision 0016). */
  entryPages?: boolean;
}

export interface DayCloseReport {
  /** Days closed by this run that had events. */
  days: number;
  /** First and last day closed by this run, or null. */
  from: string | null;
  to: string | null;
}

const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayStart = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** What day close removes besides the salt, as the profile says. */
export function purgeOf(profile: Profile): DayPurge {
  if (profile.raw_retention === 'day_close') return 'events';
  if (profile.visitor.hash_kept === 'until_day_close') return 'hashes';
  return 'none';
}

/** Every grouping of up to four members, each sorted in byte order. */
export function groupings(members: readonly Member[]): Member[][] {
  const sorted = [...new Set(members)].sort(compareBytes);
  const out: Member[][] = [];
  const walk = (start: number, acc: Member[]) => {
    out.push(acc);
    if (acc.length === MAX_GROUPED) return;
    for (let i = start; i < sorted.length; i++)
      walk(i + 1, [...acc, sorted[i] as Member]);
  };
  walk(0, []);
  return out;
}

/** A prop value as a dimension value: strings as they are, others as JSON. */
function propValue(v: unknown): string {
  if (v === null || v === undefined) return '';
  return typeof v === 'string' ? v : JSON.stringify(v);
}

function parseProps(props: string): Record<string, unknown> {
  if (props === '') return {};
  const v: unknown = JSON.parse(props);
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function valueOf(
  g: DayGroup,
  m: Member,
  props: Record<string, unknown>,
  depth: number,
) {
  if (isModuleMember(m)) return moduleOf(g.name, depth);
  if (m.startsWith('prop.'))
    return Object.hasOwn(props, m.slice(5)) ? propValue(props[m.slice(5)]) : '';
  return g[m as 'country' | 'device' | 'kind' | 'name' | 'referrer_host'];
}

interface Cell {
  row: DayRollupRow;
  visitors: Set<string>;
}

/**
 * The `rollup_day` rows of one day, per the grouping contract in
 * `spec/schema/README.md`: columns outside the grouping hold `''`, prop
 * members are stored in `props` as canonical JSON of their dimension
 * values (a value that is not a string as its JSON text, an absent or
 * empty value left out), visitors are exact distinct counts. Groupings
 * with `module.<depth>` hold views only, always with `kind` and never with
 * `name`, and store the module in the `name` column (decision 0008).
 */
export function buildDayRows(
  groups: readonly DayGroup[],
  base: readonly Member[],
  extraPropKeys: ReadonlySet<string>,
  hashed: boolean,
  moduleDepth = 1,
): DayRollupRow[] {
  const parsed = groups.map((g) => parseProps(g.props));
  const keys = new Set(extraPropKeys);
  for (const p of parsed) for (const k of Object.keys(p)) keys.add(k);
  const all = groupings([
    ...base,
    ...[...keys].map((k) => `prop.${k}` as Member),
  ]).filter(
    (ms) =>
      !ms.some(isModuleMember) || (ms.includes('kind') && !ms.includes('name')),
  );
  const cells = new Map<string, Cell>();
  groups.forEach((g, i) => {
    const props = parsed[i] ?? {};
    for (const members of all) {
      if (members.some(isModuleMember) && g.kind !== 'view') continue;
      const grouping = members.join(',');
      const row: DayRollupRow = {
        app: g.app,
        grouping,
        kind: '',
        name: '',
        props: '',
        referrer_host: '',
        country: '',
        device: '',
        events: 0,
        visitors: null,
      };
      const propOut: Record<string, string> = {};
      for (const m of members) {
        const v = valueOf(g, m, props, moduleDepth);
        if (m.startsWith('prop.')) {
          if (v !== '') propOut[m.slice(5)] = v;
        } else if (isModuleMember(m)) row.name = v;
        else row[m as 'country'] = v;
      }
      // Members are sorted, so prop keys are already in canonical order.
      if (Object.keys(propOut).length > 0) row.props = JSON.stringify(propOut);
      const key = JSON.stringify([
        row.app,
        grouping,
        row.kind,
        row.name,
        row.props,
        row.referrer_host,
        row.country,
        row.device,
      ]);
      let cell = cells.get(key);
      if (cell === undefined) {
        cell = { row, visitors: new Set() };
        cells.set(key, cell);
      }
      cell.row.events += g.events;
      if (g.visitor !== null) cell.visitors.add(g.visitor);
    }
  });
  // Sorted, so concurrent writers take row locks in the same order.
  return [...cells.entries()]
    .sort(([a], [b]) => compareBytes(a, b))
    .map(([, c]) => ({ ...c.row, visitors: hashed ? c.visitors.size : null }));
}

/** A row's primary-key columns, as one comparable string. */
const rowKey = (r: DayRollupRow) =>
  JSON.stringify([
    r.app,
    r.grouping,
    r.kind,
    r.name,
    r.props,
    r.referrer_host,
    r.country,
    r.device,
  ]);

/** The base members the profile allows, before prop keys. */
function baseMembers(profile: Profile, moduleDepth: number): Member[] {
  const m: Member[] = ['device', 'kind', moduleMember(moduleDepth), 'name'];
  if (profile.referrer_host) m.push('referrer_host');
  if (profile.country.allowed) m.push('country');
  return m;
}

/**
 * Closes every day that has ended (plus the grace period) and is not
 * closed yet: writes `rollup_day` for every grouping the profile allows,
 * deletes the day's salt and purges raw events or visitor hashes where the
 * profile says so, all in one transaction per day. Idempotent and safe to
 * run concurrently: a day is claimed by moving the meta marker
 * `job/day_close/last` forward, and a closed day is never recomputed, as
 * its raw events may be gone. Each run also deletes salts and purges raw
 * data that arrived late for days already closed; such events are not
 * counted.
 */
export async function dayClose(
  store: Store,
  opts: DayCloseOptions,
): Promise<DayCloseReport> {
  const { now, profile } = opts;
  if (!Number.isSafeInteger(now)) {
    throw new TypeError(
      'dayClose: now must be an integer millisecond timestamp',
    );
  }
  const jobs = store.jobs;
  const purge = purgeOf(profile);
  const depth = opts.modules?.depth ?? 1;
  const base = baseMembers(profile, depth);
  const propKeys = new Set(Object.values(opts.props ?? {}).flat());
  const hashed = profile.visitor.identity.length > 0;
  // Configuration refuses funnels where no visitor hash is kept.
  // Configuration also refuses entry pages there, and under day resolution.
  const funnels = opts.funnels ?? [];
  const entryPages = opts.entryPages === true;
  const build = (groups: DayGroup[], views: ViewGroup[]) => {
    const rows = buildDayRows(groups, base, propKeys, hashed, depth);
    if (funnels.length === 0 && !entryPages) return rows;
    // Funnel steps and entry pages link the day's events by hash, before
    // the hashes go.
    return [
      ...rows,
      ...buildFunnelRows(groups, funnels),
      ...buildEntryRows(views),
    ].sort((a, b) => compareBytes(rowKey(a), rowKey(b)));
  };

  // The last day that is closable: its end plus the grace is not after now.
  const lastClosable = toDay(
    Math.floor((now - ROLLUP_GRACE_MS) / DAY_MS) * DAY_MS - DAY_MS,
  );
  const mark = await jobs.getMeta(META_DAY_CLOSE_LAST);
  const closed = mark === undefined || mark === '' ? undefined : mark;
  let cursor =
    closed === undefined ? Number.MIN_SAFE_INTEGER : dayStart(closed) + DAY_MS;
  const report: DayCloseReport = { days: 0, from: null, to: null };

  for (;;) {
    const ts = await jobs.firstEventAtOrAfter(cursor);
    if (ts === undefined) break;
    const day = toDay(ts);
    if (day > lastClosable) break;
    const rows = await jobs.closeDay(
      day,
      META_DAY_CLOSE_LAST,
      build,
      purge,
      now,
      entryPages,
    );
    if (rows !== null) {
      report.days++;
      report.from ??= day;
      report.to = day;
    }
    cursor = dayStart(day) + DAY_MS;
  }
  // Days without events are closed by having nothing to close.
  await jobs.advanceDay(META_DAY_CLOSE_LAST, lastClosable, now);
  await jobs.purgeThrough(lastClosable, purge);
  return report;
}
