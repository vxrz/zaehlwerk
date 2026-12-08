import { afterEach, describe, expect, it, vi } from 'vitest';
import './index.js';
import type { ZaehlwerkDashboard } from './dashboard.js';
import type { Meta, StatsAnswer } from './api/types.js';
import { LOCALES, t } from './i18n.js';
import { expectNoAxeViolations } from './test/axe.js';
import { fakeApi, world, type Asked, type FakeApi } from './test/api-fake.js';
import { jsonResponse } from './test/fakes.js';
import type { ZwStatTile } from './ui/stat-tile.js';

const NOW = Date.parse('2026-12-03T10:00:00Z');
const DAY = '2026-12-03';
const THROUGH = '2026-12-03T10:00:00Z';
const mounted: Element[] = [];

/** Today as the API answers it: events only, visitors withheld (decision 0013). */
function todayWorld(hide: boolean) {
  return (a: Asked): StatsAnswer => {
    const out = world(a);
    out.partial_day = { day: DAY, through: THROUGH };
    if (hide) {
      out.suppressed_rows = 'hide';
      // Rows below k are left out, and nothing is listed.
      out.rows = out.rows.filter((r) => !a.metrics.some((m) => r[m] === null));
      out.suppressed = [];
      out.partial = [];
    }
    for (const row of out.rows)
      for (const m of ['visitors', 'visitor_days'])
        if (typeof row[m] === 'number') {
          row[m] = null;
          if (!hide)
            out.suppressed.push({
              cell: Object.fromEntries(
                Object.entries(row).filter(([k]) => !a.metrics.includes(k)),
              ) as Record<string, string>,
              reason: 'partial_day',
            });
        }
    return out;
  };
}

interface Options {
  meta?: Partial<Meta>;
  stats?: (a: Asked) => StatsAnswer | Response;
  attrs?: Record<string, string>;
  now?: () => number;
  autoRefreshMs?: number;
}

async function mount(
  options: Options = {},
): Promise<{ el: ZaehlwerkDashboard; api: FakeApi }> {
  const api = fakeApi({
    meta: { today_through: THROUGH, ...options.meta },
    stats: options.stats ?? todayWorld(false),
  });
  const el = document.createElement('zaehlwerk-dashboard');
  el.setAttribute('period', 'today');
  for (const [k, v] of Object.entries(options.attrs ?? {}))
    el.setAttribute(k, v);
  el.style.width = '1000px';
  el.now = options.now ?? (() => NOW);
  if (options.autoRefreshMs !== undefined)
    el.autoRefreshMs = options.autoRefreshMs;
  el.fetch = api;
  document.body.append(el);
  mounted.push(el);
  await vi.waitFor(() => {
    expect(el.load.status).toBe('ready');
  });
  await settled(el);
  return { el, api };
}

/** Until the screen has stopped asking. */
async function settled(el: ZaehlwerkDashboard) {
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 120));
  await el.updateComplete;
}

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  window.history.replaceState(null, '', window.location.pathname);
});

/** Every match of `selector` in the element's shadow tree and the trees under it. */
function deepAll<E extends Element = Element>(
  root: Element,
  selector: string,
): E[] {
  const out: E[] = [];
  const visit = (node: ParentNode) => {
    out.push(...node.querySelectorAll<E>(selector));
    for (const child of node.querySelectorAll('*'))
      if (child.shadowRoot) visit(child.shadowRoot);
  };
  if (root.shadowRoot) visit(root.shadowRoot);
  return out;
}

/** The text of an element and every shadow tree under it. */
function deepText(root: Element): string {
  const parts: string[] = [];
  const visit = (node: ParentNode) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE)
        parts.push(child.textContent ?? '');
      else if (child instanceof Element) {
        if (child.shadowRoot) visit(child.shadowRoot);
        visit(child);
      }
    }
  };
  if (root.shadowRoot) visit(root.shadowRoot);
  return parts.join(' ').replace(/\s+/g, ' ');
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
const q = <E extends Element = HTMLElement>(
  el: ZaehlwerkDashboard,
  sel: string,
) => el.shadowRoot?.querySelector<E>(sel) ?? null;
const tiles = (el: ZaehlwerkDashboard) =>
  deepAll<ZwStatTile>(el, 'zw-stat-tile');
const metaCalls = (api: FakeApi) =>
  api.calls.filter((c) => c.endsWith('/meta')).length;

