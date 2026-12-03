import type { RollupDims } from '../store/store.js';
import { QueryRefusal, plan } from './plan.js';
import type { Member, Plan } from './plan.js';
import { suppress } from './suppress.js';
import type { Cell } from './suppress.js';
import type {
  AccessEntry,
  Answer,
  CellValues,
  Question,
  Refusal,
  RefusalCode,
  SuppressionReason,
  QueryConfig,
} from './types.js';

const DAY_MS = 86_400_000;
const SEP = '\u0000';

export interface Query {
  /** The profile's k as applied to every answer. */
  readonly k: number;
  /**
   * Answers one question for `actor`. The question is logged and handed to
   * `onAccess` first; if either fails, the error propagates and nothing is
   * answered.
   */
  ask(actor: string, question: Question): Promise<Answer | Refusal>;
}

/** Creates the one query function every consumer goes through. */
export function createQuery(config: QueryConfig): Query {
  const { profile, profileId, app, store } = config;
  const k = config.k ?? profile.k.default;
  if (!Number.isInteger(k) || k < profile.k.min)
    throw new Error(
      `k must be an integer of at least ${String(profile.k.min)} for ${profileId}`,
    );
  const accessLog = config.accessLog ?? profile.access_log.enabled;
  if (!accessLog && profile.access_log.required)
    throw new Error(`${profileId} requires the access log`);
  const rules = {
    profile,
    propKeys: new Set(Object.values(config.props ?? {}).flat()),
    country:
      profile.country.allowed && (config.country ?? profile.country.default),
  };
  const now = config.now ?? Date.now;

  async function record(
    actor: string,
    question: unknown,
    outcome: AccessEntry['outcome'],
  ): Promise<void> {
    const shape = shapeOf(question);
    const entry: AccessEntry = {
      at: now(),
      app,
      actor,
      action: 'stats',
      question: shape,
      outcome,
    };
    if (accessLog)
      await store.insertAccess({
        at: entry.at,
        app,
        actor,
        action: entry.action,
        question: JSON.stringify(shape),
      });
    await config.onAccess?.(entry);
  }

  return {
    k,
    async ask(actor, question) {
      if (typeof actor !== 'string' || actor === '')
        throw new TypeError('actor must be a non-empty string');
      let p: Plan;
      try {
        p = plan(question, rules);
      } catch (e) {
        if (!(e instanceof QueryRefusal)) throw e;
        await record(actor, question, e.code);
        return refusal(e.code, e.message);
      }
      await record(actor, question, 'answered');
      const answer =
        p.granularity === 'hour'
          ? await answerHours(p, k, app, config)
          : await answerDays(p, k, app, config);
      return { profile: profileId, ...answer };
    },
  };
}

function refusal(error: RefusalCode, detail: string): Refusal {
  return { error, detail };
}

/** A JSON-safe copy of the question as asked, or null. */
function shapeOf(question: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(question ?? null)) as unknown;
  } catch {
    return null;
  }
}

type Body = Omit<Answer, 'profile'>;

interface DayCell extends Cell {
  day: string;
  key: string;
}

