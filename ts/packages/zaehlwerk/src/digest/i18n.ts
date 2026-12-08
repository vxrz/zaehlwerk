import type { DigestLocale } from './types.js';

/** The words of the digest, in the languages of the dashboard (`en`, `de`). */
export interface Words {
  subject: (week: string) => string;
  heading: (week: string) => string;
  period: string;
  views: string;
  events: string;
  visitor_days: string;
  pages: string;
  event_names: string;
  none_listed: string;
  suppressed: (k: number) => string;
  hidden: string;
  refused: string;
  note: (k: number) => string;
}

const en: Words = {
  subject: (week) => `Analytics, week ${week}`,
  heading: (week) => `Analytics for week ${week}`,
  period: 'Period',
  views: 'Views',
  events: 'Events',
  visitor_days: 'Visitor-days',
  pages: 'Top pages',
  event_names: 'Top events',
  none_listed: 'nothing to list',
  suppressed: (k) => `< ${String(k)}`,
  hidden: 'hidden',
  refused: 'not available',
  note: (k) =>
    `Numbers for fewer than ${String(k)} people are not shown, and never as 0: they read "< ${String(k)}" or "hidden".`,
};

const de: Words = {
  subject: (week) => `Statistik, Woche ${week}`,
  heading: (week) => `Statistik für die Woche ${week}`,
  period: 'Zeitraum',
  views: 'Aufrufe',
  events: 'Ereignisse',
  visitor_days: 'Besuchstage',
  pages: 'Häufigste Seiten',
  event_names: 'Häufigste Ereignisse',
  none_listed: 'nichts aufzulisten',
  suppressed: (k) => `< ${String(k)}`,
  hidden: 'ausgeblendet',
  refused: 'nicht verfügbar',
  note: (k) =>
    `Zahlen zu weniger als ${String(k)} Personen werden nicht gezeigt, und nie als 0: sie lauten "< ${String(k)}" oder "ausgeblendet".`,
};

export const WORDS: Record<DigestLocale, Words> = { en, de };
