import type { DigestWeek } from './types.js';

const DAY_MS = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** The Sunday on or before `day` (`YYYY-MM-DD`). */
export function sundayOnOrBefore(day: string): string {
  return iso(ms(day) - new Date(ms(day)).getUTCDay() * DAY_MS);
}

/** ISO week label (`2026-W49`) of the week ending on `sunday`. */
export function isoWeek(sunday: string): string {
  // The week's Thursday decides its ISO year; week 1 holds the year's
  // first Thursday.
  const thursday = ms(sunday) - 3 * DAY_MS;
  const year = new Date(thursday).getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const firstThursday =
    jan1 + ((4 - new Date(jan1).getUTCDay() + 7) % 7) * DAY_MS;
  const week = Math.round((thursday - firstThursday) / (7 * DAY_MS)) + 1;
  return `${String(year)}-W${String(week).padStart(2, '0')}`;
}

/** The week that ends on `sunday`, Monday to Sunday. */
export function weekEnding(sunday: string): DigestWeek {
  return {
    week: isoWeek(sunday),
    from: iso(ms(sunday) - 6 * DAY_MS),
    to: sunday,
  };
}
