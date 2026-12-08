import { userEvent } from 'vitest/browser';
import type { LitElement } from 'lit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../index.js';
import type { ZaehlwerkDashboard } from '../dashboard.js';
import type { Meta, Metric } from '../api/types.js';
import type { ZwBarTable } from '../ui/bar-table.js';
import type { ZwCard } from '../ui/card.js';
import type { ZwLineChart } from '../ui/line-chart.js';
import type { ZwStatTile } from '../ui/stat-tile.js';
import { expectNoAxeViolations } from '../test/axe.js';
import {
  HIDDEN_DAY,
  fakeApi,
  world,
  type Asked,
  type FakeApi,
} from '../test/api-fake.js';
import { jsonResponse } from '../test/fakes.js';
import { memberCount } from '../api/members.js';

const NOW = Date.parse('2026-12-03T10:00:00Z');
const mounted: Element[] = [];

interface Options {
  meta?: Partial<Meta>;
  stats?: NonNullable<Parameters<typeof fakeApi>[0]>['stats'];
  attrs?: Record<string, string>;
  width?: string;
  hash?: string;
}

async function mount(
  options: Options = {},
): Promise<{ el: ZaehlwerkDashboard; api: FakeApi }> {
  const api = fakeApi({
    meta: options.meta ?? {},
    ...(options.stats === undefined ? {} : { stats: options.stats }),
  });
  window.history.replaceState(
    null,
    '',
    options.hash ?? window.location.pathname,
  );
  const el = document.createElement('zaehlwerk-dashboard');
  // A start hash is only read with `sync-url`.
  if (options.hash !== undefined) el.setAttribute('sync-url', '');
  for (const [k, v] of Object.entries(options.attrs ?? {}))
    el.setAttribute(k, v);
  el.style.width = options.width ?? '1000px';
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

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  window.history.replaceState(null, '', window.location.pathname);
});

const screen = (el: ZaehlwerkDashboard): LitElement =>
  el.shadowRoot?.querySelector('#panel > :first-child') as LitElement;
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
const inScreen = <E extends Element>(el: ZaehlwerkDashboard, sel: string) =>
  screen(el).shadowRoot?.querySelector<E>(sel) ?? null;
const allInScreen = <E extends Element>(
  el: ZaehlwerkDashboard,
  sel: string,
) => [...(screen(el).shadowRoot?.querySelectorAll<E>(sel) ?? [])];
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
const bar = <E extends Element>(el: ZaehlwerkDashboard, sel: string) =>
  el.shadowRoot
    ?.querySelector<E>(`zw-filter-bar`)
    ?.shadowRoot?.querySelector<E>(sel) ?? null;
const cards = (el: ZaehlwerkDashboard) => allInScreen<ZwCard>(el, 'zw-card');
const table = (el: ZaehlwerkDashboard, caption: string) =>
  allInScreen<ZwBarTable>(el, 'zw-bar-table').find(
    (t) => t.caption === caption,
  ) as ZwBarTable;
