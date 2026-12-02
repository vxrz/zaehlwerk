import type { TimeResolution } from '../profiles.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Floors a millisecond timestamp to the start of its UTC hour or day. */
export function truncateTs(at: number, resolution: TimeResolution): number {
  const unit = resolution === 'hour' ? HOUR_MS : DAY_MS;
  return Math.floor(at / unit) * unit;
}

/** The UTC day (`YYYY-MM-DD`) of a millisecond timestamp. */
export function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}
