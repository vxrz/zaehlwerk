import type { LitElement } from 'lit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../index.js';
import type { ZaehlwerkDashboard } from '../dashboard.js';
import type { Meta, StatsAnswer } from '../api/types.js';
import { expectNoAxeViolations } from '../test/axe.js';
import { fakeApi, world, type Asked, type FakeApi } from '../test/api-fake.js';
import type { ZwBarTable } from '../ui/bar-table.js';
import type { ZwCard } from '../ui/card.js';
import type { ZwLineChart } from '../ui/line-chart.js';
import type { ZwStatTile } from '../ui/stat-tile.js';
import { HIDDEN_DAY } from '../test/api-fake.js';
import { META53, answer, fakeApi53, type Api53 } from './fakes53.js';

/**
 * `suppressed_rows: hide` (decision 0007): the answer leaves out every row
 * below k and lists no `suppressed` or `partial`. A missing row or day is
 * "none, or fewer than k", never 0.
 */

const NOW = Date.parse('2026-12-03T10:00:00Z');
const THIS_FROM = '2026-11-03';
const mounted: Element[] = [];

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  window.history.replaceState(null, '', window.location.pathname);
});

/** What the query layer does under `hide` to the fake world's answers. */
function hidden(a: Asked): StatsAnswer {
  const w = world(a);
  return {
    ...w,
    suppressed_rows: 'hide',
    rows: w.rows.filter((r) => a.metrics.some((m) => r[m] !== null)),
    suppressed: [],
    partial: [],
  };
}

async function mount(
  options: {
    stats?: (a: Asked) => StatsAnswer;
    hash?: string;
    attrs?: Record<string, string>;
    meta?: Partial<Meta>;
  } = {},
): Promise<{ el: ZaehlwerkDashboard; api: FakeApi }> {
  const api = fakeApi({
    meta: options.meta ?? {},
    stats: options.stats ?? hidden,
  });
  window.history.replaceState(
    null,
    '',
    options.hash ?? window.location.pathname,
  );
  const el = document.createElement('zaehlwerk-dashboard');
  if (options.hash !== undefined) el.setAttribute('sync-url', '');
  for (const [k, v] of Object.entries(options.attrs ?? {}))
    el.setAttribute(k, v);
  el.style.width = '1000px';
  el.now = () => NOW;
  el.fetch = api;
  document.body.append(el);
  mounted.push(el);
  await vi.waitFor(() => {
    expect(el.load.status).toBe('ready');
  });
  await settle(el);
  return { el, api };
}

const screen = (el: ZaehlwerkDashboard): LitElement =>
  el.shadowRoot?.querySelector('#panel > :first-child') as LitElement;
const all = <E extends Element>(el: ZaehlwerkDashboard, sel: string) => [
  ...(screen(el).shadowRoot?.querySelectorAll<E>(sel) ?? []),
];
const cards = (el: ZaehlwerkDashboard) => all<ZwCard>(el, 'zw-card');
const table = (el: ZaehlwerkDashboard, caption: string) =>
  all<ZwBarTable>(el, 'zw-bar-table').find(
    (t) => t.caption === caption,
  ) as ZwBarTable;
const text = (e: Element | null | undefined) =>
  (e?.shadowRoot?.textContent ?? e?.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim();
/** The text of the whole screen, through every shadow root. */
function deepText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  let out = '';
  if (node instanceof Element && node.shadowRoot !== null)
    out += deepText(node.shadowRoot);
  for (const child of node.childNodes) out += ` ${deepText(child)}`;
  return out.replace(/\s+/g, ' ');
}
const screenText = (el: ZaehlwerkDashboard) => deepText(screen(el));

async function settle(el: ZaehlwerkDashboard): Promise<void> {
  await vi.waitFor(async () => {
    await el.updateComplete;
    await screen(el).updateComplete;
    const busy = cards(el).filter(
      (c) => c.state === 'loading' || c.state === 'refetching',
    );
    expect(busy).toHaveLength(0);
  });
  await el.updateComplete;
  for (const c of cards(el)) await c.updateComplete;
  for (const t of all<ZwBarTable>(el, 'zw-bar-table')) await t.updateComplete;
  for (const c of all<ZwLineChart>(el, 'zw-line-chart')) await c.updateComplete;
}

