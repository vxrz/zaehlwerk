/** Shapes of the HTTP API (spec "Query layer and API"). */

export type Metric = 'events' | 'visitors' | 'visitor_days';
export type Granularity = 'day' | 'hour';

export interface Meta {
  profile: string;
  app: string;
  metrics: Metric[];
  dimensions: string[];
  granularities: Granularity[];
  k: number;
  max_period_days: number;
  retention: {
    raw_days: number;
    rollup_hour_months: number | null;
    rollup_day_months: number;
  };
  last_day_close: string | null;
  day_close_overdue: boolean;
  /**
   * How far the current day is read now (ISO time, decision 0013): its
   * numbers cover the events before this instant.
   */
  today_through: string;
  rights: { view: boolean; admin: boolean; audit: boolean };
  access_log: boolean;
  access_log_exportable: boolean;
  collector: boolean;
  collector_rejected: number;
  routes: string[];
  events: string[];
}

/** A question as the client sends it; the period is inclusive UTC days. */
export interface StatsQuestion {
  metrics: Metric[];
  /** At most two. */
  dimensions?: string[];
  /** One value per dimension. */
  filters?: Record<string, string>;
  period: { from: string; to: string };
  granularity?: Granularity;
}

/**
 * `below_k` and `complementary` withhold every metric of a row;
 * `partial_day` only the visitor metrics of a row that counts the day so
 * far, whose `events` are shown (decision 0013).
 */
export type SuppressionReason = 'below_k' | 'complementary' | 'partial_day';

/**
 * What the profile does with rows below k (decision 0007). With `hide` a
 * suppressed row is left out, so a missing row or bucket means "none, or
 * fewer than k", never 0.
 */
export type SuppressedRows = 'show' | 'hide';

export interface StatsAnswer {
  profile: string;
  /** Absent in answers of an older server: read as `show`. */
  suppressed_rows?: SuppressedRows;
  k: number;
  rows: Record<string, string | number | null>[];
  suppressed: { cell: Record<string, string>; reason: SuppressionReason }[];
  partial: { cell: Record<string, string> }[];
  /**
   * Present when the period reaches `day`, the day still being counted: its
   * numbers cover the events before `through` (ISO time) and still grow,
   * and its rows show `events` only. Under `hide` no `suppressed` entry
   * says so; the row has `null` visitors.
   */
  partial_day?: { day: string; through: string };
}

/** Whether an answer leaves out rows below k. */
export const leavesOut = (answer: StatsAnswer): boolean =>
  answer.suppressed_rows === 'hide';

/**
 * What an entry records: answered, the refusal code, or `unavailable` (let
 * through, but not answered now).
 */
export type AccessOutcome =
  'answered' | 'unavailable' | 'not_allowed_by_profile' | 'invalid_question';

export interface AccessLogParams {
  limit?: number;
  /** An entry id: the `next` of the previous page. */
  before?: string;
  /** Exact match on the actor. */
  actor?: string;
  /** Exact match on the outcome. */
  outcome?: AccessOutcome;
}

export interface AccessLogEntry {
  at: string;
  actor: string;
  action: string;
  question: string;
  /** `null` for entries written before the column existed. */
  outcome?: AccessOutcome | null;
}

export interface AccessLogPage {
  entries: AccessLogEntry[];
  /** The id to pass as `before` for the next page, or `null`. */
  next: string | null;
}