const text = (e: Element | null | undefined) =>
  (e?.shadowRoot?.textContent ?? e?.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/** Waits until every card of the screen has its data (or its error). */
async function settle(el: ZaehlwerkDashboard): Promise<void> {
  await vi.waitFor(async () => {
    await el.updateComplete;
    const s = screen(el) as
      (HTMLElement & { updateComplete?: Promise<unknown> }) | null;
    await s?.updateComplete;
    const busy = cards(el).filter(
      (c) => c.state === 'loading' || c.state === 'refetching',
    );
    expect(busy).toHaveLength(0);
  });
  await el.updateComplete;
  for (const c of cards(el)) await c.updateComplete;
  for (const t of allInScreen<ZwBarTable>(el, 'zw-bar-table'))
    await t.updateComplete;
}

async function go(
  el: ZaehlwerkDashboard,
  change: Parameters<ZaehlwerkDashboard['setView']>[0],
) {
  el.setView(change);
  await vi.waitFor(() => {
    expect(el.currentView.section).toBe(
      change.section ?? el.currentView.section,
    );
  });
  await settle(el);
}

/** Every question the fake API got, as `metrics | dimensions | filters | granularity | days`. */
const shapes = (api: FakeApi) => [...new Set(api.asked.map(shape))].sort();
const shape = (a: Asked) =>
  `${a.metrics.join('+')}|${a.dimensions.join('+')}|${Object.entries(a.filters)
    .map(([k, v]) => `${k}=${v}`)
    .join('&')}|${a.granularity ?? ''}|${a.from}..${a.to}`;
const askedQuestion = (a: Asked) => ({
  metrics: a.metrics as Metric[],
  dimensions: a.dimensions,
  filters: a.filters,
  period: { from: a.from, to: a.to },
});
const THIS = '2026-11-03..2026-12-02';
const PREV = '2026-10-04..2026-11-02';

describe('every question', () => {
  it('never mixes route and kind', async () => {
    const { el, api } = await mount({
      meta: { dimensions: ['route', 'name', 'device', 'prop.trigger'] },
    });
    await go(el, { section: 'pages' });
    await go(el, { section: 'pages', filters: { route: '/processes' } });
    await go(el, { section: 'events', filters: { route: '/processes' } });
    await go(el, { section: 'events', filters: { name: 'settings.saved' } });
    await go(el, { section: 'overview', filters: { route: '/monitors' } });
    expect(api.asked.length).toBeGreaterThan(10);
    for (const a of api.asked)
      expect('route' in a.filters && 'kind' in a.filters, shape(a)).toBe(false);
    for (const a of api.asked)
      expect(
        a.dimensions.includes('route') && 'kind' in a.filters,
        shape(a),
      ).toBe(false);
  });
});

describe('Overview', () => {
  it('asks one question for each number, with visitor-days over several days', async () => {
    const { api } = await mount();
    expect(shapes(api)).toEqual(
      [
        // The KPI totals, this period and the previous one.
        `events||kind=view||${THIS}`,
        `events||kind=event||${THIS}`,
        `visitor_days||||${THIS}`,
        `events||kind=view||${PREV}`,
        `events||kind=event||${PREV}`,
        `visitor_days||||${PREV}`,
        // The trend, by day, for the sparklines and the chart.
        `events||kind=view|day|${THIS}`,
        `events||kind=event|day|${THIS}`,
        `visitors||||day|${THIS}`.replace('||||day', '|||day'),
        `events||kind=view|day|${PREV}`,
        `events||kind=event|day|${PREV}`,
        `visitors|||day|${PREV}`,
        // The top lists.
        `events|route|||${THIS}`,
        `events|name|kind=event||${THIS}`,
      ].sort(),
    );
  });

  it('asks no previous period with comparison off', async () => {
    const { api } = await mount({ hash: '#section=overview&compare=off' });
    expect(api.asked.every((a) => a.from === '2026-11-03')).toBe(true);
    expect(api.asked.length).toBe(8);
  });

  it('counts visitors for a one-day period', async () => {
    const { api, el } = await mount({
      hash: '#section=overview&period=2026-12-02..2026-12-02&compare=off',
    });
    expect(shapes(api)).toContain('visitors||||2026-12-02..2026-12-02');
    expect(api.asked.some((a) => a.metrics.includes('visitor_days'))).toBe(
      false,
    );
    expect(text(cards(el)[2])).toContain('Visitors');
  });

  it('shows each total as the API answered it, with the change', async () => {
    const { el } = await mount();
    const tiles = allInScreen<ZwStatTile>(el, 'zw-stat-tile');
    expect(tiles).toHaveLength(3);
    const [views, events, people] = tiles.map((t) => t.value);
    expect(views).toEqual({ hidden: false, value: 3000 });
    expect(events).toEqual({ hidden: false, value: 1500 });
    expect(people).toEqual({ hidden: false, value: 360 });
    expect(tiles[0]?.previous).toEqual({ hidden: false, value: 3000 });
    expect(text(tiles[0])).toContain('3,000');
    expect(text(cards(el)[0])).toContain('Views');
    expect(text(cards(el)[2])).toContain('Visitor-days');
    // A sparkline for each tile, from its own series.
    expect(allInScreen(el, 'zw-sparkline')).toHaveLength(3);
  });

  it('shows a hidden total as "< 5", without a sparkline, never as zero', async () => {
    const { el } = await mount({
      stats: (a) => {
        const r = world(a);
        if (
          a.dimensions.length === 0 &&
          a.granularity === undefined &&
          a.filters['kind'] === 'view'
        ) {
          r.rows = [{ events: null }];
          r.suppressed = [{ cell: {}, reason: 'below_k' }];
        }
        return r;
      },
    });
    const tile = allInScreen<ZwStatTile>(el, 'zw-stat-tile')[0];
    expect(tile?.value).toEqual({ hidden: true, reason: 'below_k' });
    expect(text(tile)).toContain('< 5');
    expect(text(tile)).not.toMatch(/\b0\b/);
    expect(tile?.querySelector('zw-sparkline')).toBeNull();
  });

  it('marks a partial total, and its change reads "–"', async () => {
    const { el } = await mount({
      stats: (a) => {
        const r = world(a);
        if (
          a.dimensions.length === 0 &&
          a.granularity === undefined &&
          a.filters['kind'] === 'view' &&
          a.from === '2026-11-03'
        )
          r.partial = [{ cell: {} }];
        return r;
      },
    });
    const tile = allInScreen<ZwStatTile>(el, 'zw-stat-tile')[0];
    expect(text(tile)).toContain('some days hidden');
    expect(text(tile)).toContain('–');
    expect(text(tile)).not.toContain('%');
  });

  it('draws the trend with the previous period, and a hidden day as hidden', async () => {
    const { el } = await mount();
    const chart = inScreen<ZwLineChart>(el, 'zw-line-chart') as ZwLineChart;
    expect(chart.series).toHaveLength(30);
    expect(chart.comparison).toHaveLength(30);
    const hidden = chart.series.find((p) => p.at === HIDDEN_DAY);
    expect(hidden?.value).toEqual({ hidden: true, reason: 'below_k' });
    expect(chart.series.filter((p) => p.value.hidden)).toHaveLength(1);
    expect(text(chart)).toContain('Previous period');
  });

  it('switches the trend by metric without another question', async () => {
    const { el, api } = await mount();
    const before = api.asked.length;
    const buttons = allInScreen<HTMLButtonElement>(el, '.segmented button');
    expect(buttons.map((b) => b.textContent.trim())).toEqual([
      'Views',
      'Events',
      'Visitors',
    ]);
    buttons[2]?.click();
    await el.updateComplete;
    await screen(el).updateComplete;
    const chart = inScreen<ZwLineChart>(el, 'zw-line-chart') as ZwLineChart;
    expect(chart.label).toBe('Visitors per day');
    expect(api.asked.length).toBe(before);
  });

  it('leaves the previous line out when comparison is off', async () => {
    const { el } = await mount({ hash: '#section=overview&compare=off' });
    const chart = inScreen<ZwLineChart>(el, 'zw-line-chart') as ZwLineChart;
    expect(chart.comparison).toBeUndefined();
  });

  it('lists the top five, hidden rows last, with the API total under them', async () => {
    const { el } = await mount();
    const pages = table(el, 'Top pages');
    expect(pages.rows.map((r) => r.key)).toEqual([
      '/processes',
      '/monitors',
      '/settings/sso',
    ]);
    expect(pages.total).toEqual({ hidden: false, value: 3000 });
    expect(pages.rows[2]?.values['events']).toEqual({
      hidden: true,
      reason: 'below_k',
    });
    // The total is not the sum of the visible rows (1650 + 1050).
    expect(text(pages)).toContain('3,000');
    expect(text(pages)).toContain('The total includes hidden rows.');
    expect(table(el, 'Top events').total).toEqual({
      hidden: false,
      value: 1500,
    });
  });

  it('opens a detail from a top list, and goes to the section from its link', async () => {
    const { el } = await mount();
    const row = table(
      el,
      'Top pages',
    ).shadowRoot?.querySelector<HTMLButtonElement>('button.rowlink');
    row?.click();
    await vi.waitFor(() => {
      expect(el.currentView).toMatchObject({
        section: 'pages',
        filters: { route: '/processes' },
      });
    });
    await go(el, { section: 'overview', filters: {} });
    const link = allInScreen<HTMLButtonElement>(el, 'button.link')[1];
    link?.click();
    await vi.waitFor(() => {
      expect(el.currentView.section).toBe('events');
    });
  });

  it('shows one empty state when no day has data, and "all hidden" for a chart of hidden days', async () => {
    const empty = await mount({
      stats: () => ({
        profile: 'x',
        k: 5,
        rows: [],
        suppressed: [],
        partial: [],
      }),
    });
    expect(cards(empty.el)).toHaveLength(1);
    expect(cards(empty.el)[0]?.state).toBe('empty-period');
    expect(text(cards(empty.el)[0])).toContain('No views in this period.');
    empty.el.remove();

    const hidden = await mount({
      stats: (a) => {
        const r = world(a);
        if (a.granularity === 'day') {
          for (const row of r.rows) row[a.metrics[0] ?? ''] = null;
          r.suppressed = r.rows.map((row) => ({
            cell: { bucket: String(row['bucket']) },
            reason: 'below_k' as const,
          }));
        }
        return r;
      },
    });
    const chartCard = cards(hidden.el).find(
      (c) => c.heading === 'Views per day',
    );
    expect(chartCard?.state).toBe('all-hidden');
    expect(text(chartCard)).toContain('All numbers in this period are hidden');
  });

  it('hides events from the tiles and lists under a route filter', async () => {
    const { el, api } = await mount({
      hash: '#section=overview&filter.route=%2Fmonitors',
    });
    expect(allInScreen(el, 'zw-stat-tile')).toHaveLength(2);
    expect(allInScreen(el, 'zw-bar-table')).toHaveLength(1);
    expect(
      api.asked.every((a) => !('kind' in a.filters && 'route' in a.filters)),
    ).toBe(true);
  });
});

describe('Pages', () => {
  it('lists routes with views, visitor-days and change; the total is its own question', async () => {
    const { el, api } = await mount({ hash: '#section=pages' });
    expect(shapes(api)).toEqual(
      [
        `events+visitor_days|route|||${THIS}`,
        `events+visitor_days||kind=view||${THIS}`,
        `events|route|||${PREV}`,
      ].sort(),
    );
    const t = table(el, 'Pages');
    expect(t.columns.map((c) => c.label)).toEqual([
      'Views',
      'Visitor-days',
      'Change',
    ]);
    expect(t.rows.map((r) => r.label)).toEqual([
      '/processes',
      '/monitors',
      '/settings/sso',
    ]);
    expect(t.total).toEqual({ hidden: false, value: 3000 });
    // The change is the only arithmetic: same views as the previous period.
    expect(t.rows[0]?.texts?.['change']?.text).toBe('0%');
  });

  it('labels a partial row and gives the reason change is "–"', async () => {
    const { el } = await mount({ hash: '#section=pages' });
    const t = table(el, 'Pages');
    const monitors = t.rows.find((r) => r.key === '/monitors');
    expect(monitors?.values['events']).toMatchObject({
      hidden: false,
      partial: true,
    });
    expect(monitors?.texts?.['change']).toMatchObject({ text: '–' });
    expect(text(t)).toContain('some days hidden');
    expect(text(t)).toContain(
      'This period or the previous one has hidden days',
    );
    // A hidden row is "< 5", not 0, and its change reads "–" with a reason.
    const sso = t.rows.find((r) => r.key === '/settings/sso');
    expect(sso?.texts?.['change']?.hint).toBe('A number is hidden');
  });

  it('filters the list by what is typed, keeping the API total', async () => {
    const { el } = await mount({ hash: '#section=pages' });
    const input = inScreen<HTMLInputElement>(el, 'input[type=search]');
    if (input === null) throw new Error('no search');
    input.value = 'moni';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await screen(el).updateComplete;
    const t = table(el, 'Pages');
    await t.updateComplete;
    expect(t.rows.map((r) => r.key)).toEqual(['/monitors']);
    expect(t.total).toEqual({ hidden: false, value: 3000 });
  });

  it('offers "Group by module" only once meta lists module, as its own question', async () => {
    const without = await mount({ hash: '#section=pages' });
    expect(allInScreen(without.el, '[aria-label="Group by"]')).toHaveLength(0);
    without.el.remove();
    const { el, api } = await mount({
      hash: '#section=pages',
      meta: { dimensions: ['route', 'name', 'device', 'module'] },
    });
    const group = allInScreen<HTMLButtonElement>(
      el,
      '[aria-label="Group by"] button',
    );
    expect(group.map((b) => b.textContent.trim())).toEqual(['Route', 'Module']);
    group[1]?.click();
    await settle(el);
    await vi.waitFor(() => {
      expect(api.asked.some((a) => a.dimensions[0] === 'module')).toBe(true);
    });
  });

  it('shows entry pages and the single-page share only where meta lists entry_route, as questions of their own', async () => {
    const without = await mount({ hash: '#section=pages' });
    expect(
      allInScreen<ZwBarTable>(without.el, 'zw-bar-table').map((t) => t.caption),
    ).not.toContain('Entry pages');
    expect(
      without.api.asked.some((a) => a.dimensions.includes('entry_route')),
    ).toBe(false);
    without.el.remove();
    const { el, api } = await mount({
      hash: '#section=pages',
      meta: { dimensions: ['route', 'name', 'device', 'entry_route'] },
    });
    const t = table(el, 'Entry pages');
    expect(t.rows.map((r) => r.label)).toEqual([
      '/processes',
      'Several pages in the first hour',
      '/monitors',
    ]);
    expect(t.rows[2]?.values['visitor_days']).toMatchObject({ hidden: true });
    expect(t.total).toEqual({ hidden: false, value: 360 });
    const tile = inScreen<ZwStatTile>(el, 'zw-stat-tile');
    expect(tile?.value).toEqual({ hidden: false, value: 120 });
    expect(text(screen(el) as Element)).toContain(
      'Share of visitors with a view: 33.3%',
    );
    // Neither question has a filter or a second dimension, or hours.
    const entry = api.asked.filter(
      (a) =>
        a.dimensions.includes('entry_route') ||
        a.metrics.includes('single_page_visitors'),
    );
    expect(entry.map(shape).sort()).toEqual([
      `single_page_visitors+single_page_share||||${THIS}`,
      `visitor_days|entry_route|||${THIS}`,
    ]);
  });

  it('does not ask for entry pages under a filter', async () => {
    const { el, api } = await mount({
      hash: '#section=pages&filter.device=mobile',
      meta: { dimensions: ['route', 'name', 'device', 'entry_route'] },
    });
    expect(api.asked.some((a) => a.dimensions.includes('entry_route'))).toBe(
      false,
    );
    expect(allInScreen(el, 'zw-stat-tile')).toHaveLength(0);
  });

  it('opens a route detail as a filter: chip, trend, devices; Esc removes it', async () => {
    const { el, api } = await mount({ hash: '#section=pages' });
    const row = table(el, 'Pages').shadowRoot?.querySelector<HTMLButtonElement>(
      'button.rowlink',
    );
    row?.click();
    await vi.waitFor(() => {
      expect(el.currentView.filters).toEqual({ route: '/processes' });
    });
    await settle(el);
    expect(shapes(api)).toEqual(
      expect.arrayContaining([
        `events||route=/processes|day|${THIS}`,
        `events||route=/processes|day|${PREV}`,
        `events+visitor_days|device|route=/processes||${THIS}`,
        `events+visitor_days||route=/processes||${THIS}`,
      ]),
    );
    expect(text(bar(el, '.chip'))).toContain('Route: /processes');
    expect(inScreen<ZwLineChart>(el, 'zw-line-chart')?.series).toHaveLength(30);
    expect(table(el, 'By device').rows.map((r) => r.key)).toEqual([
      'desktop',
      'mobile',
      'tablet',
    ]);
    // Esc, with focus in the detail, removes the filter.
    inScreen<HTMLButtonElement>(el, 'button')?.focus();
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => {
      expect(el.currentView.filters).toEqual({});
    });
    await settle(el);
    expect(table(el, 'Pages')).toBeDefined();
  });

  it('goes back out of a detail with the browser Back button', async () => {
    const { el } = await mount({
      hash: '#section=pages',
      attrs: { 'sync-url': '' },
    });
    table(el, 'Pages')
      .shadowRoot?.querySelector<HTMLButtonElement>('button.rowlink')
      ?.click();
    await vi.waitFor(() => {
      expect(window.location.hash).toContain('filter.route=%2Fprocesses');
    });
    window.history.back();
    await vi.waitFor(() => {
      expect(el.currentView.filters).toEqual({});
    });
    await settle(el);
    expect(window.location.hash).not.toContain('filter.route');
  });

  it('asks no devices when the profile does not list them, and shows a refusal in its own card', async () => {
    const { el } = await mount({
      hash: '#section=pages&filter.route=%2Fmonitors',
      meta: { dimensions: ['route', 'name', 'device'] },
      stats: (a) =>
        a.dimensions.includes('device')
          ? jsonResponse(
              {
                error: 'not_allowed_by_profile',
                message: 'This profile does not answer route by device.',
              },
              403,
            )
          : world(a),
    });
    const device = cards(el).find((c) => c.heading === 'By device');
    expect(device?.state).toBe('refused');
    expect(text(device)).toContain(
      'This profile does not answer route by device.',
    );
    expect(cards(el).find((c) => c.heading !== 'By device')?.state).toBe(
      'ready',
    );
  });
});