const SENTENCE = 'Groups and days with fewer than 5 people are left out.';
const count = (haystack: string, needle: string) =>
  haystack.split(needle).length - 1;

describe('suppressed_rows: hide, overview', () => {
  it('draws a day the answer leaves out as a gap, not as 0 and not as a hatched band', async () => {
    const { el } = await mount();
    const chart = all<ZwLineChart>(el, 'zw-line-chart')[0] as ZwLineChart;
    const day = chart.series.find((p) => p.at === HIDDEN_DAY);
    expect(day?.value).toEqual({ hidden: true, reason: 'missing' });
    // No point of the series is a zero that nobody counted.
    expect(
      chart.series.some((p) => !p.value.hidden && p.value.value === 0),
    ).toBe(false);
    // A gap in the line, and none of the hatched bands that mean "hidden".
    const root = chart.shadowRoot as ShadowRoot;
    expect(root.querySelectorAll('rect.band')).toHaveLength(0);
    expect(root.querySelectorAll('path.line').length).toBeGreaterThan(0);
    const d = root.querySelector('path.line')?.getAttribute('d') ?? '';
    expect(d.match(/M/g)?.length).toBe(2);
    // The note says what the gap is, without a reason it cannot know.
    expect(text(chart)).toContain('1 day without a number');
    expect(text(chart)).toContain('none, or fewer than 5 people');
    expect(text(chart)).not.toContain('hidden');
  });

  it('shows a total without a row as a dash, not 0, and its change as "–"', async () => {
    const { el } = await mount({
      stats: (a) => {
        const r = hidden(a);
        // Views: nothing in the previous period, and no row this period.
        if (
          a.dimensions.length === 0 &&
          a.granularity === undefined &&
          a.filters['kind'] === 'view'
        )
          r.rows = a.from === THIS_FROM ? r.rows : [];
        return r;
      },
    });
    const tile = all<ZwStatTile>(el, 'zw-stat-tile')[0] as ZwStatTile;
    expect(tile.previous).toEqual({ hidden: true, reason: 'missing' });
    expect(text(tile)).not.toMatch(/\b0\b/);
    expect(text(tile)).not.toContain('%');
    expect(text(tile)).not.toContain('∞');
    expect(tile.shadowRoot?.querySelector('.change')?.textContent).toContain(
      '–',
    );
  });

  it('says "left out" once under the three tiles, not in each', async () => {
    const { el } = await mount();
    const tiles = cards(el).slice(0, 3);
    expect(tiles.every((c) => !c.leftOut)).toBe(true);
    const notes = [
      ...(screen(el).shadowRoot?.querySelectorAll('p.note') ?? []),
    ];
    expect(notes.filter((n) => text(n) === SENTENCE)).toHaveLength(1);
  });

  it('shows one combined empty state when the answers have no rows at all', async () => {
    const { el } = await mount({
      stats: (a) => ({ ...hidden(a), rows: [] }),
    });
    const body = screenText(el);
    expect(body).toContain('No groups with at least 5 people in this period.');
    expect(body).not.toContain('No views');
    expect(body).not.toContain('All numbers in this period are hidden');
    expect(cards(el)[0]?.state).toBe('empty-hide');
  });
});

