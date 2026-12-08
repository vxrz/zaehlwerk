import { userEvent } from 'vitest/browser';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectNoAxeViolations } from '../test/axe.js';
import type {
  ZwBarTable,
  ZwCard,
  ZwLineChart,
  ZwSparkline,
  ZwSegmentedBar,
  ZwStatTile,
} from './index.js';
import type { Num } from './base.js';
import { cleanup, mount, setup } from './fixture.js';

beforeAll(setup);
afterEach(cleanup);

const v = (value: number, partial = false): Num => ({
  hidden: false,
  value,
  partial,
});
const below: Num = { hidden: true, reason: 'below_k' };
const compl: Num = { hidden: true, reason: 'complementary' };

const root = (el: Element) => el.shadowRoot as ShadowRoot;
const text = (el: Element, sel: string) =>
  root(el).querySelector(sel)?.textContent.replace(/\s+/g, ' ').trim();
const rowLabels = (el: Element) =>
  [...root(el).querySelectorAll('tbody th[scope=row]')].map((r) =>
    r.textContent.replace(/[▸▾\s]+/g, ' ').trim(),
  );

describe('stat tile', () => {
  const tile = async (props: Partial<ZwStatTile>) => {
    const el = mount<ZwStatTile>('zw-stat-tile', { label: 'Views', ...props });
    await el.updateComplete;
    return el;
  };

  it('shows the change with an arrow and a sign when both are visible', async () => {
    const el = await tile({ value: v(112), previous: v(100) });
    expect(text(el, '.change')).toBe('↑ +12% vs previous period');
    const down = await tile({ value: v(97), previous: v(100) });
    expect(text(down, '.change')).toContain('↓ -3%');
  });

  it.each([
    ['hidden value', below, v(100)],
    ['hidden previous', v(100), compl],
    ['partial value', v(100, true), v(100)],
    ['partial previous', v(100), v(100, true)],
    ['previous of zero', v(5), v(0)],
  ])('shows no change for a %s', async (_n, value, previous) => {
    const el = await tile({ value, previous });
    expect(root(el).querySelector('.change [aria-hidden]')?.textContent).toBe(
      '–',
    );
    expect(text(el, '.change')).not.toMatch(/%/);
  });

  it('shows a hidden value as < k, never as zero, with an explaining button', async () => {
    const el = await tile({ value: below, k: 5 });
    expect(text(el, '.value')).toContain('< 5');
    expect(text(el, '.value')).not.toMatch(/\b0\b/);
    let explained = 0;
    el.addEventListener('zw-explain', () => explained++);
    root(el).querySelector<HTMLButtonElement>('button.info')?.click();
    expect(explained).toBe(1);
  });

  it('marks a partial value with a symbol and text, and has no axe violations', async () => {
    const el = await tile({
      value: v(1234, true),
      previous: v(1),
      locale: 'de',
    });
    expect(text(el, '.value')).toBe('1.234◐ einige Tage ausgeblendet');
    await expectNoAxeViolations(el);
  });
});

