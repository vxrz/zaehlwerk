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

export type SuppressionReason = 'below_k' | 'complementary';

export interface StatsAnswer {
  profile: string;
  k: number;
  rows: Record<string, string | number | null>[];
  suppressed: { cell: Record<string, string>; reason: SuppressionReason }[];
  partial: { cell: Record<string, string> }[];
}

export interface AccessLogParams {
  limit?: number;
  /** An entry id: the `next` of the previous page. */
  before?: string;
}

export interface AccessLogEntry {
  at: string;
  actor: string;
  action: string;
  question: string;
  /** Present once the server reports the outcome (#48). */
  outcome?: string;
}

export interface AccessLogPage {
  entries: AccessLogEntry[];
  /** The id to pass as `before` for the next page, or `null`. */
  next: string | null;
}