describe('suppressed_rows: hide, tables', () => {
  /** The previous period has only /processes. */
  const stats = (a: Asked): StatsAnswer => {
    const r = hidden(a);
    if (a.from !== THIS_FROM && a.dimensions[0] === 'route')
      r.rows = r.rows.filter((x) => x['route'] === '/processes');
    return r;
  };

  it('lists no hidden or partial row, no per-row mark and no "includes hidden rows"', async () => {
    const { el } = await mount({ stats, hash: '#section=pages' });
    const t = table(el, 'Pages');
    expect(t.rows.map((r) => r.label)).toEqual(['/processes', '/monitors']);
    const body = screenText(el);
    expect(body).not.toContain('/settings/sso');
    expect(body).not.toContain('< 5');
    expect(body).not.toContain('some days hidden');
    expect(body).not.toMatch(/\d+ of \d+ days hidden/);
    expect(body).not.toContain('The total includes hidden rows');
    expect(body).not.toContain('Why are numbers hidden?');
    // One sentence for the card, not one per row.
    expect(count(body, SENTENCE)).toBe(1);
    // The API total is shown as it is, from its own question.
    expect(t.total).toEqual({ hidden: false, value: 3000 });
  });

  it('reads "Change" as "–" against a row the previous period left out', async () => {
    const { el } = await mount({ stats, hash: '#section=pages' });
    const t = table(el, 'Pages');
    const processes = t.rows.find((r) => r.key === '/processes');
    const monitors = t.rows.find((r) => r.key === '/monitors');
    expect(processes?.texts?.['change']?.text).toBe('0%');
    expect(monitors?.texts?.['change']?.text).toBe('–');
    expect(monitors?.texts?.['change']?.hint).toContain('No number for one');
    expect(monitors?.values['events']).toEqual({ hidden: false, value: 1050 });
    const cell = [...(t.shadowRoot?.querySelectorAll('tbody tr') ?? [])].find(
      (tr) => text(tr).startsWith('/monitors'),
    );
    expect(text(cell)).not.toContain('%');
    expect(text(cell)).not.toContain('∞');
    expect(text(cell)).not.toMatch(/(^| )0( |$)/);
  });

  it('uses the combined empty state for a table without rows', async () => {
    const { el } = await mount({
      stats: (a) => ({ ...hidden(a), rows: [] }),
      hash: '#section=pages',
    });
    expect(cards(el)[0]?.state).toBe('empty-hide');
    expect(screenText(el)).toContain(
      'No groups with at least 5 people in this period.',
    );
    expect(screenText(el)).not.toContain('No views');
  });

  it('keeps the same states and marks under show', async () => {
    const { el } = await mount({ stats: world, hash: '#section=pages' });
    const body = screenText(el);
    expect(body).toContain('The total includes hidden rows');
    expect(body).not.toContain(SENTENCE);
    expect(cards(el)[0]?.leftOut).toBe(false);
  });

  it('is in German', async () => {
    const { el } = await mount({
      stats: (a) => ({ ...hidden(a), rows: [] }),
      hash: '#section=pages',
      attrs: { locale: 'de' },
    });
    expect(screenText(el)).toContain(
      'Keine Gruppen mit mindestens 5 Personen in diesem Zeitraum.',
    );
  });
});

