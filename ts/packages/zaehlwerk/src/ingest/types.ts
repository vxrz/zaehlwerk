import type { Profile } from '../profiles.js';

export interface ViewInput {
  kind: 'view';
  /** Route template (`/processes/:id`), or null when no route matched. */
  route: string | null;
  method?: string;
  status?: number;
  referrer?: string;
  ip?: string;
  userAgent?: string;
  userId?: string;
  /** Milliseconds since the epoch. */
  at: number;
}

export interface TrackInput {
  kind: 'event';
  name: string;
  props?: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
  userId?: string;
  at: number;
}

export interface SaltSource {
  /**
   * 32 random bytes for the given UTC day (`YYYY-MM-DD`), or null when the
   * day is closed: its salt is gone for good.
   */
  saltFor(day: string): Uint8Array | null | Promise<Uint8Array | null>;
}

/** A declared numeric prop (decision 0017): integer values within bounds. */
export interface NumericProp {
  /** Shown with sums and averages, for example `ms`. */
  unit: string;
  min: number;
  max: number;
}

export interface IngestContext {
  profile: Profile;
  app: string;
  /** Allow-list of prop keys per event name. */
  props: Record<string, string[]>;
  /** Numeric props per event name; their values go to `nums`. */
  numeric?: Record<string, Record<string, NumericProp>>;
  salts: SaltSource;
  country?: { enabled: boolean; lookup: (ip: string) => string | null };
}

export type Device = 'desktop' | 'mobile' | 'tablet';
export type PropValue = string | number | boolean;

export interface EventRow {
  ts: number;
  app: string;
  kind: 'view' | 'event';
  name: string;
  props: Record<string, PropValue> | null;
  /** Numeric props as integers, clamped to their bounds; null for none. */
  nums?: Record<string, number> | null;
  visitor: string | null;
  referrer_host: string | null;
  country: string | null;
  device: Device;
}