describe('bar table', () => {
  const columns = [
    { key: 'views', label: 'Views' },
    { key: 'visitors', label: 'Visitors' },
  ];
  const rows = [
    { key: 'a', label: '/a', values: { views: v(50), visitors: v(5) } },
    { key: 'h', label: '/hidden', values: { views: below, visitors: below } },
    { key: 'b', label: '/b', values: { views: v(200, true), visitors: v(9) } },
    { key: 'c', label: '/c', values: { views: v(100), visitors: compl } },
  ];
  const table = async (width = '700px') => {
    const el = mount<ZwBarTable>(
      'zw-bar-table',
      { caption: 'Top pages', labelHeading: 'Page', columns, rows },
      width,
    );
    await el.updateComplete;
    return el;
  };
  const sortBy = async (el: ZwBarTable, label: string) => {
    root(el)
      .querySelector<HTMLButtonElement>(
        `th button[aria-label="Sort by ${label}"]`,
      )
      ?.click();
    await el.updateComplete;
  };

  it('is a real table and sorts by the main column, hidden rows last', async () => {
    const el = await table();
    expect(root(el).querySelector('table')).not.toBeNull();
    expect(rowLabels(el)).toEqual(['/b', '/c', '/a', '/hidden']);
    await sortBy(el, 'Views'); // toggles to ascending
    expect(rowLabels(el)).toEqual(['/a', '/c', '/b', '/hidden']);
    expect(
      root(el).querySelector('th[aria-sort=ascending]')?.textContent,
    ).toContain('Views');
  });

  it('sorts by another column and by label, keeping hidden rows last', async () => {
    const el = await table();
    await sortBy(el, 'Visitors');
    // Hidden rows keep their input order, after the visible ones.
    expect(rowLabels(el)).toEqual(['/b', '/a', '/hidden', '/c']);
    await sortBy(el, 'Page');
    expect(rowLabels(el)).toEqual(['/a', '/b', '/c', '/hidden']);
  });

  it('shows < k or hidden with a hatched stub and no bar for hidden rows', async () => {
    const el = await table();
    const cells = [...root(el).querySelectorAll('tbody tr:not(.detail)')];
    const last = cells[3] as HTMLElement;
    expect(last.textContent).toContain('< 5');
    expect(last.querySelector('.bar')).toBeNull();
    expect(last.querySelector('.stub.hatch')).not.toBeNull();
    expect(cells[1]?.textContent).toContain('hidden'); // /c visitors
  });

  const widths = (el: Element) =>
    [...root(el).querySelectorAll('.bar > svg')].map((b) =>
      b.getAttribute('width'),
    );
  const visibleRows = rows.filter((r) => !r.values.views.hidden);

  it('scales bars to the largest visible value when no row is hidden', async () => {
    const el = await table();
    el.rows = visibleRows;
    await el.updateComplete;
    expect(widths(el)).toEqual(['100%', '50%', '25%']);
    const partial = root(el).querySelectorAll('.partial');
    expect(partial).toHaveLength(1);
    expect(partial[0]?.textContent).toContain('some days hidden');
    expect(root(el).querySelector('.foot')).toBeNull();
  });

  it('scales bars to the API total when a row is hidden', async () => {
    const el = await table();
    el.total = v(1000);
    await el.updateComplete;
    expect(widths(el)).toEqual(['20%', '10%', '5%']);
  });

  it('draws no bars when a row is hidden and there is no usable total', async () => {
    const el = await table();
    expect(widths(el)).toEqual([]);
    expect(root(el).querySelectorAll('.stub.hatch')).toHaveLength(1);
    expect(text(el, 'tbody')).toContain('200');
    el.total = below;
    await el.updateComplete;
    expect(widths(el)).toEqual([]);
  });

  it('shows the total from the API and a note that it includes hidden rows', async () => {
    const el = await table();
    expect(root(el).querySelector('.foot')).toBeNull(); // no total, no note
    el.total = v(999);
    await el.updateComplete;
    expect(text(el, 'tfoot')).toBe('Total 999');
    expect(text(el, '.foot')).toBe('The total includes hidden rows.');
  });

  it('keeps all columns at 700 px and expands rows below 600 px', async () => {
    const wide = await table();
    expect(
      getComputedStyle(root(wide).querySelector('.extra') as Element).display,
    ).not.toBe('none');
    expect(
      getComputedStyle(root(wide).querySelector('td.exp') as Element).display,
    ).toBe('none');
    cleanup();
    const el = await table('400px');
    const extra = root(el).querySelector('td.extra') as Element;
    expect(getComputedStyle(extra).display).toBe('none');
    const btn = root(el).querySelector<HTMLButtonElement>('.expander');
    expect(btn?.getAttribute('aria-expanded')).toBe('false');
    const detail = root(el).querySelector('.detail') as Element;
    expect(getComputedStyle(detail).display).toBe('none');
    btn?.click();
    await el.updateComplete;
    expect(btn?.getAttribute('aria-expanded')).toBe('true');
    expect(getComputedStyle(detail).display).toBe('table-row');
    expect(detail.textContent).toContain('Visitors');
    await expectNoAxeViolations(el);
  });

  it('has no axe violations wide and in German', async () => {
    const el = await table();
    await expectNoAxeViolations(el);
    el.locale = 'de';
    await el.updateComplete;
    await expectNoAxeViolations(el);
  });
});

