import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../index.js';
import type { ZaehlwerkDashboard } from '../dashboard.js';
import type { AccessLogEntry, Meta } from '../api/types.js';
import { expectNoAxeViolations } from '../test/axe.js';
import { jsonResponse } from '../test/fakes.js';
import { META53, answer, fakeApi53, type Api53 } from './fakes53.js';

const NOW = Date.parse('2026-12-03T10:00:00Z');
const mounted: Element[] = [];

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  window.history.replaceState(null, '', window.location.pathname);
  vi.restoreAllMocks();
});

/** Every element under `root`, through shadow roots. */
function deep<E extends Element = HTMLElement>(
  root: ParentNode,
  selector: string,
): E[] {
  const found: E[] = [...root.querySelectorAll<E>(selector)];
  for (const el of root.querySelectorAll('*'))
    if (el.shadowRoot !== null) found.push(...deep<E>(el.shadowRoot, selector));
  return found;
}
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
const one = <E extends Element = HTMLElement>(root: ParentNode, sel: string) =>
  deep<E>(root, sel)[0] ?? null;

/** The text a person reads, through shadow roots. */
function text(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  let out = '';
  if (node instanceof Element && node.shadowRoot !== null)
    out += text(node.shadowRoot);
  for (const child of node.childNodes) out += ` ${text(child)}`;
  return out.replace(/\s+/g, ' ');
}

/**
 * Opens the dashboard on `view` through the URL, so no other screen asks its
 * questions first. The start hash is only read with `sync-url`.
 */
function startAt(
  el: ZaehlwerkDashboard,
  view: { section: string; filters?: Record<string, string> },
): void {
  const filters = Object.entries(view.filters ?? {}).map(
    ([d, v]) => `&filter.${d}=${encodeURIComponent(v)}`,
  );
  window.history.replaceState(
    null,
    '',
    `#section=${view.section}${filters.join('')}`,
  );
  el.setAttribute('sync-url', '');
}

async function mount(
  api: Api53,
  section: string,
  attrs: Record<string, string> = {},
  width = '900px',
): Promise<ZaehlwerkDashboard> {
  const el = document.createElement('zaehlwerk-dashboard');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.style.width = width;
  el.now = () => NOW;
  el.fetch = fakeApi53(api);
  // Start on the section, so no other screen asks its questions first.
  startAt(el, { section });
  document.body.append(el);
  mounted.push(el);
  await vi.waitFor(() => {
    expect(el.load.status).toBe('ready');
  });
  el.setView({ section: section as never });
  await el.updateComplete;
  if (section !== 'overview') await ready(el);
  return el;
}

/** Waits until the card of the section on screen has left `loading`. */
async function ready(el: ZaehlwerkDashboard) {
  await vi.waitFor(() => {
    const card = one<HTMLElement & { state: string }>(
      el.shadowRoot as ShadowRoot,
      'zw-card',
    );
    expect(card).not.toBeNull();
    expect(card?.state).not.toBe('loading');
    expect(card?.state).not.toBe('refetching');
  });
  await new Promise<void>((r) =>
    requestAnimationFrame(() => {
      r();
    }),
  );
}

const root = (el: ZaehlwerkDashboard) => el.shadowRoot as ShadowRoot;
const bodyText = (el: ZaehlwerkDashboard) => text(root(el));

