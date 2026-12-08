import type { StatsAnswer } from './types.js';

const VISITOR_METRICS: readonly string[] = ['visitors', 'visitor_days'];

/**
 * Whether a `null` number is withheld because its row counts the day so
 * far (decision 0013), and not because the row is below k: the answer
 * reaches the day still being counted, `metric` counts people, and the
 * cell is a total or a breakdown row over the period (no `bucket`), or the
 * day's own bucket. Hour buckets answer `events` only and other days'
 * buckets keep their visitors, so neither is withheld for this reason.
 *
 * Under `show` the answer lists such a row as `partial_day`; under `hide`
 * it lists nothing, and a row that is still there with `null` visitors can
 * only be this case, since every row below k is left out. A caller uses
 * this where no `suppressed` entry names the reason.
 */
export function withheldForDay(
  answer: StatsAnswer,
  metric: string,
  bucket?: string,
): boolean {
  const day = answer.partial_day?.day;
  if (day === undefined || !VISITOR_METRICS.includes(metric)) return false;
  return bucket === undefined || bucket.slice(0, 10) === day;
}
