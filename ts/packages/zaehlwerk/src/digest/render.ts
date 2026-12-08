import { WORDS } from './i18n.js';
import type { Words } from './i18n.js';
import type {
  Digest,
  DigestFigure,
  DigestLocale,
  DigestRow,
  DigestWeek,
} from './types.js';

/** Escapes text for HTML content and attribute values. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A name on one line: line breaks and other control characters become spaces. */
// eslint-disable-next-line no-control-regex
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');

function show(
  f: DigestFigure,
  w: Words,
  k: number,
  number: Intl.NumberFormat,
): string {
  switch (f.state) {
    case 'value':
      return (f.partial === true ? '≥ ' : '') + number.format(f.value);
    case 'suppressed':
      return w.suppressed(k);
    case 'hidden':
      return w.hidden;
    case 'refused':
      return w.refused;
  }
}

/** The plain-text and HTML renderings of a digest's figures. */
export function render(
  week: DigestWeek,
  locale: DigestLocale,
  k: number,
  figures: Digest['figures'],
): Pick<Digest, 'subject' | 'text' | 'html'> {
  const w = WORDS[locale];
  const number = new Intl.NumberFormat(locale);
  const fig = (f: DigestFigure) => show(f, w, k, number);
  const totals: [string, DigestFigure][] = [
    [w.views, figures.views],
    [w.events, figures.events],
    [w.visitor_days, figures.visitor_days],
  ];
  const lists: [string, DigestRow[] | 'refused'][] = [
    [w.pages, figures.pages],
    [w.event_names, figures.event_names],
  ];
  const rows = (l: DigestRow[] | 'refused') =>
    l === 'refused'
      ? []
      : l.map((r): [string, string] => [oneLine(r.name), fig(r.figure)]);

  const text = [
    w.heading(week.week),
    `${w.period}: ${week.from} – ${week.to}`,
    '',
    ...totals.map(([label, f]) => `${label}: ${fig(f)}`),
    ...lists.flatMap(([label, l]) => [
      '',
      `${label}:`,
      ...(l === 'refused'
        ? [`  ${w.refused}`]
        : l.length === 0
          ? [`  ${w.none_listed}`]
          : rows(l).map(([name, value]) => `  ${name}: ${value}`)),
    ]),
    '',
    w.note(k),
    '',
  ].join('\n');

  const e = escapeHtml;
  const html = [
    `<h1>${e(w.heading(week.week))}</h1>`,
    `<p>${e(w.period)}: ${e(week.from)} – ${e(week.to)}</p>`,
    '<table>',
    ...totals.map(
      ([label, f]) => `<tr><th>${e(label)}</th><td>${e(fig(f))}</td></tr>`,
    ),
    '</table>',
    ...lists.flatMap(([label, l]) => [
      `<h2>${e(label)}</h2>`,
      l === 'refused'
        ? `<p>${e(w.refused)}</p>`
        : l.length === 0
          ? `<p>${e(w.none_listed)}</p>`
          : `<table>${rows(l)
              .map(
                ([name, value]) =>
                  `<tr><th>${e(name)}</th><td>${e(value)}</td></tr>`,
              )
              .join('')}</table>`,
    ]),
    `<p>${e(w.note(k))}</p>`,
  ].join('\n');

  return { subject: w.subject(week.week), text, html };
}