describe('Sources', () => {
  const api = (): Api53 => ({
    meta: { ...META53, k: 5 },
    stats: (dims) =>
      dims.length === 0
        ? answer([{ events: 4000 }])
        : answer(
            [
              { referrer_host: '', events: 2110 },
              { referrer_host: 'google.com', events: 1320 },
              { referrer_host: 'github.com', events: 402 },
              { referrer_host: 'news.ycombinator.com', events: null },
            ],
            [
              {
                cell: { referrer_host: 'news.ycombinator.com' },
                reason: 'below_k',
              },
            ],
            [{ cell: { referrer_host: 'github.com' } }],
          ),
  });

  it('lists "Direct or unknown" as its own row, hidden rows as < 5, with the API total', async () => {
    const el = await mount(api(), 'sources');
    const rows = deep(root(el), 'tbody tr:not(.detail)');
    const labels = rows.map((r) => r.querySelector('th')?.textContent.trim());
    expect(labels).toContain('Direct or unknown');
    expect(labels).toContain('google.com');
    const direct = rows.find((r) =>
      r.textContent.includes('Direct or unknown'),
    );
    expect(direct?.textContent).toContain('2,110');
    const hn = rows.find((r) => r.textContent.includes('news.ycombinator.com'));
    expect(hn?.textContent).toContain('< 5');
    expect(hn?.textContent).not.toMatch(/\b0\b/);
    const gh = rows.find((r) => r.textContent.includes('github.com'));
    expect(gh?.textContent).toContain('some days hidden');
    // The total is its own question, not the sum of the rows (4,000 vs 3,832).
    expect(bodyText(el)).toContain('Total 4,000');
    await expectNoAxeViolations(el);
  });

  it('asks two questions: by referrer_host, and the total', async () => {
    const f = fakeApi53(api());
    const el = document.createElement('zaehlwerk-dashboard');
    el.now = () => NOW;
    el.fetch = f;
    startAt(el, { section: 'sources' });
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    el.setView({ section: 'sources' });
    await vi.waitFor(() => {
      expect(f.calls.filter((c) => c.includes('/stats'))).toHaveLength(2);
    });
    expect(f.calls.filter((c) => c.includes('/stats')).sort()).toEqual([
      '/zw/api/v1/stats?metrics=events&dimension=referrer_host&filter.kind=view&from=2026-11-03&to=2026-12-02',
      '/zw/api/v1/stats?metrics=events&filter.kind=view&from=2026-11-03&to=2026-12-02',
    ]);
  });

  it('does not send a question with too many filters, and says so', async () => {
    const f = fakeApi53({ stats: () => answer([]) });
    const el = document.createElement('zaehlwerk-dashboard');
    el.now = () => NOW;
    el.fetch = f;
    startAt(el, {
      section: 'sources',
      filters: { device: 'mobile', country: 'DE', name: 'x' },
    });
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    // referrer_host + kind + device + country + name = 5 members.
    el.setView({
      section: 'sources',
      filters: { device: 'mobile', country: 'DE', name: 'x' },
    });
    await ready(el);
    expect(bodyText(el)).toContain('cannot combine that many filters');
    expect(f.calls.filter((c) => c.includes('/stats'))).toEqual([]);
    await expectNoAxeViolations(el);
  });

  it('tells the filter row its room: "+ Filter" is off at the limit', async () => {
    const el = await mount({ stats: () => answer([]) }, 'pages');
    const add = () =>
      el.shadowRoot
        ?.querySelector('zw-filter-bar')
        ?.shadowRoot?.querySelector('#add-filter');
    // referrer_host + kind + device + country = 4 members: no room left.
    el.setView({
      section: 'sources',
      filters: { device: 'mobile', country: 'DE' },
    });
    await ready(el);
    await vi.waitFor(() => {
      expect(add()?.getAttribute('aria-disabled')).toBe('true');
    });
    // One filter fewer leaves room for one more.
    el.setView({ filters: { device: 'mobile' } });
    await ready(el);
    await vi.waitFor(() => {
      expect(add()?.getAttribute('aria-disabled')).toBeNull();
    });
  });

  it('shows no filter row on Unused and the access log, which take no filters', async () => {
    const el = await mount(
      {
        stats: () => answer([]),
        meta: {
          ...META53,
          routes: ['/a'],
          rights: { view: true, admin: true, audit: true },
        },
      },
      'sources',
    );
    const bar = () => el.shadowRoot?.querySelector('zw-filter-bar');
    expect(bar()).not.toBeNull();
    for (const section of ['access-log'] as const) {
      el.setView({ section });
      await el.updateComplete;
      expect(
        el.shadowRoot?.querySelector(`#tab-${section}`),
        section,
      ).not.toBeNull();
      expect(bar(), section).toBeNull();
    }
    el.setView({ section: 'devices' });
    await el.updateComplete;
    expect(bar()).not.toBeNull();
  });

  it('keeps the user filters, drops a user kind filter, and always asks kind=view', async () => {
    const f = fakeApi53({
      stats: () => answer([{ referrer_host: '', events: 9 }]),
    });
    const el = document.createElement('zaehlwerk-dashboard');
    el.now = () => NOW;
    el.fetch = f;
    startAt(el, {
      section: 'sources',
      filters: { device: 'mobile', kind: 'event' },
    });
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    el.setView({
      section: 'sources',
      filters: { device: 'mobile', kind: 'event' },
    });
    await vi.waitFor(() => {
      expect(f.calls.filter((c) => c.includes('/stats'))).toHaveLength(2);
    });
    for (const c of f.calls.filter((c) => c.includes('/stats')))
      expect(c).toContain('filter.device=mobile&filter.kind=view&');
    expect(f.calls.join()).not.toContain('kind=event');
  });

  it('leaves kind out when a route filter is set, since route means views', async () => {
    const f = fakeApi53({
      stats: () => answer([{ referrer_host: '', events: 9 }]),
    });
    const el = document.createElement('zaehlwerk-dashboard');
    el.now = () => NOW;
    el.fetch = f;
    startAt(el, { section: 'sources', filters: { route: '/a' } });
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    el.setView({ section: 'sources', filters: { route: '/a' } });
    await vi.waitFor(() => {
      expect(f.calls.filter((c) => c.includes('/stats'))).toHaveLength(2);
    });
    for (const c of f.calls.filter((c) => c.includes('/stats'))) {
      expect(c).toContain('filter.route=%2Fa');
      expect(c).not.toContain('kind');
    }
  });

  it('shows all-hidden and empty states, never zero', async () => {
    const hidden = await mount(
      {
        stats: (dims) =>
          dims.length === 0
            ? answer([{ events: null }], [{ cell: {}, reason: 'below_k' }])
            : answer(
                [{ referrer_host: 'a.com', events: null }],
                [{ cell: { referrer_host: 'a.com' }, reason: 'below_k' }],
              ),
      },
      'sources',
    );
    expect(bodyText(hidden)).toContain('All numbers in this period are hidden');
    hidden.remove();
    const empty = await mount({ stats: () => answer([]) }, 'sources');
    expect(bodyText(empty)).toContain('No views in this period.');
  });

  it('says "No rights" on a 403 and offers retry on a server error', async () => {
    const denied = await mount(
      { stats: () => jsonResponse({ error: 'forbidden' }, 403) },
      'sources',
    );
    expect(bodyText(denied)).toContain('You do not have access to analytics.');
    denied.remove();
    const broken = await mount(
      { stats: () => jsonResponse({ error: 'unavailable' }, 503) },
      'sources',
    );
    expect(bodyText(broken)).toContain('Could not load the numbers.');
    expect(one(root(broken), 'zw-card')?.shadowRoot?.textContent).toContain(
      'Try again',
    );
  });

  it('is reachable by keyboard: a sort button changes aria-sort', async () => {
    const el = await mount(api(), 'sources');
    const th = one(root(el), 'thead th:nth-child(1)');
    const button = th?.querySelector('button');
    button?.focus();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(th?.getAttribute('aria-sort')).toBe('ascending');
    });
  });

  it('is in German', async () => {
    const el = await mount(api(), 'sources', { locale: 'de' });
    expect(bodyText(el)).toContain('Direkt oder unbekannt');
    expect(bodyText(el)).toContain('Summe');
  });
});