describe('Events', () => {
  it('lists events of kind event, by name', async () => {
    const { el, api } = await mount({ hash: '#section=events' });
    expect(shapes(api)).toEqual(
      [
        `events+visitor_days|name|kind=event||${THIS}`,
        `events+visitor_days||kind=event||${THIS}`,
        `events|name|kind=event||${PREV}`,
      ].sort(),
    );
    const t = table(el, 'Events');
    expect(t.rows.map((r) => r.key)).toEqual([
      'process.run_started',
      'settings.saved',
      'sso.configured',
    ]);
    expect(t.total).toEqual({ hidden: false, value: 1500 });
    expect(t.rows[2]?.values['events']).toEqual({
      hidden: true,
      reason: 'below_k',
    });
  });

  it('breaks an event down by the allow-listed props meta lists, and only those', async () => {
    const { el, api } = await mount({
      hash: '#section=events&filter.name=process.run_started',
      meta: { dimensions: ['route', 'name', 'device', 'prop.trigger'] },
    });
    expect(shapes(api)).toEqual(
      expect.arrayContaining([
        `events||kind=event&name=process.run_started|day|${THIS}`,
        `events+visitor_days|prop.trigger|kind=event&name=process.run_started||${THIS}`,
        `events+visitor_days||kind=event&name=process.run_started||${THIS}`,
      ]),
    );
    expect(
      api.asked
        .filter((a) => a.dimensions[0]?.startsWith('prop.'))
        .map((a) => a.dimensions[0]),
    ).toEqual(['prop.trigger']);
    const t = table(el, 'By trigger');
    expect(t.rows.map((r) => r.key)).toEqual(['schedule', 'manual', 'mcp']);
    expect(t.total).toEqual({ hidden: false, value: 1500 });
    expect(text(t)).toContain('< 5');
    expect(text(bar(el, '.chip'))).toContain('Event: process.run_started');
  });

  it('shows no prop card for a prop the event does not have', async () => {
    const { el } = await mount({
      hash: '#section=events&filter.name=settings.saved',
      meta: { dimensions: ['route', 'name', 'prop.trigger'] },
      stats: (a) =>
        a.dimensions[0] === 'prop.trigger'
          ? {
              profile: 'x',
              k: 5,
              rows: [{ 'prop.trigger': '', events: 5, visitor_days: 5 }],
              suppressed: [],
              partial: [],
            }
          : world(a),
    });
    expect(allInScreen(el, 'zw-bar-table')).toHaveLength(0);
  });

  it('says events have no route when a route filter is set', async () => {
    const { el, api } = await mount({
      hash: '#section=events&filter.route=%2Fmonitors',
    });
    expect(text(screen(el))).toContain('Events have no route');
    expect(api.asked.filter((a) => a.filters['kind'] === 'event')).toHaveLength(
      0,
    );
  });
});