describe('the Today period', () => {
  it('is the first preset and asks for the one day, nothing else', async () => {
    const { el, api } = await mount();
    expect(el.currentView.period).toEqual({ preset: 'today' });
    expect(q(el, '#period-button')?.textContent).toContain('Today');
    q(el, '#period-button')?.click();
    await el.updateComplete;
    expect(
      [
        ...(el.shadowRoot?.querySelectorAll('#period-menu button') ?? []),
      ][0]?.textContent.trim(),
    ).toBe('Today');
    expect(api.asked.length).toBeGreaterThan(0);
    expect(api.asked.every((a) => a.from === DAY && a.to === DAY)).toBe(true);
    // One partial day has no trend: it is not asked for.
    expect(api.asked.some((a) => a.granularity !== undefined)).toBe(false);
  });

  it('says it is counted so far, through when, and read when', async () => {
    const { el } = await mount();
    expect(q(el, '[role=status]')?.textContent.trim()).toBe(
      'Today so far: counted through 10:00 AM UTC. Read at 10:00 AM UTC.',
    );
  });

  it('is in the URL fragment with sync-url', async () => {
    window.history.replaceState(null, '', '#section=pages&period=today');
    const { el } = await mount({ attrs: { 'sync-url': '' } });
    expect(el.currentView.period).toEqual({ preset: 'today' });
    expect(window.location.hash).toContain('period=today');
  });

  it('turns comparison off and says why', async () => {
    const { el } = await mount();
    const box = q<HTMLInputElement>(el, '.filters input[type=checkbox]');
    expect(box?.disabled).toBe(true);
    expect(box?.checked).toBe(false);
    expect(q(el, '#compare-hint')?.textContent).toBe(
      'Not available: today is not a whole day yet.',
    );
  });

  it('keeps Unused on its own 90 days', async () => {
    const { el, api } = await mount({
      meta: { routes: ['/a'], events: ['e'] },
      attrs: { sections: 'unused' },
    });
    expect(el.currentView.period).toEqual({ preset: 'today' });
    await vi.waitFor(() => {
      expect(api.asked.length).toBeGreaterThan(0);
    });
    expect(api.asked.every((a) => a.from === '2026-09-04')).toBe(true);
    expect(api.asked.every((a) => a.to === '2026-12-02')).toBe(true);
  });
});

describe.each([
  ['show', false],
  ['hide', true],
])('numbers the API withholds (%s)', (_name, hide) => {
  it('shows events and never a number for visitors', async () => {
    const { el } = await mount({ stats: todayWorld(hide) });
    const [views, events, visitors] = tiles(el);
    expect(views?.value).toEqual({ hidden: false, value: 100 });
    expect(events?.value).toEqual({ hidden: false, value: 50 });
    expect(visitors?.value).toEqual({ hidden: true, reason: 'partial_day' });
    const text = deepText(visitors as Element);
    expect(text).toContain('after day end');
    expect(text).not.toMatch(/\b12\b/);
    // The tile is explained by the existing button, not by a hidden card.
    expect(visitors?.shadowRoot?.querySelector('button.info')?.ariaLabel).toBe(
      'Why are numbers hidden?',
    );
  });

  it('explains it in the existing explanation, only for today', async () => {
    const { el } = await mount({ stats: todayWorld(hide) });
    const [, , visitors] = tiles(el);
    visitors?.shadowRoot
      ?.querySelector<HTMLButtonElement>('button.info')
      ?.click();
    const dialog = q<HTMLDialogElement>(el, '#explain');
    expect(dialog?.open).toBe(true);
    expect(dialog?.textContent).toContain('Visitors are not shown for today');
    dialog?.close();
    el.setView({ period: { preset: '7d' } });
    await el.updateComplete;
    expect(q(el, '#explain')?.textContent).not.toContain(
      'Visitors are not shown for today',
    );
  });

  it('withholds the people of a row in Pages, and says why', async () => {
    const { el } = await mount({
      stats: todayWorld(hide),
      attrs: { sections: 'pages overview' },
    });
    el.setView({ section: 'pages' });
    await settled(el);
    const text = deepText(el);
    expect(text).toContain('after day end');
    // /processes has 55 events of 100 views, and 12 * 0.55 = 7 people that
    // must not be shown.
    expect(text).toContain('55');
    const table = deepAll(el, 'zw-bar-table')[0];
    const rows = (
      table as unknown as {
        rows: { label: string; values: Record<string, unknown> }[];
      }
    ).rows;
    expect(rows.find((r) => r.label === '/processes')?.values).toMatchObject({
      events: { hidden: false, value: 55 },
      visitor_days: { hidden: true, reason: 'partial_day' },
    });
  });
});