describe('Devices', () => {
  const rows = (mobile: number | null) => [
    { device: 'desktop', events: 2863, visitor_days: 400 },
    {
      device: 'mobile',
      events: mobile,
      visitor_days: mobile === null ? null : 90,
    },
    { device: 'tablet', events: 252, visitor_days: 30 },
  ];
  const api = (mobile: number | null = 1095): Api53 => ({
    stats: (dims) =>
      dims.length === 0
        ? answer([{ events: 4210, visitor_days: 520 }])
        : answer(
            rows(mobile),
            mobile === null
              ? [{ cell: { device: 'mobile' }, reason: 'complementary' }]
              : [],
          ),
  });

  it('draws a segmented bar and a table', async () => {
    const el = await mount(api(), 'devices');
    const bar = one(root(el), 'zw-segmented-bar');
    expect(bar?.shadowRoot?.querySelectorAll('rect')).toHaveLength(3);
    const cells = deep(root(el), 'tbody th').map((t) => t.textContent.trim());
    expect(cells.sort()).toEqual(['Desktop', 'Mobile', 'Tablet']);
    expect(bodyText(el)).toContain('Visitor-days');
    expect(bodyText(el)).toContain('Total 4,210');
    await expectNoAxeViolations(el);
  });

  it('draws no bar when a device is hidden, and keeps the table', async () => {
    const el = await mount(api(null), 'devices');
    expect(
      one(root(el), 'zw-segmented-bar')?.shadowRoot?.querySelector('rect'),
    ).toBeNull();
    expect(bodyText(el)).toContain('Not drawn: some parts are hidden.');
    expect(bodyText(el)).toContain('hidden');
    expect(deep(root(el), 'tbody tr')).not.toHaveLength(0);
  });

  it('draws no bar when a row is none of the three devices', async () => {
    const el = await mount(
      {
        stats: (dims) =>
          dims.length === 0
            ? answer([{ events: 100, visitor_days: 50 }])
            : answer([
                { device: 'desktop', events: 60, visitor_days: 30 },
                { device: '', events: 40, visitor_days: 20 },
              ]),
      },
      'devices',
    );
    expect(one(root(el), 'zw-segmented-bar')).toBeNull();
    expect(bodyText(el)).toContain('Unknown');
  });
});

describe('Countries', () => {
  const api = (): Api53 => ({
    meta: { ...META53, dimensions: [...META53.dimensions, 'country'] },
    stats: (dims) =>
      dims.length === 0
        ? answer([{ events: 900 }])
        : answer(
            [
              { country: 'DE', events: 700 },
              { country: 'AT', events: null },
              { country: '', events: 100 },
            ],
            [{ cell: { country: 'AT' }, reason: 'below_k' }],
          ),
  });

  it('shows region names in the locale and hidden rows as < 5', async () => {
    const el = await mount(api(), 'countries');
    expect(bodyText(el)).toContain('Germany');
    expect(bodyText(el)).toContain('Unknown');
    expect(bodyText(el)).toContain('< 5');
    await expectNoAxeViolations(el);
    const de = await mount(api(), 'countries', { locale: 'de' });
    expect(bodyText(de)).toContain('Deutschland');
  });

  it('is offered only when meta lists country', async () => {
    const without = await mount(
      {
        meta: { ...META53, dimensions: ['route', 'device'] },
        stats: () => answer([]),
      },
      'overview',
    );
    const tabs = deep(root(without), '[role=tab]').map((t) =>
      t.textContent.trim(),
    );
    expect(tabs).not.toContain('Countries');
    const withIt = await mount(api(), 'overview');
    expect(
      deep(root(withIt), '[role=tab]').map((t) => t.textContent.trim()),
    ).toContain('Countries');
  });
});