describe('filters', () => {
  async function openMenu(el: ZaehlwerkDashboard) {
    bar<HTMLButtonElement>(el, '#add-filter')?.click();
    await vi.waitFor(() => {
      expect(bar(el, '#filter-menu button')).not.toBeNull();
    });
  }

  it("offers the profile's dimensions, then only visible values for the period", async () => {
    const { el, api } = await mount({ hash: '#section=overview' });
    await openMenu(el);
    const items = [
      ...(el.shadowRoot
        ?.querySelector('zw-filter-bar')
        ?.shadowRoot?.querySelectorAll('#filter-menu button') ?? []),
    ];
    expect(items.map((b) => b.textContent.trim())).toEqual([
      'Route',
      'Event',
      'Device',
    ]);
    (items[2] as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(bar(el, '[role=option]')).not.toBeNull();
    });
    expect(
      api.asked.some(
        (a) =>
          a.dimensions[0] === 'device' &&
          a.from === '2026-11-03' &&
          a.metrics.join() === 'events',
      ),
    ).toBe(true);
    const options = [
      ...(el.shadowRoot
        ?.querySelector('zw-filter-bar')
        ?.shadowRoot?.querySelectorAll('[role=option]') ?? []),
    ].map((o) => o.textContent.trim());
    // "tablet" was hidden by the API: it cannot be picked.
    expect(options).toEqual(['desktop', 'mobile']);
  });

  it('works from the keyboard: menu, combobox, Enter, and back to the button', async () => {
    const { el } = await mount({ hash: '#section=overview' });
    bar<HTMLButtonElement>(el, '#add-filter')?.focus();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(bar(el, '#filter-menu button')).not.toBeNull();
    });
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    await vi.waitFor(() => {
      expect(bar(el, '[role=option]')).not.toBeNull();
    });
    const combo = bar<HTMLInputElement>(el, '#filter-combo');
    expect(combo?.getAttribute('role')).toBe('combobox');
    expect(
      el.shadowRoot?.querySelector('zw-filter-bar')?.shadowRoot?.activeElement,
    ).toBe(combo);
    await userEvent.keyboard('mob');
    await vi.waitFor(() => {
      expect(
        el.shadowRoot
          ?.querySelector('zw-filter-bar')
          ?.shadowRoot?.querySelectorAll('[role=option]'),
      ).toHaveLength(1);
    });
    expect(combo?.getAttribute('aria-activedescendant')).toBe('opt-0');
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(el.currentView.filters).toEqual({ device: 'mobile' });
    });
    await settle(el);
    expect(text(bar(el, '.chip'))).toContain('Device: mobile');
    expect(
      el.shadowRoot?.querySelector('zw-filter-bar')?.shadowRoot?.activeElement,
    ).toBe(bar(el, '#add-filter'));
  });

  it('closes the menu and the combobox with Esc and returns focus', async () => {
    const { el } = await mount();
    const add = bar<HTMLButtonElement>(el, '#add-filter');
    add?.focus();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(add?.getAttribute('aria-expanded')).toBe('true');
    });
    await userEvent.keyboard('{Escape}');
    expect(add?.getAttribute('aria-expanded')).toBe('false');
    expect(
      el.shadowRoot?.querySelector('zw-filter-bar')?.shadowRoot?.activeElement,
    ).toBe(add);
  });

  it('scopes every question with the filter, and removes it from its chip', async () => {
    const { el, api } = await mount({
      hash: '#section=pages&filter.device=mobile',
    });
    expect(api.asked.length).toBeGreaterThan(0);
    expect(api.asked.every((a) => a.filters['device'] === 'mobile')).toBe(true);
    bar<HTMLButtonElement>(el, '.chip button')?.click();
    await vi.waitFor(() => {
      expect(el.currentView.filters).toEqual({});
    });
    await vi.waitFor(() => {
      expect(bar(el, '.chip')).toBeNull();
    });
  });

  it('resets a refused question to no filters', async () => {
    const { el } = await mount({
      hash: '#section=pages&filter.device=mobile',
      stats: (a) =>
        'device' in a.filters
          ? jsonResponse(
              { error: 'invalid_question', message: 'Too many dimensions.' },
              400,
            )
          : world(a),
    });
    const card = cards(el)[0];
    expect(card?.state).toBe('refused');
    expect(text(card)).toContain('Too many dimensions.');
    card?.shadowRoot
      ?.querySelector<HTMLButtonElement>('.state button')
      ?.click();
    await vi.waitFor(() => {
      expect(el.currentView.filters).toEqual({});
    });
    await settle(el);
    expect(cards(el)[0]?.state).toBe('ready');
  });
});