/** Reads a member's value from a rollup row; `''` when absent. */
function valueOf(
  row: RollupDims,
  member: Member,
  props: () => unknown,
): string {
  if (!member.startsWith('prop.')) return row[member as keyof RollupDims];
  const obj = props();
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return '';
  const key = member.slice('prop.'.length);
  if (!Object.hasOwn(obj, key)) return '';
  const v = (obj as Record<string, unknown>)[key];
  if (v === null || v === undefined) return '';
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/** Matches the plan's filters; returns the question's dimension values. */
function project(row: RollupDims, p: Plan): string[] | undefined {
  let parsed: unknown;
  let done = false;
  const props = () => {
    if (!done) {
      done = true;
      try {
        parsed = row.props === '' ? undefined : JSON.parse(row.props);
      } catch {
        parsed = undefined;
      }
    }
    return parsed;
  };
  for (const [m, v] of Object.entries(p.fixed) as [Member, string][])
    if (valueOf(row, m, props) !== v) return undefined;
  return p.dimensions.map((d) =>
    valueOf(row, d === 'route' ? 'name' : (d as Member), props),
  );
}

function cellOf(p: Plan, values: readonly string[], bucket?: string) {
  const cell: Record<string, string> = {};
  p.dimensions.forEach((d, i) => (cell[d] = values[i] ?? ''));
  if (bucket !== undefined) cell.bucket = bucket;
  return cell;
}

function iso(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

function byBucketThenValues(a: CellValues, b: CellValues, p: Plan): number {
  const ka = [a.bucket ?? '', ...p.dimensions.map((d) => a[d] ?? '')].join(SEP);
  const kb = [b.bucket ?? '', ...p.dimensions.map((d) => b[d] ?? '')].join(SEP);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

function sortBody(body: Body, p: Plan): void {
  body.rows.sort((a, b) => byBucketThenValues(a, b, p));
  body.suppressed.sort((a, b) => byBucketThenValues(a.cell, b.cell, p));
  body.partial.sort((a, b) => byBucketThenValues(a.cell, b.cell, p));
}

/** Day-cells of the plan, with their suppression, per day. */
async function dayCells(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<{ cells: DayCell[]; hidden: Map<DayCell, SuppressionReason> }> {
  const first = p.days[0] ?? '';
  const last = p.days[p.days.length - 1] ?? first;
  const rows = await config.store.readRollupDay(
    app,
    first,
    last,
    p.members.join(','),
  );
  const perDay = new Map<string, DayCell[]>();
  for (const r of rows) {
    const values = project(r, p);
    if (values === undefined) continue;
    const cell: DayCell = {
      day: r.day,
      key: values.join(SEP),
      values,
      visitors: r.visitors,
      events: r.events,
    };
    perDay.set(r.day, [...(perDay.get(r.day) ?? []), cell]);
  }
  const hidden = new Map<DayCell, SuppressionReason>();
  for (const cells of perDay.values())
    for (const [i, reason] of suppress(cells, k)) {
      const c = cells[i];
      if (c !== undefined) hidden.set(c, reason);
    }
  return { cells: [...perDay.values()].flat(), hidden };
}

async function answerDays(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<Body> {
  const { cells, hidden } = await dayCells(p, k, app, config);
  const perDayBucket = p.granularity === 'day';
  const groups = new Map<string, DayCell[]>();
  for (const c of cells) {
    const g = `${perDayBucket ? c.day : ''}${SEP}${c.key}`;
    groups.set(g, [...(groups.get(g) ?? []), c]);
  }
  const body: Body = { k, rows: [], suppressed: [], partial: [] };
  for (const group of groups.values()) {
    const head = group[0];
    if (head === undefined) continue;
    const bucket = perDayBucket ? `${head.day}T00:00:00Z` : undefined;
    const cell = cellOf(p, head.values, bucket);
    const kept = group.filter((c) => !hidden.has(c));
    const row: CellValues = { ...cell };
    if (kept.length === 0) {
      const reason = group.some((c) => hidden.get(c) === 'below_k')
        ? 'below_k'
        : 'complementary';
      body.suppressed.push({ cell, reason });
      for (const m of p.metrics) row[m] = null;
    } else {
      if (kept.length < group.length) body.partial.push({ cell });
      const visitors = kept.reduce((s, c) => s + (c.visitors ?? 0), 0);
      for (const m of p.metrics)
        row[m] =
          m === 'events' ? kept.reduce((s, c) => s + c.events, 0) : visitors;
    }
    body.rows.push(row);
  }
  sortBody(body, p);
  return body;
}

async function answerHours(
  p: Plan,
  k: number,
  app: string,
  config: QueryConfig,
): Promise<Body> {
  const first = Date.parse(`${p.days[0] ?? ''}T00:00:00Z`);
  const end = first + p.days.length * DAY_MS;
  const rows = await config.store.readRollupHour(app, first, end);

  // Sum the hourly rows into hour cells keyed by the question's values.
  const perHour = new Map<number, Map<string, DayCell>>();
  for (const r of rows) {
    const values = project(r, p);
    if (values === undefined) continue;
    const key = values.join(SEP);
    const hour = perHour.get(r.bucket) ?? new Map<string, DayCell>();
    perHour.set(r.bucket, hour);
    const c = hour.get(key);
    if (c === undefined)
      hour.set(key, {
        day: iso(r.bucket).slice(0, 10),
        key,
        values,
        visitors: null,
        events: r.events,
      });
    else c.events += r.events;
  }

  const suppressing = k > 1;
  const dayReason = new Map<string, SuppressionReason | null>();
  if (suppressing) {
    const { cells, hidden } = await dayCells(p, k, app, config);
    for (const c of cells)
      dayReason.set(`${c.day}${SEP}${c.key}`, hidden.get(c) ?? null);
  }

  const body: Body = { k, rows: [], suppressed: [], partial: [] };
  for (const [bucket, hour] of perHour) {
    const cells = [...hour.values()];
    let hidden = new Map<number, SuppressionReason>();
    if (suppressing) {
      const initial = new Map<number, SuppressionReason>();
      cells.forEach((c, i) => {
        // A day-cell that is missing (day not closed yet) counts as empty.
        const reason = dayReason.get(`${c.day}${SEP}${c.key}`);
        if (reason !== null) initial.set(i, reason ?? 'below_k');
      });
      hidden = suppress(cells, k, initial);
    }
    cells.forEach((c, i) => {
      const cell = cellOf(p, c.values, iso(bucket));
      const reason = hidden.get(i);
      if (reason !== undefined) body.suppressed.push({ cell, reason });
      body.rows.push({
        ...cell,
        events: reason === undefined ? c.events : null,
      });
    });
  }
  sortBody(body, p);
  return body;
}
