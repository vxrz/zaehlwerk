import type { NumericProp } from '../ingest/types.js';
import type { Profile, SuppressedRows } from '../profiles.js';
import type { Store } from '../store/store.js';

/** Counts, or the sum or average of a numeric prop (decision 0017). */
export type Metric =
  'events' | 'visitors' | 'visitor_days' | `sum:${string}` | `avg:${string}`;
export type Granularity = 'hour' | 'day';

/**
 * `name`, `route` (the name of `view` events), `referrer_host`, `country`,
 * `device`, or `prop.<key>` for an allow-listed prop.
 */
export type Dimension = string;

/** A question, as every consumer asks it (spec "Query layer and API"). */
export interface Question {
  metrics: Metric[];
  dimensions?: Dimension[];
  /** Dimension to a list holding exactly one value. */
  filters?: Record<Dimension, string[]>;
  /** Inclusive UTC dates, `YYYY-MM-DD`. */
  period: { from: string; to: string };
  granularity?: Granularity;
}

export type CellValues = Record<string, string | number | null>;

export interface Answer {
  /** The built-in id, or the custom profile's own id. */
  profile: string;
  /**
   * The profile's rule for rows below k (decision 0007). With `hide`,
   * suppressed rows are left out and `suppressed` and `partial` are empty:
   * a missing row means "none, or fewer than k", never 0.
   */
  suppressed_rows: SuppressedRows;
  k: number;
  rows: CellValues[];
  suppressed: { cell: Record<string, string>; reason: SuppressionReason }[];
  partial: { cell: Record<string, string> }[];
  /**
   * Numeric values suppressed in rows whose counts are shown; present only
   * when the question asks for `sum:` or `avg:` (always empty with `hide`).
   */
  values_suppressed?: {
    cell: Record<string, string>;
    metric: Metric;
    reason: ValueSuppressionReason;
  }[];
  /** Numeric values that leave out days the row's counts include. */
  values_partial?: { cell: Record<string, string>; metric: Metric }[];
}

export type SuppressionReason = 'below_k' | 'complementary';

/**
 * Why a numeric value is hidden (decision 0017): its cell's reason, fewer
 * than k senders (`below_k`), one visitor over the profile's
 * `max_share_pct` (`dominated`), a sum above 2^53 - 1 (`too_large`), or
 * to protect another value (`complementary`).
 */
export type ValueSuppressionReason =
  SuppressionReason | 'dominated' | 'too_large';

export type RefusalCode = 'not_allowed_by_profile' | 'invalid_question';

export interface Refusal {
  error: RefusalCode;
  detail: string;
}

/** What the access log records: the question's shape, never its answer. */
export interface AccessEntry {
  at: number;
  app: string;
  actor: string;
  action: 'stats' | 'access_log';
  question: unknown;
  outcome: 'answered' | RefusalCode;
}

export interface QueryConfig {
  profileId: string;
  profile: Profile;
  app: string;
  store: Store;
  /** Smallest group shown; default and floor come from the profile. */
  k?: number;
  /** Allow-list of prop keys per event name, as for ingestion. */
  props?: Record<string, string[]>;
  /** Numeric props per event name, answered as sums and averages. */
  numericProps?: Record<string, Record<string, NumericProp>>;
  /** Event names with no person behind them, counted without k. */
  eventsWithoutPerson?: readonly string[];
  /** Whether the host enabled the country lookup (if the profile allows it). */
  country?: boolean;
  /** Route segments that form a module (`module` dimension); default 1. */
  modules?: { depth: number };
  /** Write zw_access_log; default and whether it may be off from the profile. */
  accessLog?: boolean;
  /** Called for every question before it is answered; a throw stops it. */
  onAccess?: (entry: AccessEntry) => void | Promise<void>;
  /** Clock for access-log times; default `Date.now`. */
  now?: () => number;
}