describe('page states', () => {
  it('shows "No rights" for a 403 on a question, and a retry for a server error', async () => {
    const denied = await mount({
      stats: () => jsonResponse({ error: 'forbidden' }, 403),
    });
    expect(cards(denied.el).every((c) => c.state === 'no-rights')).toBe(true);
    expect(text(cards(denied.el)[0])).toContain(
      'You do not have access to analytics.',
    );
    denied.el.remove();

    let fail = true;
    const { el } = await mount({
      stats: (a) =>
        fail ? jsonResponse({ error: 'unavailable' }, 503) : world(a),
    });
    expect(cards(el)[0]?.state).toBe('error');
    fail = false;
    cards(el)[0]
      ?.shadowRoot?.querySelector<HTMLButtonElement>('.state button')
      ?.click();
    await settle(el);
    expect(cards(el)[0]?.state).toBe('ready');
  });
});

describe('layout', () => {
  it.each([360, 800, 1280])('fits %i px without overflowing', async (width) => {
    for (const hash of [
      '#section=overview',
      '#section=pages',
      '#section=pages&filter.route=%2Fprocesses',
      '#section=events&filter.name=process.run_started',
    ]) {
      const { el } = await mount({
        hash,
        width: `${String(width)}px`,
        meta: { dimensions: ['route', 'name', 'device', 'prop.trigger'] },
      });
      await vi.waitFor(() => {
        expect(el.narrow).toBe(width < 600);
      });
      await settle(el);
      const host = el.getBoundingClientRect();
      expect(host.width).toBe(width);
      expect(el.scrollWidth, hash).toBeLessThanOrEqual(el.clientWidth);
      for (const c of cards(el)) {
        const r = c.getBoundingClientRect();
        expect(r.left, `${hash} ${c.heading}`).toBeGreaterThanOrEqual(
          host.left,
        );
        expect(r.right, `${hash} ${c.heading}`).toBeLessThanOrEqual(
          host.right + 0.5,
        );
      }
      el.remove();
    }
  });

  it('puts the three tiles in a row from 800 px and stacks them at 360 px', async () => {
    for (const [width, row] of [
      [1280, true],
      [800, true],
      [360, false],
    ] as const) {
      const { el } = await mount({ width: `${String(width)}px` });
      const tops = cards(el)
        .slice(0, 3)
        .map((c) => Math.round(c.getBoundingClientRect().top));
      expect(new Set(tops).size === 1, `${String(width)} px`).toBe(row);
      el.remove();
    }
  });

  it('collapses the table columns at 360 px', async () => {
    const { el } = await mount({ hash: '#section=pages', width: '360px' });
    const t = table(el, 'Pages');
    const extra = t.shadowRoot?.querySelector('th.extra');
    expect(getComputedStyle(extra as Element).display).toBe('none');
    expect(t.shadowRoot?.querySelector('button.expander')).not.toBeNull();
  });
});