describe('refreshing', () => {
  it('waits a minute between reads, then reads everything again', async () => {
    let now = NOW;
    const { el, api } = await mount({ now: () => now, autoRefreshMs: 40 });
    const button = () => q<HTMLButtonElement>(el, '#refresh');
    expect(button()?.disabled).toBe(true);
    expect(
      [...(el.shadowRoot?.querySelectorAll('.filters .muted') ?? [])].map((n) =>
        n.textContent.trim(),
      ),
    ).toContain('Refresh is possible once a minute.');
    // The timer ticks, the minute has not passed: nothing is read.
    await new Promise((r) => setTimeout(r, 200));
    expect(metaCalls(api)).toBe(1);
    const asked = api.asked.length;
    now = NOW + 61_000;
    el.requestUpdate();
    await el.updateComplete;
    expect(button()?.disabled).toBe(false);
    // The next tick reads by itself, with fresh answers and a new read time.
    await vi.waitFor(() => {
      expect(metaCalls(api)).toBe(2);
    });
    await vi.waitFor(() => {
      expect(api.asked.length).toBeGreaterThan(asked);
    });
    await vi.waitFor(() => {
      expect(q(el, '[role=status]')?.textContent).toContain(
        'Read at 10:01 AM UTC.',
      );
    });
  });

  it('refreshes by hand, once, and not twice within the minute', async () => {
    let now = NOW;
    const { el, api } = await mount({ now: () => now });
    now = NOW + 61_000;
    el.requestUpdate();
    await el.updateComplete;
    const button = q<HTMLButtonElement>(el, '#refresh');
    button?.click();
    button?.click();
    await vi.waitFor(() => {
      expect(metaCalls(api)).toBe(2);
    });
    await settled(el);
    expect(metaCalls(api)).toBe(2);
    expect(q<HTMLButtonElement>(el, '#refresh')?.disabled).toBe(true);
    q<HTMLButtonElement>(el, '#refresh')?.click();
    expect(metaCalls(api)).toBe(2);
  });

  it('does not read by itself on another period', async () => {
    let now = NOW;
    const api = fakeApi({ meta: { today_through: THROUGH } });
    const el = document.createElement('zaehlwerk-dashboard');
    el.now = () => now;
    el.autoRefreshMs = 30;
    el.fetch = api;
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    now = NOW + 120_000;
    await new Promise((r) => setTimeout(r, 200));
    expect(metaCalls(api)).toBe(1);
    expect(q(el, '#refresh')).toBeNull();
  });
});

describe('timers', () => {
  const real = [
    'setInterval',
    'clearInterval',
    'setTimeout',
    'clearTimeout',
  ] as const;

  afterEach(() => {
    vi.useRealTimers();
  });

  it('clears the interval and the cooldown on removal and restarts them on reconnect', async () => {
    vi.useFakeTimers({ toFake: [...real] });
    const base = vi.getTimerCount();
    const api = fakeApi({
      meta: { today_through: THROUGH },
      stats: todayWorld(false),
    });
    const el = document.createElement('zaehlwerk-dashboard');
    el.setAttribute('period', 'today');
    el.now = () => NOW;
    el.fetch = api;
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    // Answers have arrived, so the minute is running.
    await vi.waitFor(() => {
      expect(q<HTMLButtonElement>(el, '#refresh')?.disabled).toBe(true);
    });
    const running = vi.getTimerCount();
    expect(running).toBeGreaterThanOrEqual(base + 2);
    el.remove();
    // Both of ours are gone.
    expect(vi.getTimerCount()).toBeLessThanOrEqual(running - 2);
    const removed = vi.getTimerCount();
    document.body.append(el);
    await el.updateComplete;
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(removed + 2);
    el.remove();
    expect(vi.getTimerCount()).toBeLessThanOrEqual(removed);
  });

  it('keeps reading by itself after the element was moved', async () => {
    let now = NOW;
    const { el, api } = await mount({ now: () => now, autoRefreshMs: 40 });
    const parent = document.createElement('div');
    document.body.append(parent);
    mounted.push(parent);
    parent.append(el);
    await el.updateComplete;
    now = NOW + 61_000;
    await vi.waitFor(() => {
      expect(metaCalls(api)).toBe(2);
    });
  });
});

describe('a refresh', () => {
  it('keeps the numbers on screen while the new answers are on their way', async () => {
    let now = NOW;
    let gate = false;
    let hold: (() => void) | undefined;
    const api = fakeApi({
      meta: { today_through: THROUGH },
      stats: todayWorld(false),
    });
    const el = document.createElement('zaehlwerk-dashboard');
    el.setAttribute('period', 'today');
    el.now = () => now;
    el.fetch = (url, init) =>
      gate && url.includes('/stats')
        ? new Promise<Response>((resolve) => {
            const go = () => {
              resolve(api(url, init));
            };
            const before = hold;
            hold = () => {
              before?.();
              go();
            };
          })
        : api(url, init);
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    await settled(el);
    const stateOf = () =>
      deepAll<HTMLElement & { state: string }>(el, 'zw-card').map(
        (c) => c.state,
      );
    expect(stateOf()).not.toContain('loading');
    now = NOW + 61_000;
    el.requestUpdate();
    await el.updateComplete;
    gate = true;
    q<HTMLButtonElement>(el, '#refresh')?.click();
    await vi.waitFor(() => {
      expect(stateOf()).toContain('refetching');
    });
    expect(stateOf()).not.toContain('loading');
    expect(tiles(el)).toHaveLength(3);
    // The read time moves when answers arrive, not when the click happened.
    expect(q(el, '[role=status]')?.textContent).toContain(
      'Read at 10:00 AM UTC.',
    );
    gate = false;
    now = NOW + 62_000;
    hold?.();
    await vi.waitFor(() => {
      expect(q(el, '[role=status]')?.textContent).toContain(
        'Read at 10:01 AM UTC.',
      );
    });
  });
});