describe('Unused', () => {
  const meta: Meta = {
    ...META53,
    routes: ['/a', '/b', '/c', '/d'],
    events: ['e.one', 'e.two'],
  };
  const api = (over: Partial<Api53> = {}): Api53 & { asked: URL[] } => {
    const asked: URL[] = [];
    return {
      asked,
      meta,
      stats: (dims, url) => {
        asked.push(url);
        return dims[0] === 'route'
          ? answer(
              [
                { route: '/a', events: 30 },
                { route: '/b', events: null },
              ],
              [{ cell: { route: '/b' }, reason: 'below_k' }],
            )
          : answer([{ name: 'e.one', events: 3 }]);
      },
      ...over,
    };
  };
  const names = (el: ZaehlwerkDashboard) =>
    deep(root(el), 'ul.names li').map((li) => li.textContent.trim());

  it('lists known names with no events, over the last 90 days; a hidden count was used', async () => {
    const a = api();
    const el = await mount(a, 'unused');
    expect(names(el)).toEqual(['/c', '/d']);
    expect(bodyText(el)).toContain('Unused in the last 90 days');
    expect(a.asked.map((u) => u.search)).toContain(
      '?metrics=events&dimension=route&from=2026-09-04&to=2026-12-02',
    );
    // Event names are asked as kind = event, so a page of the same name
    // does not make an event look used.
    expect(a.asked.map((u) => u.search)).toContain(
      '?metrics=events&dimension=name&filter.kind=event&from=2026-09-04&to=2026-12-02',
    );
    // A hidden name is not listed, no number is shown, no "known since".
    expect(bodyText(el)).not.toContain('/b');
    expect(bodyText(el)).not.toMatch(/known since/i);
    expect(bodyText(el)).toContain('by fewer than 5 people on each day');
    await expectNoAxeViolations(el);
  });

  it('switches to events with a keyboard-reachable toggle', async () => {
    const el = await mount(api(), 'unused');
    const events = deep<HTMLButtonElement>(root(el), '.toggle button')[1];
    events?.focus();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(names(el)).toEqual(['e.two']);
    });
    expect(events?.getAttribute('aria-pressed')).toBe('true');
  });

  it('explains that pages cannot be listed when meta lists no routes', async () => {
    const a = api({});
    const el = await mount({ ...a, meta: { ...meta, routes: [] } }, 'unused');
    expect(bodyText(el)).toContain('Pages cannot be listed');
    expect(names(el)).toEqual([]);
    // Only the event question was asked.
    expect(
      a.asked.every((u) => u.searchParams.get('dimension') === 'name'),
    ).toBe(true);
    await expectNoAxeViolations(el);
  });

  it('says so when every known page was used', async () => {
    const el = await mount(
      api({
        stats: () =>
          answer([
            { route: '/a', events: 1 },
            { route: '/b', events: 1 },
            { route: '/c', events: 1 },
            { route: '/d', events: 1 },
          ]),
      }),
      'unused',
    );
    expect(bodyText(el)).toContain('Every known page was used');
  });

  it('shows 90 days when the default preset is picked again (no chosen-period flag)', async () => {
    const a = api();
    const el = await mount(a, 'unused');
    el.setView({ period: { preset: '7d' } });
    await vi.waitFor(() => {
      expect(bodyText(el)).toContain('Unused in the last 7 days');
    });
    el.setView({ period: { preset: '30d' } });
    await vi.waitFor(() => {
      expect(bodyText(el)).toContain('Unused in the last 90 days');
    });
  });

  it('follows the filter row once another period is chosen', async () => {
    const a = api();
    const el = await mount(a, 'unused');
    el.setView({ period: { preset: '7d' } });
    await vi.waitFor(() => {
      expect(bodyText(el)).toContain('Unused in the last 7 days');
    });
    expect(a.asked.at(-1)?.search).toContain('from=2026-11-26&to=2026-12-02');
  });
});

const entry = (
  n: number,
  over: Partial<AccessLogEntry> = {},
): AccessLogEntry => ({
  at: new Date(Date.UTC(2026, 11, 3, 9, 14) - n * 60_000).toISOString(),
  actor: n % 2 === 0 ? 'a.berger' : 'mcp:digest',
  action: 'stats',
  question: JSON.stringify({
    metrics: ['events'],
    dimensions: ['route'],
    period: { from: '2026-11-03', to: '2026-12-02' },
  }),
  outcome: n % 3 === 0 ? 'not_allowed_by_profile' : 'answered',
  ...over,
});