describe('suppressed_rows: hide, other screens', () => {
  const meta: Meta = {
    ...META53,
    routes: ['/a', '/b', '/c', '/d'],
    events: ['e.one', 'e.two'],
  };
  const api = (over: Partial<Api53> = {}): Api53 => ({
    meta,
    stats: (dims) =>
      dims[0] === 'route'
        ? { ...answer([{ route: '/a', events: 30 }]), suppressed_rows: 'hide' }
        : {
            ...answer([{ name: 'e.one', events: 3 }]),
            suppressed_rows: 'hide',
          },
    ...over,
  });

  async function mount53(
    a: Api53,
    section: string,
    attrs: Record<string, string> = {},
  ): Promise<ZaehlwerkDashboard> {
    const el = document.createElement('zaehlwerk-dashboard');
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.style.width = '900px';
    el.now = () => NOW;
    el.fetch = fakeApi53(a);
    window.history.replaceState(null, '', `#section=${section}`);
    el.setAttribute('sync-url', '');
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    await vi.waitFor(() => {
      const card = el.shadowRoot
        ?.querySelector('#panel')
        ?.firstElementChild?.shadowRoot?.querySelector(
          'zw-card',
        ) as ZwCard | null;
      expect(card).not.toBeNull();
      expect(card?.state).not.toBe('loading');
    });
    await el.updateComplete;
    return el;
  }
  const names = (el: ZaehlwerkDashboard) =>
    [...(screen(el).shadowRoot?.querySelectorAll('ul.names li') ?? [])].map(
      (li) => li.textContent.trim(),
    );

  it('titles Unused as "Not listed" and explains a missing row honestly', async () => {
    const el = await mount53(api(), 'unused');
    expect(names(el)).toEqual(['/b', '/c', '/d']);
    const body = screenText(el);
    expect(body).toContain('Not listed in the last 90 days');
    expect(body).not.toContain('Unused in the last');
    expect(body).toContain(
      'Known pages with no row: unused, or used by fewer than 5 people on each day.',
    );
    expect(body).not.toContain('Rarely used pages are not listed here');
    expect(count(body, SENTENCE)).toBe(1);
    await expectNoAxeViolations(el);
  });

  it('keeps "Unused" under show', async () => {
    const el = await mount53(
      api({ stats: () => answer([{ route: '/a', events: 30 }]) }),
      'unused',
    );
    expect(screenText(el)).toContain('Unused in the last 90 days');
    expect(screenText(el)).not.toContain('Not listed');
  });

  it('says "every known page is listed" when none is missing', async () => {
    const el = await mount53(
      api({
        stats: () => ({
          ...answer(
            ['/a', '/b', '/c', '/d'].map((route) => ({ route, events: 9 })),
          ),
          suppressed_rows: 'hide' as const,
        }),
      }),
      'unused',
    );
    expect(screenText(el)).toContain('Every known page is listed');
  });

  it('is in German', async () => {
    const el = await mount53(api(), 'unused', { locale: 'de' });
    const body = screenText(el);
    expect(body).toContain('Nicht aufgeführt in den letzten 90 Tagen');
    expect(body).toContain('weniger als 5 Personen');
    expect(body).toContain(
      'Gruppen und Tage mit weniger als 5 Personen werden ausgelassen.',
    );
  });

  it('draws no segmented bar for devices, where a missing device may exist', async () => {
    const el = await mount53(
      {
        meta,
        stats: (dims) =>
          dims.length === 0
            ? { ...answer([{ events: 100 }]), suppressed_rows: 'hide' }
            : {
                ...answer([
                  { device: 'desktop', events: 60 },
                  { device: 'mobile', events: 30 },
                  { device: 'tablet', events: 10 },
                ]),
                suppressed_rows: 'hide',
              },
      },
      'devices',
    );
    expect(screen(el).shadowRoot?.querySelector('zw-segmented-bar')).toBeNull();
    expect(screenText(el)).toContain('Tablet');
    expect(count(screenText(el), SENTENCE)).toBe(1);
  });

  it('shows the combined empty state for a breakdown without rows', async () => {
    const el = await mount53(
      {
        meta,
        stats: () => ({ ...answer([]), suppressed_rows: 'hide' }),
      },
      'sources',
    );
    expect(screenText(el)).toContain(
      'No groups with at least 5 people in this period.',
    );
    expect(screenText(el)).not.toContain('No views');
  });
});

describe('the explanation dialog', () => {
  const dialogText = (el: ZaehlwerkDashboard) =>
    text(el.shadowRoot?.querySelector('dialog#explain'));

  it('says totals and rows may not add up under hide', async () => {
    const { el } = await mount();
    const d = dialogText(el);
    expect(d).toContain(
      'Groups and days with fewer than 5 people are left out, so totals and rows may not add up.',
    );
    expect(d).not.toContain('Totals include the hidden numbers.');
  });

  it('keeps "Totals include the hidden numbers" under show', async () => {
    const { el } = await mount({ stats: world });
    const d = dialogText(el);
    expect(d).toContain('Totals include the hidden numbers.');
    expect(d).not.toContain('left out');
  });

  it('says neither before any answer is known', async () => {
    const api = fakeApi({ stats: () => new Promise(() => undefined) as never });
    const el = document.createElement('zaehlwerk-dashboard');
    el.now = () => NOW;
    el.fetch = (u: string, i?: RequestInit) =>
      u.includes('/stats') ? new Promise<Response>(() => undefined) : api(u, i);
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    const d = dialogText(el);
    expect(d).toContain('Why some numbers are hidden');
    expect(d).not.toContain('Totals include');
    expect(d).not.toContain('left out');
  });

  it('is in German under hide', async () => {
    const { el } = await mount({ attrs: { locale: 'de' } });
    expect(dialogText(el)).toContain(
      'Gruppen und Tage mit weniger als 5 Personen werden ausgelassen, daher passen Summen und Zeilen womöglich nicht zusammen.',
    );
  });
});