describe('before today has numbers', () => {
  it('says so, asks nothing, and shows no zero (an hourly profile)', async () => {
    const { el, api } = await mount({
      meta: {
        today_through: '2026-12-02T23:00:00Z',
        granularities: ['day', 'hour'],
      },
      now: () => Date.parse('2026-12-03T00:30:00Z'),
    });
    const text = deepText(el);
    expect(text).toContain(
      'Today has no numbers yet. They appear after the first full hour has been read, from 01:05 AM UTC.',
    );
    expect(api.asked).toEqual([]);
    expect(q(el, '[role=status]')).toBeNull();
    expect(deepAll(el, 'zw-stat-tile')).toEqual([]);
  });

  it('says so for a profile that answers whole days only', async () => {
    const { el, api } = await mount({
      meta: { today_through: '2026-12-03T00:00:00Z' },
    });
    expect(deepText(el)).toContain(
      'This profile shows whole days only, so today has no numbers.',
    );
    expect(api.asked).toEqual([]);
  });
});

describe('503 unavailable', () => {
  it('has its own state with a retry that asks again', async () => {
    let fail = true;
    const { el } = await mount({
      stats: (a) =>
        fail
          ? jsonResponse({ error: 'unavailable' }, 503)
          : todayWorld(false)(a),
    });
    const cards = deepAll<HTMLElement & { state: string }>(el, 'zw-card');
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((c) => c.state === 'unavailable')).toBe(true);
    expect(deepText(el)).toContain(
      'The numbers could not be read just now. Please try again in a moment.',
    );
    expect(deepText(el)).not.toContain('Could not load the numbers.');
    fail = false;
    cards[0]?.shadowRoot
      ?.querySelector<HTMLButtonElement>('.state button')
      ?.click();
    await vi.waitFor(() => {
      expect(cards[0]?.state).toBe('ready');
    });
  });
});

describe('accessibility', () => {
  it.each(['light', 'dark'])('has no axe violations in %s', async (theme) => {
    const { el } = await mount({ attrs: { theme } });
    await expectNoAxeViolations(el);
    tiles(el)[2]
      ?.shadowRoot?.querySelector<HTMLButtonElement>('button.info')
      ?.click();
    await el.updateComplete;
    await expectNoAxeViolations(el);
    q<HTMLDialogElement>(el, '#explain')?.close();
    el.setView({ section: 'pages' });
    await settled(el);
    await expectNoAxeViolations(el);
  });

  it.each(['light', 'dark'])(
    'has no axe violations in %s while it has no numbers yet',
    async (theme) => {
      const { el } = await mount({
        attrs: { theme },
        meta: { today_through: '2026-12-02T23:00:00Z' },
        now: () => Date.parse('2026-12-03T00:30:00Z'),
      });
      await expectNoAxeViolations(el);
    },
  );

  it.each(['light', 'dark'])(
    'has no axe violations in %s with the 503 state',
    async (theme) => {
      const { el } = await mount({
        attrs: { theme },
        stats: () => jsonResponse({ error: 'unavailable' }, 503),
      });
      await expectNoAxeViolations(el);
    },
  );
});

describe.each(LOCALES)('in %s', (locale) => {
  it('speaks the view in its own language, and passes axe in dark', async () => {
    const { el } = await mount({ attrs: { locale, theme: 'dark' } });
    expect(q(el, '#period-button')?.textContent).toContain(
      t(locale, 'period_today'),
    );
    expect(q(el, '#refresh')?.textContent.trim()).toBe(t(locale, 'refresh'));
    expect(q(el, '[role=status]')?.textContent).toContain(
      t(locale, 'today_status', { through: '§', read: '§' }).split('§')[0],
    );
    expect(q(el, '#compare-hint')?.textContent).toBe(
      t(locale, 'compare_today'),
    );
    expect(deepText(tiles(el)[2] as Element)).toContain(
      t(locale, 'partial_day'),
    );
    await expectNoAxeViolations(el);
  });
});
