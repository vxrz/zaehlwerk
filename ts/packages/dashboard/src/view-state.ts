import { isDay, isPreset, type PeriodSpec } from './period.js';

export const SECTIONS = [
  'overview',
  'pages',
  'events',
  'goals',
  'sources',
  'devices',
  'countries',
  'unused',
  'access-log',
] as const;
export type Section = (typeof SECTIONS)[number];

/** What the person sees: kept in the URL fragment with `sync-url`. */
export interface ViewState {
  section: Section;
  period: PeriodSpec;
  compare: boolean;
  /** Dimension to the one value it is filtered to. */
  filters: Record<string, string>;
}

export function defaultView(period: PeriodSpec = { preset: '30d' }): ViewState {
  return { section: 'overview', period, compare: true, filters: {} };
}

const isSection = (v: string | null): v is Section =>
  (SECTIONS as readonly (string | null)[]).includes(v);

/** `#section=pages&period=30d&compare=off&filter.route=%2Fx`. */
export function formatFragment(view: ViewState): string {
  const p = new URLSearchParams();
  p.set('section', view.section);
  p.set(
    'period',
    view.period.preset ?? `${view.period.from}..${view.period.to}`,
  );
  if (!view.compare) p.set('compare', 'off');
  for (const [dim, value] of Object.entries(view.filters).sort(([a], [b]) =>
    a < b ? -1 : 1,
  ))
    p.set(`filter.${dim}`, value);
  return `#${p.toString()}`;
}

/**
 * Reads a fragment over `base`. Anything it does not understand (an old
 * link, a hand-edited fragment) is ignored and keeps the base value.
 */
export function parseFragment(fragment: string, base: ViewState): ViewState {
  const p = new URLSearchParams(fragment.replace(/^#/, ''));
  const view: ViewState = { ...base, filters: {} };
  const section = p.get('section');
  if (isSection(section)) view.section = section;
  const period = p.get('period');
  if (isPreset(period)) {
    view.period = { preset: period };
  } else if (period !== null) {
    const m = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(period);
    const from = m?.[1];
    const to = m?.[2];
    if (
      from !== undefined &&
      to !== undefined &&
      isDay(from) &&
      isDay(to) &&
      from <= to
    )
      view.period = { from, to };
  }
  if (p.get('compare') === 'off') view.compare = false;
  else if (p.has('compare')) view.compare = true;
  for (const [key, value] of p) {
    const dim = key.startsWith('filter.') ? key.slice(7) : '';
    if (dim !== '' && value !== '') view.filters[dim] = value;
  }
  return view;
}