describe('accessibility', () => {
  it.each([360, 800, 1280])('has no axe violations at %i px', async (width) => {
    for (const hash of [
      '#section=overview',
      '#section=pages',
      '#section=pages&filter.route=%2Fprocesses',
      '#section=events',
      '#section=events&filter.name=process.run_started',
    ]) {
      const { el } = await mount({
        hash,
        width: `${String(width)}px`,
        attrs: { theme: width === 800 ? 'dark' : 'light' },
        meta: {
          dimensions: [
            'route',
            'name',
            'device',
            'prop.trigger',
            'entry_route',
          ],
        },
      });
      await expectNoAxeViolations(el);
      el.remove();
    }
  });

  it('has no axe violations with the filter menu and combobox open', async () => {
    const { el } = await mount();
    bar<HTMLButtonElement>(el, '#add-filter')?.click();
    await vi.waitFor(() => {
      expect(bar(el, '#filter-menu button')).not.toBeNull();
    });
    await expectNoAxeViolations(el);
    bar<HTMLButtonElement>(el, '#filter-menu button:nth-child(3)')?.click();
    await vi.waitFor(() => {
      expect(bar(el, '[role=option]')).not.toBeNull();
    });
    await expectNoAxeViolations(el);
  });

  it('opens a row with Enter from the keyboard', async () => {
    const { el } = await mount({ hash: '#section=pages' });
    table(el, 'Pages')
      .shadowRoot?.querySelector<HTMLButtonElement>('button.rowlink')
      ?.focus();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(el.currentView.filters).toEqual({ route: '/processes' });
    });
  });
});

