import type { Profile } from '../profiles.js';

export interface ViewInput {
  kind: 'view';
  /** Route template (`/processes/:id`), or null when no route matched. */
  route: string | null;
  /** Raw path; accepted for the caller's convenience, never used or stored. */
  path?: string;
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
  /** 32 random bytes for the given UTC day (`YYYY-MM-DD`). */
  saltFor(day: string): Uint8Array | Promise<Uint8Array>;
}

export interface IngestContext {
  profile: Profile;
  app: string;
  /** Allow-list of prop keys per event name. */
  props: Record<string, string[]>;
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
  visitor: string | null;
  referrer_host: string | null;
  country: string | null;
  device: Device;
}
