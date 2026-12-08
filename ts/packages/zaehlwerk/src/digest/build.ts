import type { Answer, Question, Refusal } from '../query/types.js';
import { render } from './render.js';
import type {
  Digest,
  DigestFigure,
  DigestLocale,
  DigestRow,
  DigestWeek,
} from './types.js';

/** The actor the access log names for the digest's questions. */
export const DIGEST_ACTOR = 'digest';
const TOP = 5;

type Ask = (actor: string, question: Question) => Promise<Answer | Refusal>;

const isRefusal = (a: Answer | Refusal): a is Refusal => 'error' in a;

const sameCell = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([k, v]) => b[k] === v);

/** The figure of one cell: a value, `suppressed`, or (under `hide`) `hidden`. */
function figure(
  answer: Answer,
  row: Answer['rows'][number] | undefined,
  metric: string,
  cell: Record<string, string>,
): DigestFigure {
  if (row === undefined)
    return answer.suppressed_rows === 'hide'
      ? { state: 'hidden' }
      : { state: 'value', value: 0 };
  const value = row[metric];
  if (typeof value === 'number') {
    const partial = answer.partial.some((p) => sameCell(p.cell, cell));
    return partial
      ? { state: 'value', value, partial: true }
      : { state: 'value', value };
  }
  const hit = answer.suppressed.find((s) => sameCell(s.cell, cell));
  return { state: 'suppressed', reason: hit?.reason ?? 'below_k' };
}

async function total(
  ask: Ask,
  metric: 'events' | 'visitor_days',
  week: DigestWeek,
  filters?: Record<string, string[]>,
): Promise<{ figure: DigestFigure; k?: number }> {
  const answer = await ask(DIGEST_ACTOR, {
    metrics: [metric],
    period: { from: week.from, to: week.to },
    ...(filters === undefined ? {} : { filters }),
  });
  if (isRefusal(answer)) return { figure: { state: 'refused' } };
  return {
    figure: figure(answer, answer.rows[0], metric, {}),
    k: answer.k,
  };
}

async function top(
  ask: Ask,
  dimension: 'route' | 'name',
  week: DigestWeek,
  filters?: Record<string, string[]>,
): Promise<{ rows: DigestRow[] | 'refused'; k?: number }> {
  const answer = await ask(DIGEST_ACTOR, {
    metrics: ['events'],
    dimensions: [dimension],
    period: { from: week.from, to: week.to },
    ...(filters === undefined ? {} : { filters }),
  });
  if (isRefusal(answer)) return { rows: 'refused' };
  const rows = answer.rows.map((row) => {
    const name = String(row[dimension] ?? '');
    return {
      name,
      figure: figure(answer, row, 'events', { [dimension]: name }),
    };
  });
  const value = (r: DigestRow) =>
    r.figure.state === 'value' ? r.figure.value : -1;
  rows.sort((a, b) => value(b) - value(a) || (a.name < b.name ? -1 : 1));
  return { rows: rows.slice(0, TOP), k: answer.k };
}

/**
 * Builds the digest of `week`. Every number is the answer to a question to
 * `ask` under the actor `digest`; nothing is read from the tables.
 */
export async function buildDigest(
  ask: Ask,
  week: DigestWeek,
  locale: DigestLocale,
): Promise<Digest> {
  const views = await total(ask, 'events', week, { kind: ['view'] });
  const events = await total(ask, 'events', week, { kind: ['event'] });
  const people = await total(ask, 'visitor_days', week);
  // `route` stands for `kind` = `view`, so the pages need no kind filter.
  const pages = await top(ask, 'route', week);
  const names = await top(ask, 'name', week, { kind: ['event'] });
  const k = views.k ?? events.k ?? people.k ?? pages.k ?? names.k ?? 0;
  const figures: Digest['figures'] = {
    views: views.figure,
    events: events.figure,
    visitor_days: people.figure,
    pages: pages.rows,
    event_names: names.rows,
  };
  return { ...week, locale, k, figures, ...render(week, locale, k, figures) };
}