/** The focused element, following shadow roots down. */
function deepActive(el: Element): Element | null {
  let a: Element | null = el.shadowRoot?.activeElement ?? null;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a;
}
const MORE = [
  'kind',
  'route',
  'name',
  'device',
  'country',
  'referrer_host',
  'prop.trigger',
];

describe('kind and the member limit', () => {
  it('never offers kind, and a kind in the URL never reaches a question', async () => {
    const { el, api } = await mount({
      hash: '#section=pages&filter.kind=event',
      meta: { dimensions: MORE },
    });
    expect(api.asked.length).toBeGreaterThan(0);
    // The list asks by route, so it has no kind; no question asks events.
    expect(
      api.asked.every(
        (a) =>
          a.filters['kind'] !== 'event' &&
          !(a.dimensions.includes('route') && 'kind' in a.filters),
      ),
    ).toBe(true);
    expect(bar(el, '.chip')).toBeNull();
    bar<HTMLButtonElement>(el, '#add-filter')?.click();
    await vi.waitFor(() => {
      expect(bar(el, '#filter-menu button')).not.toBeNull();
    });
    const items = [
      ...(el.shadowRoot
        ?.querySelector('zw-filter-bar')
        ?.shadowRoot?.querySelectorAll('#filter-menu button') ?? []),
    ].map((b) => b.textContent.trim());
    expect(items).not.toContain('kind');
    expect(items).toContain('Route');
    expect(cards(el)[0]?.state).toBe('ready');
  });

  it('disables "+ Filter" at the limit, with a visible reason', async () => {
    const { el } = await mount({
      hash: '#section=pages&filter.device=d&filter.country=DE',
      meta: { dimensions: MORE },
    });
    await vi.waitFor(() => {
      expect(bar(el, '#add-filter')?.getAttribute('aria-disabled')).toBe(
        'true',
      );
    });
    expect(text(bar(el, '#filter-limit'))).toContain('No more filters');
    expect(bar(el, '#add-filter')?.getAttribute('aria-describedby')).toBe(
      'filter-limit',
    );
    bar<HTMLButtonElement>(el, '#add-filter')?.click();
    await el.updateComplete;
    expect(bar(el, '#add-filter')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('disables "+ Filter" when URL filters are one member over the limit', async () => {
    // route (2) + three filters = 5 members: room is exactly -1.
    const { el } = await mount({
      hash: '#section=pages&filter.device=d&filter.country=DE&filter.referrer_host=x',
      meta: { dimensions: MORE },
    });
    await vi.waitFor(() => {
      expect(bar(el, '#add-filter')?.getAttribute('aria-disabled')).toBe(
        'true',
      );
    });
  });

  it('offers no route when it would not fit', async () => {
    const { el } = await mount({
      hash: '#section=events&filter.device=d',
      meta: { dimensions: MORE },
    });
    // Events: name + kind + device leaves one member: no route (two).
    await vi.waitFor(() => {
      expect(el.shadowRoot?.querySelector('zw-filter-bar')).not.toBeNull();
    });
    bar<HTMLButtonElement>(el, '#add-filter')?.click();
    await vi.waitFor(() => {
      expect(bar(el, '#filter-menu button')).not.toBeNull();
    });
    const items = [
      ...(el.shadowRoot
        ?.querySelector('zw-filter-bar')
        ?.shadowRoot?.querySelectorAll('#filter-menu button') ?? []),
    ].map((b) => b.textContent.trim());
    expect(items).not.toContain('Route');
  });

  it('shows a note, not an error, for a device card that would not fit', async () => {
    const { el, api } = await mount({
      hash: '#section=pages&filter.route=%2Fa&filter.country=DE&filter.referrer_host=x',
      meta: { dimensions: MORE },
    });
    expect(api.asked.every((a) => memberCount(askedQuestion(a)) <= 4)).toBe(
      true,
    );
    const device = cards(el).find((c) => c.heading === 'By device');
    expect(device?.state).toBe('ready');
    expect(device?.textContent).toContain('too many filters');
    expect(
      cards(el).some((c) => c.state === 'error' || c.state === 'refused'),
    ).toBe(false);
  });

  it('shows a note for props that would not fit, and does not ask them', async () => {
    const { el, api } = await mount({
      hash: '#section=events&filter.name=process.run_started&filter.country=DE&filter.device=d',
      meta: { dimensions: MORE },
    });
    expect(api.asked.some((a) => a.dimensions[0] === 'prop.trigger')).toBe(
      false,
    );
    expect(api.asked.every((a) => memberCount(askedQuestion(a)) <= 4)).toBe(
      true,
    );
    expect(text(screen(el))).toContain('too many filters');
  });
});

describe('focus and Esc', () => {
  it('opens a row with Enter, closes with Esc, and puts focus back on the row', async () => {
    const { el } = await mount({ hash: '#section=pages' });
    table(el, 'Pages')
      .shadowRoot?.querySelectorAll<HTMLButtonElement>('button.rowlink')[1]
      ?.focus();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(el.currentView.filters).toEqual({ route: '/monitors' });
    });
    // Focus moved to the detail heading, not lost.
    await vi.waitFor(() => {
      expect(deepActive(el)?.tagName).toBe('H3');
    });
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => {
      expect(el.currentView.filters).toEqual({});
    });
    await vi.waitFor(() => {
      const a = deepActive(el);
      expect(a?.getAttribute('data-key')).toBe('/monitors');
    });
  });

  it('puts focus back on the row from the back button too', async () => {
    const { el } = await mount({ hash: '#section=events' });
    table(el, 'Events')
      .shadowRoot?.querySelector<HTMLButtonElement>('button.rowlink')
      ?.click();
    await vi.waitFor(() => {
      expect(el.currentView.filters['name']).toBe('process.run_started');
    });
    await vi.waitFor(() => {
      expect(deepActive(el)?.tagName).toBe('H3');
    });
    inScreen<HTMLButtonElement>(el, '.toolbar button')?.click();
    await vi.waitFor(() => {
      expect(deepActive(el)?.getAttribute('data-key')).toBe(
        'process.run_started',
      );
    });
  });

  it('closes a detail with Esc from the filter row, but the open combobox first', async () => {
    const { el } = await mount({
      hash: '#section=pages&filter.route=%2Fprocesses',
    });
    bar<HTMLButtonElement>(el, '#add-filter')?.focus();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(bar(el, '#filter-menu button')).not.toBeNull();
    });
    await userEvent.keyboard('{Escape}');
    expect(el.currentView.filters).toEqual({ route: '/processes' });
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => {
      expect(el.currentView.filters).toEqual({});
    });
  });
});