describe('segmented bar', () => {
  const bar = async (segments: ZwSegmentedBar['segments']) => {
    const el = mount<ZwSegmentedBar>('zw-segmented-bar', { segments });
    await el.updateComplete;
    return el;
  };

  it('draws proportional segments separated by a 2 px stroke', async () => {
    const el = await bar([
      { label: 'Desktop', value: v(75) },
      { label: 'Phone', value: v(25) },
    ]);
    const rects = [...root(el).querySelectorAll('rect')];
    expect(rects).toHaveLength(2);
    // SVG elements, not unknown HTML ones (which render 0 px wide).
    for (const r of rects)
      expect(r.namespaceURI).toBe('http://www.w3.org/2000/svg');
    const w = rects.map((r) => r.getBoundingClientRect().width);
    expect(w[1]).toBeGreaterThan(10);
    expect(w[0]).toBeCloseTo(3 * (w[1] as number), 1);
    // The gap is a real 2 px surface stroke, not a stretched viewBox.
    for (const r of rects) {
      expect(getComputedStyle(r).strokeWidth).toBe('2px');
    }
    expect(root(el).querySelector('svg')?.hasAttribute('viewBox')).toBe(false);
    expect(text(el, 'ul')).toBe('Desktop: 75 Phone: 25');
    await expectNoAxeViolations(el);
  });

  it('is not drawn when any segment is hidden', async () => {
    const el = await bar([
      { label: 'Desktop', value: v(75) },
      { label: 'Phone', value: below },
    ]);
    expect(root(el).querySelector('svg')).toBeNull();
    expect(text(el, '[role=status]')).toBe('Not drawn: some parts are hidden.');
    expect(text(el, 'ul')).toContain('Phone: < 5');
    await expectNoAxeViolations(el);
  });
});

