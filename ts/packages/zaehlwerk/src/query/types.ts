import type { Profile, SuppressedRows } from '../profiles.js';
import type { Store } from '../store/store.js';
import type { Goal } from './funnel.js';

/**
 * `conversion` belongs to funnel questions only, `single_page_*` to
 * single-page questions (decision 0016).
 */
export type Metric =
  | 'events'
  | 'visitors'
  | 'visitor_days'
  | 'conversion'
  | 'single_page_visitors'
  | 'single_page_share';
export type Granularity = 'hour' | 'day';

/**
 * `name`, `route` (the name of `view` events), `referrer_host`, `country`,
 * `device`, `prop.<key>` for an allow-listed prop, or `goal` where goals
 * are configured.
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
  /** A configured funnel id: a funnel question, without dimensions. */
  funnel?: string;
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
}

export type SuppressionReason = 'below_k' | 'complementary';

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
  /** Event names with no person behind them, counted without k. */
  eventsWithoutPerson?: readonly string[];
  /** Whether the host enabled the country lookup (if the profile allows it). */
  country?: boolean;
  /** Route segments that form a module (`module` dimension); default 1. */
  modules?: { depth: number };
  /** Configured goals by id (`goal` dimension). */
  goals?: Record<string, Goal>;
  /** Configured funnels: id to goal ids, in order. */
  funnels?: Record<string, readonly string[]>;
  /** Whether day close counts entry pages (`entry_route`, `single_page_*`). */
  entryPages?: boolean;
  /** Write zw_access_log; default and whether it may be off from the profile. */
  accessLog?: boolean;
  /** Called for every question before it is answered; a throw stops it. */
  onAccess?: (entry: AccessEntry) => void | Promise<void>;
  /** Clock for access-log times; default `Date.now`. */
  now?: () => number;
}