describe('independent cards', () => {
  it('lets one refused question fail only its own tile and list', async () => {
    const { el } = await mount({
      stats: (a) =>
        a.filters['kind'] === 'event' &&
        a.dimensions.length === 0 &&
        a.granularity === undefined
          ? jsonResponse(
              { error: 'invalid_question', message: 'Refused.' },
              400,
            )
          : world(a),
    });
    const by = (h: string) => cards(el).find((c) => c.heading === h)?.state;
    expect(by('Views')).toBe('ready');
    expect(by('Visitor-days')).toBe('ready');
    expect(by('Events')).toBe('refused');
    expect(by('Top pages')).toBe('ready');
    expect(by('Top events')).toBe('refused');
    expect(by('Views per day')).toBe('ready');
  });
});

describe('small fixes', () => {
  it('keeps "the total includes hidden rows" while searching', async () => {
    const { el } = await mount({ hash: '#section=pages' });
    const input = inScreen<HTMLInputElement>(el, 'input[type=search]');
    if (input === null) throw new Error('no search');
    input.value = 'proc';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await screen(el).updateComplete;
    const t = table(el, 'Pages');
    await t.updateComplete;
    expect(t.rows.map((r) => r.key)).toEqual(['/processes']);
    expect(text(t)).toContain('The total includes hidden rows.');
  });

  it('keeps aria-expanded true only while the listbox is shown, and Tab closes', async () => {
    const { el } = await mount({ hash: '#section=overview' });
    bar<HTMLButtonElement>(el, '#add-filter')?.click();
    await vi.waitFor(() => {
      expect(bar(el, '#filter-menu button')).not.toBeNull();
    });
    bar<HTMLButtonElement>(el, '#filter-menu button:nth-child(3)')?.click();
    await vi.waitFor(() => {
      expect(bar(el, '#filter-combo')).not.toBeNull();
    });
    await vi.waitFor(() => {
      expect(bar(el, '[role=option]')).not.toBeNull();
    });
    const combo = bar<HTMLInputElement>(el, '#filter-combo');
    expect(combo?.getAttribute('aria-expanded')).toBe('true');
    await userEvent.keyboard('{End}');
    expect(combo?.getAttribute('aria-activedescendant')).toBe('opt-1');
    await userEvent.keyboard('{Home}');
    expect(combo?.getAttribute('aria-activedescendant')).toBe('opt-0');
    await userEvent.keyboard('zzz');
    await vi.waitFor(() => {
      expect(combo?.getAttribute('aria-expanded')).toBe('false');
    });
    expect(bar(el, '[role=listbox]')).toBeNull();
    expect(combo?.hasAttribute('aria-controls')).toBe(false);
    await userEvent.keyboard('{Tab}');
    await vi.waitFor(() => {
      expect(bar(el, '#filter-combo')).toBeNull();
    });
  });
});
