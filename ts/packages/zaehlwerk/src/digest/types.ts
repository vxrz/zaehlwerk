import type { SuppressionReason } from '../query/types.js';

export type DigestLocale = 'en' | 'de';

/**
 * One number of the digest. It is a value only where the answer has one:
 * a suppressed cell is `suppressed` and a row the profile leaves out is
 * `hidden`, never 0 (spec "Weekly digest").
 */
export type DigestFigure =
  | {
      state: 'value';
      value: number;
      /** The cell leaves out suppressed days: at least this. */ partial?: true;
    }
  | { state: 'suppressed'; reason: SuppressionReason }
  | { state: 'hidden' }
  | { state: 'refused' };

export interface DigestRow {
  name: string;
  figure: DigestFigure;
}

/** What `digest.weekly` is called with. */
export interface Digest {
  /** ISO week, `2026-W49`. */
  week: string;
  /** Monday of the week, `YYYY-MM-DD`. */
  from: string;
  /** Sunday of the week, `YYYY-MM-DD`. */
  to: string;
  locale: DigestLocale;
  /** The smallest group shown. */
  k: number;
  subject: string;
  /** Plain text. */
  text: string;
  /** An HTML fragment; every value in it is escaped. */
  html: string;
  figures: {
    views: DigestFigure;
    events: DigestFigure;
    visitor_days: DigestFigure;
    /** Top pages by events, hidden rows after the visible ones; `'refused'` where the profile does not allow the question. */
    pages: DigestRow[] | 'refused';
    /** Top event names, as `pages`. */
    event_names: DigestRow[] | 'refused';
  };
}

export interface DigestConfig {
  /** Called once per ISO week; see spec "Weekly digest". */
  weekly: (digest: Digest) => void | Promise<void>;
  /** Default `en`. */
  locale?: DigestLocale;
}

/** The week a digest covers. */
export interface DigestWeek {
  week: string;
  from: string;
  to: string;
}