describe('card', () => {
  const card = async (props: Partial<ZwCard>) => {
    const child = document.createElement('p');
    child.textContent = 'content';
    const el = mount<ZwCard>(
      'zw-card',
      { heading: 'Views per day', ...props },
      '500px',
      child,
    );
    await el.updateComplete;
    return el;
  };
  const events = (el: Element, names: string[]) => {
    const seen: string[] = [];
    for (const n of names) el.addEventListener(n, () => seen.push(n));
    return seen;
  };

  it('shows the slot only when ready or refetching', async () => {
    const el = await card({});
    expect(root(el).querySelector('slot')).not.toBeNull();
    for (const state of ['loading', 'error', 'no-rights', 'refused'] as const) {
      el.state = state;
      await el.updateComplete;
      expect(root(el).querySelector('slot'), state).toBeNull();
    }
  });

  it('keeps its heading and marks loading with aria-busy', async () => {
    const el = await card({ state: 'loading' });
    expect(text(el, 'h3')).toBe('Views per day');
    expect(root(el).querySelector('section')?.getAttribute('aria-busy')).toBe(
      'true',
    );
    expect(text(el, '[role=status]')).toBe('Loading…');
  });

  it('refetches with a progress line, and "Updating…" after one second', async () => {
    vi.useFakeTimers();
    try {
      const el = await card({ state: 'refetching' });
      expect(root(el).querySelector('.progress')).not.toBeNull();
      expect(root(el).querySelector('slot')).not.toBeNull();
      expect(root(el).querySelector('.updating')).toBeNull();
      vi.advanceTimersByTime(1000);
      await el.updateComplete;
      expect(text(el, '.updating')).toBe('Updating…');
      el.state = 'ready';
      await el.updateComplete;
      expect(root(el).querySelector('.updating')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('words each empty state and raises the button events', async () => {
    const el = await card({
      state: 'empty-install',
      nextClose: Date.parse('2026-12-04T00:14:00Z'),
    });
    expect(text(el, '.state')).toContain('No numbers yet.');
    expect(text(el, '.state')).toContain('Next day close: Dec 4');
    const seen = events(el, [
      'zw-last-data',
      'zw-explain',
      'zw-reset',
      'zw-retry',
    ]);
    el.state = 'empty-period';
    el.canJump = true;
    await el.updateComplete;
    expect(text(el, '.state')).toContain('No views in this period.');
    root(el).querySelector('button')?.click();
    el.state = 'all-hidden';
    await el.updateComplete;
    expect(text(el, '.state p')).toBe(
      'All numbers in this period are hidden: fewer than 5 people on each day.',
    );
    root(el).querySelector('button')?.click();
    el.state = 'refused';
    el.message = 'This profile does not answer questions by hour';
    await el.updateComplete;
    expect(text(el, '[role=alert]')).toBe(el.message);
    root(el).querySelector('button')?.click();
    el.state = 'error';
    await el.updateComplete;
    expect(text(el, '[role=alert]')).toBe('Could not load the numbers.');
    root(el).querySelector('button')?.click();
    expect(seen).toEqual([
      'zw-last-data',
      'zw-explain',
      'zw-reset',
      'zw-retry',
    ]);
  });

  it('says a 503 can be asked again, with a retry button', async () => {
    const el = await card({ state: 'unavailable' });
    expect(text(el, '[role=alert]')).toBe(
      'The numbers could not be read just now. Please try again in a moment.',
    );
    const seen: string[] = [];
    el.addEventListener('zw-retry', () => seen.push('zw-retry'));
    root(el).querySelector('button')?.click();
    expect(seen).toEqual(['zw-retry']);
  });

  it.each([
    'ready',
    'loading',
    'refetching',
    'empty-install',
    'empty-period',
    'all-hidden',
    'refused',
    'no-rights',
    'unavailable',
    'error',
  ] as const)('has no axe violations in state %s', async (state) => {
    const el = await card({
      state,
      message: 'Refused',
      canJump: true,
    });
    await expectNoAxeViolations(el);
  });
});

describe('strict content security policy', () => {
  it('raises no securitypolicyviolation when every primitive renders under the core policy', async () => {
    const meta = document.createElement('meta');
    meta.httpEquiv = 'Content-Security-Policy';
    meta.content =
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'";
    document.head.append(meta);
    const violations: string[] = [];
    const onViolation = (e: SecurityPolicyViolationEvent) => {
      violations.push(`${e.violatedDirective}: ${e.blockedURI}`);
    };
    document.addEventListener('securitypolicyviolation', onViolation);
    try {
      const els: (
        | ZwBarTable
        | ZwCard
        | ZwLineChart
        | ZwSegmentedBar
        | ZwSparkline
        | ZwStatTile
      )[] = [
        mount<ZwCard>('zw-card', { heading: 'Card', state: 'refetching' }),
        mount<ZwStatTile>('zw-stat-tile', {
          label: 'Views',
          value: v(3, true),
          previous: below,
        }),
        mount<ZwBarTable>('zw-bar-table', {
          total: v(100),
          labelHeading: 'Page',
          columns: [{ key: 'a', label: 'A' }],
          rows: [
            { key: 'x', label: 'x', values: { a: v(4) } },
            { key: 'y', label: 'y', values: { a: below } },
          ],
        }),
        mount<ZwSegmentedBar>('zw-segmented-bar', {
          segments: [
            { label: 'a', value: v(1) },
            { label: 'b', value: v(2) },
          ],
        }),
      ];
      const chart = mount<ZwLineChart>('zw-line-chart', {
        label: 'Views',
        unit: 'views',
        series: [v(4), v(8), below, v(6), v(9)].map((value, i) => ({
          at: `2026-11-0${String(i + 1)}`,
          value,
        })),
        comparison: [v(3), v(5), v(4), v(7), v(2)].map((value, i) => ({
          at: `2026-10-0${String(i + 1)}`,
          value,
        })),
      });
      const spark = mount<ZwSparkline>('zw-sparkline', {
        values: [v(1), v(3), below, v(2)],
      });
      els.push(chart, spark);
      await Promise.all(els.map((e) => e.updateComplete));
      // The bar is an SVG rect: no style attribute, which this policy blocks.
      expect(root(els[2] as Element).querySelector('[style]')).toBeNull();
      expect(
        root(els[2] as Element)
          .querySelector('.bar rect')
          ?.getBoundingClientRect().width,
      ).toBeGreaterThan(0);
      expect(
        getComputedStyle(
          root(els[2] as Element).querySelector('.stub') as Element,
        ).backgroundImage,
      ).toContain('repeating-linear-gradient');
      // The chart: real geometry, and a tooltip positioned through the CSSOM.
      const pathBox = (e: Element, sel: string) =>
        root(e).querySelector(sel)?.getBoundingClientRect();
      expect(pathBox(chart, 'path.line')?.width).toBeGreaterThan(100);
      expect(pathBox(chart, 'rect.band')?.width).toBeGreaterThan(5);
      expect(pathBox(spark, 'path')?.width).toBeGreaterThan(20);
      expect(
        getComputedStyle(root(chart).querySelector('path.compare') as Element)
          .strokeDasharray,
      ).not.toBe('none');
      const group = root(chart).querySelector<HTMLElement>('.group');
      group?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
      );
      await chart.updateComplete;
      const tipAt = () =>
        (
          root(chart).querySelector('.tip') as HTMLElement
        ).getBoundingClientRect();
      const first = tipAt();
      group?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      );
      await chart.updateComplete;
      expect(first.width).toBeGreaterThan(100);
      expect(tipAt().left).toBeGreaterThan(first.left + 50);
      // Only the tooltip carries a style attribute, written by the CSSOM.
      expect(
        [...root(chart).querySelectorAll('[style]')].map((n) => n.className),
      ).toEqual(['tip']);
      expect(root(spark).querySelector('[style]')).toBeNull();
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

describe('stat tile edge cases', () => {
  it('shows a neutral placeholder and no change until a value is set', async () => {
    const el = mount<ZwStatTile>('zw-stat-tile', {
      label: 'Views',
      previous: v(5),
    });
    await el.updateComplete;
    expect(text(el, '.value')).toBe('–');
    expect(text(el, '.value')).not.toMatch(/0/);
    expect(root(el).querySelector('.change')).toBeNull();
    await expectNoAxeViolations(el);
    el.value = v(7);
    await el.updateComplete;
    expect(text(el, '.value')).toBe('7');
  });

  it('shows no arrow for a change that rounds to 0 %', async () => {
    const el = mount<ZwStatTile>('zw-stat-tile', {
      label: 'Views',
      value: v(10002),
      previous: v(10000),
    });
    await el.updateComplete;
    expect(text(el, '.change')).toBe('0% vs previous period');
    expect(root(el).querySelector('.change [aria-hidden]')?.textContent).toBe(
      '',
    );
  });
});

describe('keyboard', () => {
  const columns = [
    { key: 'views', label: 'Views' },
    { key: 'visitors', label: 'Visitors' },
  ];
  const rows = [
    { key: 'a', label: '/a', values: { views: v(50), visitors: v(5) } },
    { key: 'b', label: '/b', values: { views: v(200), visitors: v(9) } },
    { key: 'h', label: '/h', values: { views: below, visitors: below } },
  ];
  const table = async (props: Partial<ZwBarTable>, width = '700px') => {
    const el = mount<ZwBarTable>(
      'zw-bar-table',
      { caption: 'Pages', labelHeading: 'Page', columns, rows, ...props },
      width,
    );
    await el.updateComplete;
    return el;
  };
  const active = (el: Element) =>
    root(el).activeElement?.getAttribute('aria-label') ?? null;
  const sortHeader = (el: Element, label: string) =>
    root(el).querySelector<HTMLButtonElement>(
      `th button[aria-label="Sort by ${label}"]`,
    ) as HTMLButtonElement;

  it.each(['{Enter}', ' '])('sorts a header with the key %j', async (k) => {
    const el = await table({});
    const th = () =>
      root(el).querySelector('th[aria-sort]:not([aria-sort=none])');
    expect(th()?.textContent).toContain('Views');
    sortHeader(el, 'Page').focus();
    await userEvent.keyboard(k);
    await el.updateComplete;
    expect(th()?.textContent).toContain('Page');
    expect(th()?.getAttribute('aria-sort')).toBe('ascending');
    await userEvent.keyboard(k);
    await el.updateComplete;
    expect(th()?.getAttribute('aria-sort')).toBe('descending');
    expect(rowLabels(el)).toEqual(['/h', '/b', '/a']);
  });

  it.each(['{Enter}', ' '])(
    'expands a narrow row with the key %j',
    async (k) => {
      const el = await table({}, '400px');
      const btn = root(el).querySelector<HTMLButtonElement>('.expander');
      btn?.focus();
      await userEvent.keyboard(k);
      await el.updateComplete;
      expect(btn?.getAttribute('aria-expanded')).toBe('true');
      const detail = root(el).getElementById(
        btn?.getAttribute('aria-controls') ?? '',
      );
      expect(detail?.classList.contains('detail')).toBe(true);
      expect(getComputedStyle(detail as Element).display).toBe('table-row');
      await userEvent.keyboard(k);
      await el.updateComplete;
      expect(btn?.getAttribute('aria-expanded')).toBe('false');
    },
  );

  it('tabs through the sort buttons wide, and through expanders narrow', async () => {
    const wide = await table({});
    sortHeader(wide, 'Page').focus();
    const seen = [active(wide)];
    for (let i = 0; i < 2; i++) {
      await userEvent.tab();
      seen.push(active(wide));
    }
    expect(seen).toEqual(['Sort by Page', 'Sort by Views', 'Sort by Visitors']);
    await userEvent.tab(); // no hidden expander is a tab stop
    expect(active(wide)).toBe('Why are numbers hidden?');
    cleanup();

    const el = await table({}, '400px');
    sortHeader(el, 'Page').focus();
    const order = [active(el)];
    for (let i = 0; i < 6; i++) {
      await userEvent.tab();
      order.push(active(el));
    }
    expect(order).toEqual([
      'Sort by Page',
      'Sort by Views',
      'Show details for /b',
      'Show details for /a',
      'Why are numbers hidden?',
      'Show details for /h',
      null,
    ]);
  });

  it('names the table and the label column when none is given', async () => {
    const el = await table({ caption: '', labelHeading: '' });
    expect(text(el, 'caption')).toBe('Table');
    expect(sortHeader(el, 'Name')).not.toBeNull();
    await expectNoAxeViolations(el);
  });
});

describe('card focus and timer', () => {
  it('moves focus to the heading when the focused button goes away', async () => {
    const el = mount<ZwCard>('zw-card', {
      heading: 'Views per day',
      state: 'error',
    });
    await el.updateComplete;
    const btn = root(el).querySelector<HTMLButtonElement>('button');
    btn?.focus();
    expect(root(el).activeElement).toBe(btn);
    el.state = 'refetching';
    await el.updateComplete;
    expect(root(el).activeElement).toBe(root(el).querySelector('h3'));
    // Focus elsewhere is left alone.
    (document.activeElement as HTMLElement | null)?.blur();
    el.state = 'ready';
    await el.updateComplete;
    expect(root(el).activeElement).toBeNull();
  });

  it('clears the Updating timer on disconnect and restarts it on connect', async () => {
    vi.useFakeTimers();
    try {
      const el = mount<ZwCard>('zw-card', { state: 'refetching' });
      await el.updateComplete;
      el.remove();
      vi.advanceTimersByTime(2000);
      expect(el.showUpdating).toBe(false);
      document.body.append(el);
      await el.updateComplete;
      vi.advanceTimersByTime(1000);
      await el.updateComplete;
      expect(el.showUpdating).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('bar table: text columns and openable rows', () => {
  const table = async (props: Partial<ZwBarTable>) => {
    const el = mount<ZwBarTable>('zw-bar-table', {
      columns: [
        { key: 'a', label: 'Views' },
        { key: 'change', label: 'Change', text: true },
      ],
      ...props,
    });
    await el.updateComplete;
    return el;
  };

  it('shows ready-made text, "–" with its reason, and sorts only the numbers', async () => {
    const el = await table({
      rows: [
        {
          key: 'x',
          label: 'x',
          values: { a: v(10) },
          texts: { change: { text: '↑ +18%' } },
        },
        {
          key: 'y',
          label: 'y',
          values: { a: v(5) },
          texts: { change: { text: '–', hint: 'A number is hidden' } },
        },
        { key: 'z', label: 'z', values: { a: v(1) } },
      ],
    });
    const cells = [...root(el).querySelectorAll('td.extra')].map((c) =>
      c.textContent.replace(/\s+/g, ' ').trim(),
    );
    expect(cells).toEqual(['↑ +18%', '–A number is hidden', '–']);
    // The change column has no sort button.
    expect(root(el).querySelectorAll('th.extra button')).toHaveLength(0);
    expect(root(el).querySelectorAll('th button')).toHaveLength(2);
    await expectNoAxeViolations(el);
  });

  it('makes a label a button that raises zw-open with the key', async () => {
    const el = await table({
      rows: [
        { key: '/a', label: '/a', values: { a: v(1) }, open: true },
        { key: '/b', label: '/b', values: { a: v(2) } },
      ],
    });
    const opened: string[] = [];
    el.addEventListener('zw-open', (e) => {
      opened.push((e as CustomEvent<string>).detail);
    });
    const buttons =
      root(el).querySelectorAll<HTMLButtonElement>('button.rowlink');
    expect(buttons).toHaveLength(1);
    buttons[0]?.focus();
    await userEvent.keyboard('{Enter}');
    expect(opened).toEqual(['/a']);
  });
});