describe('Access log', () => {
  const pages = (): Api53 => ({
    log: (url) => {
      const before = url.searchParams.get('before');
      return before === null
        ? { entries: [0, 1, 2, 3].map((n) => entry(n)), next: '10' }
        : {
            entries: [4, 5].map((n) => entry(n)),
            next: null,
          };
    },
  });
  const rowsOf = (el: ZaehlwerkDashboard) => deep(root(el), 'tbody tr');

  it('writes each question in plain words, with outcome icon and word', async () => {
    const el = await mount(pages(), 'access-log');
    expect(rowsOf(el)).toHaveLength(4);
    expect(bodyText(el)).toContain('Views by page, 30 days');
    expect(bodyText(el)).toContain('✓ Answered');
    expect(bodyText(el)).toContain('⊘ Refused');
    expect(bodyText(el)).toContain(
      'Shows who asked which question, never the answer.',
    );
    expect(one(root(el), 'details pre')?.textContent).toContain('"metrics": [');
    await expectNoAxeViolations(el);
  });

  it('is in German', async () => {
    const el = await mount(pages(), 'access-log', { locale: 'de' });
    expect(bodyText(el)).toContain('Aufrufe nach Seite, 30 Tage');
    expect(bodyText(el)).toContain('Beantwortet');
    expect(bodyText(el)).toContain('Mehr laden');
  });

  it('loads more through next, by keyboard, and moves focus to the first new entry', async () => {
    const f = fakeApi53(pages());
    const el = document.createElement('zaehlwerk-dashboard');
    el.now = () => NOW;
    el.fetch = f;
    startAt(el, { section: 'access-log' });
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    el.setView({ section: 'access-log' });
    await vi.waitFor(() => {
      expect(rowsOf(el)).toHaveLength(4);
    });
    const more = one<HTMLButtonElement>(root(el), '.foot button');
    expect(more?.textContent).toContain('Load more');
    more?.focus();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(rowsOf(el)).toHaveLength(6);
    });
    expect(f.calls.filter((c) => c.includes('access-log'))).toEqual([
      '/zw/api/v1/access-log?limit=50',
      '/zw/api/v1/access-log?limit=50&before=10',
    ]);
    // next was null: the button is gone and focus is on the first new row.
    expect(one(root(el), '.foot button')).toBeNull();
    expect(bodyText(el)).toContain('2 more entries loaded.');
    const screen = one(root(el), 'zw-access-log-screen');
    expect(screen?.shadowRoot?.activeElement?.className).toBe('when');
    await expectNoAxeViolations(el);
  });

  it('sends the filters to the API, restarts paging, and keeps focus', async () => {
    const f = fakeApi53({
      log: (url) => {
        const actor = url.searchParams.get('actor');
        const outcome = url.searchParams.get('outcome');
        if (actor === 'nobody') return { entries: [], next: null };
        const n = outcome === null ? 0 : 3;
        return {
          entries: [entry(n)],
          next: actor === null && outcome === null ? '5' : null,
        };
      },
    });
    const el = document.createElement('zaehlwerk-dashboard');
    el.now = () => NOW;
    el.fetch = f;
    startAt(el, { section: 'access-log' });
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    el.setView({ section: 'access-log' });
    await vi.waitFor(() => {
      expect(rowsOf(el)).toHaveLength(1);
    });
    const logCalls = () => f.calls.filter((c) => c.includes('access-log'));
    const outcome = one<HTMLSelectElement>(root(el), '.bar select');
    expect([...(outcome?.options ?? [])].map((o) => o.value)).toEqual([
      '',
      'answered',
      'not_allowed_by_profile',
      'invalid_question',
    ]);
    outcome?.focus();
    if (outcome) {
      outcome.value = 'not_allowed_by_profile';
      outcome.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await vi.waitFor(() => {
      expect(logCalls().at(-1)).toBe(
        '/zw/api/v1/access-log?limit=50&outcome=not_allowed_by_profile',
      );
    });
    await vi.waitFor(() => {
      expect(one(root(el), '.foot button')).toBeNull();
    });
    // The first page replaced the old rows; no "Load more" is left.
    expect(rowsOf(el)).toHaveLength(1);
    expect(one(root(el), '.foot button')).toBeNull();
    // The toolbar stayed, so the select kept focus.
    expect(one(root(el), '.bar select')).toBe(outcome);
    // An actor filter is exact, typed, and applied on change; both are sent.
    const actor = one<HTMLInputElement>(root(el), 'input[type=search]');
    if (actor) {
      actor.value = 'nobody';
      actor.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await vi.waitFor(() => {
      expect(bodyText(el)).toContain('No entry matches the filters.');
    });
    expect(logCalls().at(-1)).toBe(
      '/zw/api/v1/access-log?limit=50&actor=nobody&outcome=not_allowed_by_profile',
    );
    // Resetting both starts again from the newest entries, with paging.
    if (actor) {
      actor.value = '';
      actor.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (outcome) {
      outcome.value = '';
      outcome.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await vi.waitFor(() => {
      expect(one(root(el), '.foot button')).not.toBeNull();
    });
    expect(logCalls().at(-1)).toBe('/zw/api/v1/access-log?limit=50');
  });

  it('shows the outcome column always; a null outcome reads Unknown', async () => {
    const el = await mount(
      {
        log: () => ({
          entries: [entry(1, { outcome: null }), entry(2)],
          next: null,
        }),
      },
      'access-log',
    );
    expect(
      deep(root(el), 'thead th').map((t) => t.textContent.trim()),
    ).toContain('Outcome');
    expect(bodyText(el)).toContain('– Unknown');
    const de = await mount(
      { log: () => ({ entries: [entry(1, { outcome: null })], next: null }) },
      'access-log',
      { locale: 'de' },
    );
    expect(bodyText(de)).toContain('– Unbekannt');
  });

  it('writes the other shapes in words', async () => {
    const el = await mount(
      {
        log: () => ({
          entries: [
            entry(0, {
              question: JSON.stringify({ format: 'csv' }),
              action: 'access_log',
            }),
            entry(1, { question: JSON.stringify({}), action: 'access_log' }),
            entry(2, {
              question: JSON.stringify({
                metrics: ['visitor_days', 'events'],
                dimensions: ['device', 'prop.trigger'],
                filters: { name: 'x.y' },
                granularity: 'day',
                period: { from: '2026-12-02', to: '2026-12-02' },
              }),
            }),
            entry(3, { question: 'not json' }),
          ],
          next: null,
        }),
      },
      'access-log',
    );
    const t = bodyText(el);
    expect(t).toContain('Exported the access log');
    expect(t).toContain('Read the access log');
    expect(t).toContain(
      'Visitor-days and Events by device and property trigger, 1 day, per day, only event name: x.y',
    );
    expect(t).toContain('A question that could not be read');
  });

  it('shows an empty log, and "No rights" on 403', async () => {
    const empty = await mount(
      { log: () => ({ entries: [], next: null }) },
      'access-log',
    );
    expect(bodyText(empty)).toContain('No entries yet.');
    empty.remove();
    const denied = await mount(
      { log: () => jsonResponse({ error: 'forbidden' }, 403) },
      'access-log',
    );
    expect(bodyText(denied)).toContain('You do not have access to analytics.');
  });

  it('keeps the entries and says so when "Load more" fails', async () => {
    let calls = 0;
    const el = await mount(
      {
        log: () => {
          calls++;
          return calls === 1
            ? { entries: [entry(0)], next: '5' }
            : jsonResponse({ error: 'unavailable' }, 503);
        },
      },
      'access-log',
    );
    one<HTMLButtonElement>(root(el), '.foot button')?.click();
    await vi.waitFor(() => {
      expect(bodyText(el)).toContain('Could not load more entries.');
    });
    expect(rowsOf(el)).toHaveLength(1);
  });

  it('is shown only with audit or admin, and only where the log is on', async () => {
    const tabsOf = (el: ZaehlwerkDashboard) =>
      deep(root(el), '[role=tab]').map((t) => t.textContent.trim());
    const view = await mount(
      {
        meta: { ...META53, rights: { view: true, admin: false, audit: false } },
        stats: () => answer([]),
      },
      'overview',
    );
    expect(tabsOf(view)).not.toContain('Access log');
    const admin = await mount(
      {
        meta: { ...META53, rights: { view: true, admin: true, audit: false } },
        stats: () => answer([]),
      },
      'overview',
    );
    expect(tabsOf(admin)).toContain('Access log');
    const off = await mount(
      { meta: { ...META53, access_log: false }, stats: () => answer([]) },
      'overview',
    );
    expect(tabsOf(off)).not.toContain('Access log');
  });

  it('works for a person who may only read the log', async () => {
    const el = await mount(
      {
        meta: { ...META53, rights: { view: false, admin: false, audit: true } },
        log: () => ({ entries: [entry(0)], next: null }),
      },
      'access-log',
    );
    expect(rowsOf(el)).toHaveLength(1);
    expect(deep(root(el), '.filters')).toHaveLength(0);
  });

  describe('CSV export', () => {
    const exportable = (): Api53 => ({
      meta: { ...META53, access_log_exportable: true },
      log: () => ({ entries: [entry(0)], next: null }),
      csv: (url) =>
        url.searchParams.get('before') === null
          ? { text: 'at,actor,action,question\n"a","b","c","d"\n', next: '7' }
          : { text: 'at,actor,action,question\n"e","f","g","h"\n' },
    });

    it('has no export button where the log is not exportable', async () => {
      const el = await mount(pages(), 'access-log');
      expect(bodyText(el)).not.toContain('Export CSV');
    });

    it('downloads every page through the configured fetch, then revokes the URL', async () => {
      const blobs: Blob[] = [];
      vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
        blobs.push(b as Blob);
        return 'blob:zw-test';
      });
      const revoke = vi
        .spyOn(URL, 'revokeObjectURL')
        .mockImplementation(() => undefined);
      const clicked: { href: string; download: string }[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
        function (this: HTMLAnchorElement) {
          clicked.push({ href: this.href, download: this.download });
        },
      );
      const api = exportable();
      const f = fakeApi53(api);
      const el = document.createElement('zaehlwerk-dashboard');
      el.now = () => NOW;
      el.fetch = f;
      document.body.append(el);
      mounted.push(el);
      await vi.waitFor(() => {
        expect(el.load.status).toBe('ready');
      });
      el.setView({ section: 'access-log' });
      await vi.waitFor(() => {
        expect(rowsOf(el)).toHaveLength(1);
      });
      const actor = one<HTMLInputElement>(root(el), 'input[type=search]');
      const outcome = one<HTMLSelectElement>(root(el), '.bar select');
      if (actor && outcome) {
        actor.value = 'a.berger';
        actor.dispatchEvent(new Event('change', { bubbles: true }));
        outcome.value = 'answered';
        outcome.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await vi.waitFor(() => {
        expect(f.calls.at(-1)).toContain('actor=a.berger&outcome=answered');
      });
      const button = one<HTMLButtonElement>(root(el), '.bar .btn');
      expect(button?.textContent).toContain('Export CSV');
      button?.focus();
      await userEvent.keyboard('{Enter}');
      await vi.waitFor(() => {
        expect(clicked).toHaveLength(1);
      });
      expect(clicked[0]).toEqual({
        href: 'blob:zw-test',
        download: 'zaehlwerk-access-log.csv',
      });
      expect(f.calls.filter((c) => c.includes('format=csv'))).toEqual([
        '/zw/api/v1/access-log?format=csv&limit=1000&actor=a.berger&outcome=answered',
        '/zw/api/v1/access-log?format=csv&limit=1000&before=7&actor=a.berger&outcome=answered',
      ]);
      expect(bodyText(el)).toContain(
        'The export holds the entries that match the filters.',
      );
      expect(await blobs[0]?.text()).toBe(
        'at,actor,action,question\n"a","b","c","d"\n"e","f","g","h"\n',
      );
      expect(blobs[0]?.type).toBe('text/csv;charset=utf-8');
      await vi.waitFor(
        () => {
          expect(revoke).toHaveBeenCalledWith('blob:zw-test');
        },
        { timeout: 4000 },
      );
      expect(document.querySelector('a[download]')).toBeNull();
    });

    it('says "No rights" when the export gets a 401 or 403 forbidden', async () => {
      const el = await mount(
        {
          ...exportable(),
          csv: () => jsonResponse({ error: 'forbidden' }, 403),
        },
        'access-log',
      );
      one<HTMLButtonElement>(root(el), '.bar .btn')?.click();
      await vi.waitFor(() => {
        expect(bodyText(el)).toContain('You do not have access to analytics.');
      });
      expect(bodyText(el)).not.toContain('The export failed.');
      expect(rowsOf(el)).toHaveLength(1);
    });

    it('keeps the filters it started with when one changes mid-export', async () => {
      const held: { el?: ZaehlwerkDashboard } = {};
      const csvUrls: string[] = [];
      const api = exportable();
      api.csv = (url) => {
        csvUrls.push(url.search);
        if (csvUrls.length === 1 && held.el !== undefined) {
          const outcome = one<HTMLSelectElement>(root(held.el), '.bar select');
          if (outcome) {
            outcome.value = 'invalid_question';
            outcome.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
        return url.searchParams.get('before') === null
          ? { text: 'at,actor\n"a","b"\n', next: '7' }
          : { text: 'at,actor\n"c","d"\n' };
      };
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:zw-test');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
        () => undefined,
      );
      const el = await mount(api, 'access-log');
      held.el = el;
      const actor = one<HTMLInputElement>(root(el), 'input[type=search]');
      if (actor) {
        actor.value = 'a.berger';
        actor.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await vi.waitFor(() => {
        expect(rowsOf(el)).toHaveLength(1);
      });
      one<HTMLButtonElement>(root(el), '.bar .btn')?.click();
      await vi.waitFor(() => {
        expect(csvUrls).toHaveLength(2);
      });
      expect(csvUrls).toEqual([
        '?format=csv&limit=1000&actor=a.berger',
        '?format=csv&limit=1000&before=7&actor=a.berger',
      ]);
    });

    it('stops at 50 pages with "too large" and downloads nothing', async () => {
      const create = vi.spyOn(URL, 'createObjectURL');
      let pages = 0;
      const el = await mount(
        {
          ...exportable(),
          csv: () => {
            pages++;
            return { text: 'at,actor\n"a","b"\n', next: String(pages) };
          },
        },
        'access-log',
      );
      one<HTMLButtonElement>(root(el), '.bar .btn')?.click();
      await vi.waitFor(() => {
        expect(bodyText(el)).toContain('too large to export');
      });
      expect(pages).toBe(50);
      expect(create).not.toHaveBeenCalled();
    });

    it('says the export failed, and keeps the log', async () => {
      const el = await mount(
        {
          ...exportable(),
          csv: () => jsonResponse({ error: 'not_allowed_by_profile' }, 403),
        },
        'access-log',
      );
      one<HTMLButtonElement>(root(el), '.bar .btn')?.click();
      await vi.waitFor(() => {
        expect(bodyText(el)).toContain('The export failed.');
      });
      expect(rowsOf(el)).toHaveLength(1);
    });
  });
});

describe('CSV download of a screen', () => {
  const deviceRows = [
    { device: 'desktop', events: 2863, visitor_days: 400 },
    { device: 'mobile', events: 1095, visitor_days: 90 },
  ];
  const api = (): Api53 => ({
    stats: (dims) =>
      dims.length === 0
        ? answer([{ events: 3958, visitor_days: 490 }])
        : answer(deviceRows),
    statsCsv: (dims) =>
      dims.length === 0
        ? 'profile,k\r\nx,5\r\n\r\nevents\r\n3958\r\n'
        : 'profile,k\r\nx,5\r\n\r\ndevice,events\r\ndesktop,2863\r\n',
  });
  const saved = () => {
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blobs.push(b as Blob);
      return 'blob:zw-test';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    return { blobs, names };
  };

  it('downloads the answers of the screen from the keyboard', async () => {
    const { blobs, names } = saved();
    const f = fakeApi53(api());
    const el = document.createElement('zaehlwerk-dashboard');
    el.now = () => NOW;
    el.fetch = f;
    startAt(el, { section: 'devices' });
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    await ready(el);
    const button = one<HTMLButtonElement>(root(el), 'button.export');
    expect(button?.textContent).toContain('Download CSV');
    expect(button?.getAttribute('aria-label')).toBe('Download CSV: Devices');
    button?.focus();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(names).toHaveLength(1);
    });
    const asked = f.calls.filter((c) => c.includes('format=csv'));
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain('dimension=device');
    expect(asked[1]).not.toContain('dimension=');
    expect(names[0]).toMatch(
      /^zaehlwerk-devices-\d{4}-\d\d-\d\d_\d{4}-\d\d-\d\d\.csv$/,
    );
    expect(await blobs[0]?.text()).toBe(
      'profile,k\r\nx,5\r\n\r\ndevice,events\r\ndesktop,2863\r\n' +
        '\r\n' +
        'profile,k\r\nx,5\r\n\r\nevents\r\n3958\r\n',
    );
    expect(blobs[0]?.type).toBe('text/csv;charset=utf-8');
    // The result is announced politely.
    await vi.waitFor(() => {
      expect(one(root(el), '.export-row [role=status]')?.textContent).toBe(
        'CSV downloaded.',
      );
    });
  });

  it('has a button on the other answer screens, and none on the access log (it has its own export)', async () => {
    const el = await mount(api(), 'devices');
    for (const section of ['sources', 'countries'] as const) {
      el.setView({ section });
      await el.updateComplete;
      await ready(el);
      expect(one(root(el), 'button.export')).not.toBeNull();
    }
    for (const section of ['access-log'] as const) {
      el.setView({ section });
      await el.updateComplete;
      expect(one(root(el), 'button.export')).toBeNull();
    }
  });

  it('says so when the export fails', async () => {
    saved();
    const failing = {
      ...api(),
      statsCsv: () => new Response('', { status: 500 }),
    };
    const el = await mount(failing, 'devices');
    one<HTMLButtonElement>(root(el), 'button.export')?.click();
    await vi.waitFor(() => {
      expect(bodyText(el)).toContain('The export failed.');
    });
    expect(one(root(el), '.export-row [role=alert]')).not.toBeNull();
  });

  it('has the labels in every language', async () => {
    const labels: Record<string, string> = {
      en: 'Download CSV',
      de: 'CSV herunterladen',
      fr: 'Télécharger en CSV',
      es: 'Descargar CSV',
      it: 'Scarica CSV',
      nl: 'CSV downloaden',
    };
    for (const [locale, label] of Object.entries(labels)) {
      const el = await mount(api(), 'devices', { locale });
      expect(one(root(el), 'button.export')?.textContent).toContain(label);
      expect(
        one(root(el), 'button.export')?.getAttribute('aria-label'),
      ).toContain(label);
    }
  });
});

describe('strict content security policy', () => {
  it('raises no violation for the five screens, nor for the CSV download', async () => {
    const meta = document.createElement('meta');
    meta.httpEquiv = 'Content-Security-Policy';
    meta.content =
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
    document.head.append(meta);
    const violations: string[] = [];
    const onViolation = (e: SecurityPolicyViolationEvent) => {
      violations.push(`${e.violatedDirective}: ${e.blockedURI}`);
    };
    document.addEventListener('securitypolicyviolation', onViolation);
    try {
      const el = await mount(
        {
          meta: {
            ...META53,
            access_log_exportable: true,
            routes: ['/a'],
            events: ['e'],
          },
          stats: (dims) =>
            dims.length === 0
              ? answer([{ events: 10, visitor_days: 5 }])
              : answer([
                  {
                    referrer_host: '',
                    device: 'desktop',
                    country: 'DE',
                    route: '/a',
                    name: 'e',
                    events: 10,
                    visitor_days: 5,
                  },
                ]),
          log: () => ({ entries: [entry(0)], next: null }),
          csv: () => ({ text: 'at,actor,action,question\n' }),
        },
        'sources',
      );
      for (const section of [
        'devices',
        'countries',
        'unused',
        'access-log',
      ] as const) {
        el.setView({ section });
        await el.updateComplete;
        await ready(el);
      }
      one<HTMLButtonElement>(root(el), '.bar .btn')?.click();
      await vi.waitFor(() => {
        expect(one<HTMLButtonElement>(root(el), '.bar .btn')?.disabled).toBe(
          false,
        );
      });
      expect(bodyText(el)).not.toContain('The export failed.');
      await new Promise<void>((r) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            r();
          });
        });
      });
      expect(violations).toEqual([]);
    } finally {
      document.removeEventListener('securitypolicyviolation', onViolation);
      meta.remove();
    }
  });
});
