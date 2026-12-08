import type { Profile } from '../profiles.js';

export interface ViewInput {
  kind: 'view';
  /** Route template (`/processes/:id`), or null when no route matched. */
  route: string | null;
  method?: string;
  status?: number;
  referrer?: string;
  /** The `utm_source` as it arrived (URL parameter or beacon field). */
  utmSource?: string;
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

export interface IngestContext {
  profile: Profile;
  app: string;
  /** Allow-list of prop keys per event name. */
  props: Record<string, string[]>;
  salts: SaltSource;
  country?: { enabled: boolean; lookup: (ip: string) => string | null };
  /**
   * Present when the host records the campaign source (`utmSource`, and the
   * profile allows it); `allow` lists the only normalised values kept.
   */
  utmSource?: { allow?: ReadonlySet<string> };
}

export type Device = 'desktop' | 'mobile' | 'tablet';
export type PropValue = string | number | boolean;

export interface EventRow {
  ts: number;
  app: string;
  kind: 'view' | 'event';
  name: string;
  props: Record<string, PropValue> | null;
  visitor: string | null;
  referrer_host: string | null;
  /** Normalised campaign source of a view (decision 0014); absent or null for none. */
  utm_source?: string | null;
  country: string | null;
  device: Device;
}