describe('suppressed_rows: hide, review fixes', () => {
  const widths = (el: ZaehlwerkDashboard) =>
    [
      ...(table(el, 'Pages').shadowRoot?.querySelectorAll('svg.bar > svg') ??
        []),
    ].map((b) => b.getAttribute('width'));

  it('scales bars to the API total, as a left-out row may be larger than every visible one', async () => {
    const { el } = await mount({ hash: '#section=pages' });
    // /processes 1,650 and /monitors 1,050 of the total 3,000.
    const w = widths(el)
      .map((x) => Number.parseFloat(x ?? ''))
      .sort((a, b) => a - b);
    expect(w).toHaveLength(2);
    expect(w[0]).toBeCloseTo(35, 5);
    expect(w[1]).toBeCloseTo(55, 5);
  });

  it('draws no bars when there is no usable total', async () => {
    const { el } = await mount({
      hash: '#section=pages',
      stats: (a) => {
        const r = hidden(a);
        if (a.dimensions.length === 0) r.rows = [];
        return r;
      },
    });
    expect(table(el, 'Pages').rows.length).toBe(2);
    // No row for the total: missing, so there is nothing to scale to.
    expect(table(el, 'Pages').total).toEqual({
      hidden: true,
      reason: 'missing',
    });
    expect(widths(el)).toEqual([]);
  });

  it('gives a missing previous value the same hint in a tile as in a table', async () => {
    const { el } = await mount({
      stats: (a) => {
        const r = hidden(a);
        if (
          a.dimensions.length === 0 &&
          a.granularity === undefined &&
          a.from !== THIS_FROM
        )
          r.rows = [];
        return r;
      },
    });
    const tile = all<ZwStatTile>(el, 'zw-stat-tile')[0] as ZwStatTile;
    const change = tile.shadowRoot?.querySelector('.change');
    expect(change?.getAttribute('title')).toBe(
      'No number for one period: none, or too few people',
    );
    expect(change?.querySelector('.vh')?.textContent).toContain(
      'No number for one period: none, or too few people',
    );
  });

  it('reads an answer without suppressed_rows as show', async () => {
    const { el } = await mount({ stats: world, hash: '#section=pages' });
    const body = screenText(el);
    expect(body).toContain('/settings/sso');
    expect(body).toContain('< 5');
    expect(body).not.toContain(SENTENCE);
    expect(table(el, 'Pages').leftOut).toBe(false);
  });

  it('keeps the screen reader text of a missing day, in the chart table', async () => {
    const { el } = await mount();
    const chart = all<ZwLineChart>(el, 'zw-line-chart')[0] as ZwLineChart;
    const vh = [...(chart.shadowRoot?.querySelectorAll('.vh') ?? [])]
      .map((n) => n.textContent)
      .join(' ');
    expect(vh).toContain('none, or fewer than 5 people');
  });

  it('writes the chart note in German', async () => {
    const { el } = await mount({ attrs: { locale: 'de' } });
    const chart = all<ZwLineChart>(el, 'zw-line-chart')[0] as ZwLineChart;
    expect(text(chart)).toContain('1 Tag ohne Zahl');
    expect(text(chart)).toContain('keine oder weniger als 5 Personen');
  });

  it('forgets what the old answers said when the client changes', async () => {
    const { el } = await mount();
    expect(el.rows).toBe('hide');
    const before = el.fetch as NonNullable<typeof el.fetch>;
    el.fetch = (u: string, i?: RequestInit) =>
      u.includes('/stats')
        ? new Promise<Response>(() => undefined)
        : before(u, i);
    el.api = '/other-zw';
    await el.updateComplete;
    expect(el.rows).toBeUndefined();
  });
});
