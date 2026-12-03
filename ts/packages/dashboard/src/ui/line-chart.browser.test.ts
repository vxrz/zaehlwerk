import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { expectNoAxeViolations } from '../test/axe.js';
import type { ZwLineChart, ZwSparkline, ZwStatTile } from './index.js';
import type { Num } from './base.js';
import type { ChartPoint } from './line-chart.js';
import { cleanup, mount, setup } from './fixture.js';

beforeAll(setup);
afterEach(cleanup);

const v = (value: number): Num => ({ hidden: false, value });
const below: Num = { hidden: true, reason: 'below_k' };
const compl: Num = { hidden: true, reason: 'complementary' };

const day = (i: number) =>
  new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10);
const points = (vals: Num[], offset = 0): ChartPoint[] =>
  vals.map((value, i) => ({ at: day(i + offset), value }));

// Hidden: days 3 and 4 (below k) and day 7 (complementary).
const VALUES = [
  v(10),
  v(20),
  v(15),
  below,
  below,
  v(30),
  v(25),
  compl,
  v(40),
  v(35),
];
const PREVIOUS = [
  v(8),
  v(12),
  v(9),
  v(14),
  v(11),
  below,
  v(20),
  v(18),
  v(22),
  v(19),
];

const root = (el: Element) => el.shadowRoot as ShadowRoot;
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
const q = <E extends Element>(el: Element, sel: string) =>
  root(el).querySelector<E>(sel);
const text = (el: Element, sel: string) =>
  q(el, sel)?.textContent.replace(/\s+/g, ' ').trim();

const chart = async (props: Partial<ZwLineChart> = {}, width = '700px') => {
  const el = mount<ZwLineChart>(
    'zw-line-chart',
    {
      label: 'Views per day',
      unit: 'views',
      series: points(VALUES),
      ...props,
    },
    width,
  );
  await el.updateComplete;
  // The width comes from a ResizeObserver; wait for the render it causes.
  await expect
    .poll(() => q(el, 'svg')?.getAttribute('width'))
    .toBe(String(Math.round(el.getBoundingClientRect().width)));
  return el;
};

const press = async (el: ZwLineChart, key: string) => {
  q(el, '.group')?.dispatchEvent(
    new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      composed: true,
      cancelable: true,
    }),
  );
  await el.updateComplete;
};

const hover = async (el: ZwLineChart, fraction: number) => {
  const overlay = q<SVGRectElement>(el, '.overlay') as SVGRectElement;
  const r = overlay.getBoundingClientRect();
  overlay.dispatchEvent(
    new PointerEvent('pointermove', {
      clientX: r.left + r.width * fraction,
      clientY: r.top + 5,
      pointerType: 'mouse',
      bubbles: true,
      composed: true,
    }),
  );
  await el.updateComplete;
};

/** The M commands of a path: one per run of visible points. */
const subpaths = (d: string) => d.split('M').filter(Boolean);

describe('line chart geometry', () => {
  it('breaks the line at every hidden point and never joins across a gap', async () => {
    const el = await chart();
    const d = q(el, 'path.line')?.getAttribute('d') ?? '';
    const runs = subpaths(d);
    // Runs: days 1-3, 6-7, 9-10.
    expect(runs).toHaveLength(3);
    expect(runs.map((r) => r.split('L').length)).toEqual([3, 2, 2]);
    // No x coordinate lies inside a hidden span.
    const xs = [...d.matchAll(/[ML]([\d.]+) /g)].map((m) => Number(m[1]));
    const svgW = Number(q(el, 'svg')?.getAttribute('width'));
    expect(xs.length).toBe(7);
    expect(xs.every((x) => x > 0 && x < svgW)).toBe(true);
    const gap = xs[3] as number; // day 6 follows hidden days 4 and 5
    const before = xs[2] as number; // day 3
    expect(gap - before).toBeGreaterThan(
      (xs[1] as number) - (xs[0] as number) * 1.9,
    );
  });

  it('draws a lone visible point as a dot, not as zero', async () => {
    const el = await chart({
      series: points([v(5), below, v(9), below, v(3), v(4)]),
    });
    expect(q(el, 'path.line')?.getAttribute('d')?.split('M')).toHaveLength(2);
    const dots = root(el).querySelectorAll('circle.dot');
    expect(dots.length).toBeGreaterThanOrEqual(2);
  });

  it('covers each hidden span with a hatched band using a pattern unique to the chart', async () => {
    const a = await chart();
    const b = await chart();
    const bands = [...root(a).querySelectorAll<SVGRectElement>('rect.band')];
    expect(bands).toHaveLength(2); // days 4-5 and day 8
    const pattern = q(a, 'pattern');
    const idA = pattern?.id ?? '';
    expect(idA).not.toBe('');
    expect(q(b, 'pattern')?.id).not.toBe(idA);
    expect(bands.every((r) => r.getAttribute('fill') === `url(#${idA})`)).toBe(
      true,
    );
    // The band spans from the first hidden point to the last, and no further than the line's gap.
    const [first, second] = bands as [SVGRectElement, SVGRectElement];
    const x = (i: number) => {
      const d = q(a, 'path.line')?.getAttribute('d') ?? '';
      return Number([...d.matchAll(/[ML]([\d.]+) /g)][i]?.[1]);
    };
    // line points: 0,1,2 | 5,6 | 8,9 -> index 2 is day 3, index 3 is day 6
    const bx = Number(first.getAttribute('x'));
    const bw = Number(first.getAttribute('width'));
    expect(bx).toBeGreaterThan(x(2));
    expect(bx + bw).toBeLessThan(x(3));
    expect(bw).toBeGreaterThan((x(3) - x(2)) * 0.5);
    expect(Number(second.getAttribute('width'))).toBeGreaterThan(0);
    // The band really renders: it has a size on screen.
    expect(first.getBoundingClientRect().width).toBeGreaterThan(0);
  });

  it('draws the comparison dashed, and breaks it at its own hidden points', async () => {
    const el = await chart({ comparison: points(PREVIOUS, -30) });
    const cmp = q(el, 'path.compare') as Element;
    expect(getComputedStyle(cmp).strokeDasharray).not.toBe('none');
    expect(subpaths(cmp.getAttribute('d') ?? '')).toHaveLength(2);
    expect(
      getComputedStyle(q(el, 'path.line') as Element).strokeDasharray,
    ).toBe('none');
  });

  it('takes the scale from visible values only: y ticks fit the largest visible value', async () => {
    const el = await chart();
    const ticks = [...root(el).querySelectorAll('text.axis')]
      .map((t) => t.textContent)
      .filter((t) => /^\d+$/.test(t));
    expect(ticks[0]).toBe('0');
    expect(Number(ticks.at(-1))).toBeGreaterThanOrEqual(40);
    expect(Number(ticks.at(-1))).toBeLessThan(80);
  });

  it('follows its own width', async () => {
    const el = await chart({}, '320px');
    expect(q(el, 'svg')?.getAttribute('width')).toBe('320');
    el.style.width = '500px';
    await expect.poll(() => q(el, 'svg')?.getAttribute('width')).toBe('500');
  });

  it('says how many days are hidden and why, in text', async () => {
    const el = await chart();
    expect(text(el, '.note')).toBe('3 days hidden (< 5, hidden)');
    const none = await chart({ series: points([v(1), v(2)]) });
    expect(q(none, '.note')).toBeNull();
    const hourly = await chart({
      series: [0, 1, 2].map((i) => ({
        at: Date.UTC(2026, 10, 3, i),
        value: i === 1 ? below : v(3),
      })),
    });
    expect(text(hourly, '.note')).toBe('1 hour hidden (< 5)');
  });

  it('has the group role, a chart role description and a summary label', async () => {
    const el = await chart();
    const g = q(el, '.group') as HTMLElement;
    expect(g.getAttribute('role')).toBe('group');
    expect(g.getAttribute('aria-roledescription')).toBe('chart');
    expect(g.getAttribute('aria-label')).toBe(
      'Views per day, Nov 1 to Nov 10. 3 days hidden (< 5, hidden).',
    );
    expect(g.tabIndex).toBe(0);
    expect(q(el, 'svg')?.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('line chart keyboard', () => {
  it('moves a cursor with the arrows, Home and End and announces each point', async () => {
    const el = await chart({ comparison: points(PREVIOUS, -30) });
    const live = () => text(el, '[role=status]');
    await press(el, 'Home');
    expect(live()).toBe('Nov 1: 10 views. Previous period, Oct 2: 8.');
    await press(el, 'ArrowRight');
    expect(live()).toBe('Nov 2: 20 views. Previous period, Oct 3: 12.');
    await press(el, 'ArrowLeft');
    await press(el, 'ArrowLeft'); // stays at the first
    expect(live()).toContain('Nov 1: 10 views');
    await press(el, 'End');
    expect(live()).toBe('Nov 10: 35 views. Previous period, Oct 11: 19.');
    await press(el, 'ArrowRight'); // stays at the last
    expect(live()).toContain('Nov 10: 35 views');
  });

  it('announces hidden days in words, never as zero', async () => {
    const el = await chart({ comparison: points(PREVIOUS, -30) });
    const live = () => text(el, '[role=status]') ?? '';
    await press(el, 'Home');
    for (let i = 0; i < 3; i++) await press(el, 'ArrowRight');
    expect(live()).toContain('Nov 4: hidden, fewer than 5 people.');
    for (let i = 0; i < 4; i++) await press(el, 'ArrowRight');
    expect(live()).toContain(
      'Nov 8: hidden so another number cannot be worked out.',
    );
    // A hidden comparison value is spoken as hidden too.
    await press(el, 'Home');
    for (let i = 0; i < 5; i++) await press(el, 'ArrowRight');
    expect(live()).toContain(
      'Previous period, Oct 7: hidden, fewer than 5 people.',
    );
    expect(live()).not.toMatch(/: 0\b/);
  });

  it('uses a polite live region and starts at the last point from nowhere', async () => {
    const el = await chart();
    const region = q(el, '[role=status]');
    expect(region?.getAttribute('aria-live')).toBe('polite');
    await press(el, 'ArrowLeft');
    expect(text(el, '[role=status]')).toContain('Nov 10: 35 views');
  });

  it('shows the crosshair and tooltip with date, value and comparison', async () => {
    const el = await chart({ comparison: points(PREVIOUS, -30) });
    await press(el, 'Home');
    expect(q(el, '.cross')).not.toBeNull();
    expect(text(el, '.tip')).toContain('Nov 1');
    expect(text(el, '.tip')).toContain('10');
    expect(text(el, '.tip')).toContain('Previous period, Oct 2');
    await press(el, 'ArrowRight');
    await press(el, 'ArrowRight');
    await press(el, 'ArrowRight');
    expect(text(el, '.tip .row')).toContain('< 5');
    expect(q(el, '.tip button.info')).not.toBeNull();
  });
});

describe('line chart tooltip', () => {
  it('is dismissed by Esc without moving focus, and returns with the next key', async () => {
    const el = await chart();
    const g = q<HTMLElement>(el, '.group') as HTMLElement;
    g.focus();
    await press(el, 'Home');
    expect(q(el, '.tip')).not.toBeNull();
    await press(el, 'Escape');
    expect(q(el, '.tip')).toBeNull();
    expect(q(el, '.cross')).toBeNull();
    expect(root(el).activeElement).toBe(g);
    await press(el, 'ArrowRight');
    expect(q(el, '.tip')).not.toBeNull();
  });

  it('is dismissed by Esc on the page while only the pointer is over the chart', async () => {
    const el = await chart();
    await hover(el, 0.5);
    expect(q(el, '.tip')).not.toBeNull();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await el.updateComplete;
    expect(q(el, '.tip')).toBeNull();
    // Moving on the plot does not bring it back until the pointer has left.
    await hover(el, 0.6);
    expect(q(el, '.tip')).toBeNull();
    q(el, '.chart')?.dispatchEvent(
      new PointerEvent('pointerleave', { pointerType: 'mouse' }),
    );
    await hover(el, 0.6);
    expect(q(el, '.tip')).not.toBeNull();
  });

  it('follows the pointer to the nearest point and stays while the pointer is on it', async () => {
    const el = await chart();
    await hover(el, 0);
    expect(text(el, '.tip .date')).toBe('Nov 1');
    await hover(el, 1);
    expect(text(el, '.tip .date')).toBe('Nov 10');
    const tip = q(el, '.tip') as HTMLElement;
    // The pointer moves from the plot onto the tooltip: leaving the plot
    // alone does not close it, and the tooltip sits directly below the plot.
    const svgBox = (q(el, 'svg') as Element).getBoundingClientRect();
    const tipBox = tip.getBoundingClientRect();
    expect(Math.round(tipBox.top)).toBe(Math.round(svgBox.bottom));
    tip.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerType: 'mouse',
        bubbles: true,
        composed: true,
      }),
    );
    await el.updateComplete;
    expect(q(el, '.tip')).not.toBeNull();
    expect(text(el, '.tip .date')).toBe('Nov 10');
  });

  it('moves with the crosshair and stays inside the chart', async () => {
    const el = await chart();
    await hover(el, 0);
    const first = (q(el, '.tip') as HTMLElement).getBoundingClientRect().left;
    await hover(el, 0.5);
    const mid = (q(el, '.tip') as HTMLElement).getBoundingClientRect().left;
    await hover(el, 1);
    const tipBox = (q(el, '.tip') as HTMLElement).getBoundingClientRect();
    const host = el.getBoundingClientRect();
    expect(mid).toBeGreaterThan(first);
    expect(tipBox.right).toBeLessThanOrEqual(host.right + 0.5);
    expect(first).toBeGreaterThanOrEqual(host.left - 0.5);
  });

  it('closes when the pointer leaves, and when focus moves away', async () => {
    const el = await chart();
    await hover(el, 0.3);
    q(el, '.chart')?.dispatchEvent(
      new PointerEvent('pointerleave', { pointerType: 'mouse' }),
    );
    await el.updateComplete;
    expect(q(el, '.tip')).toBeNull();
    const g = q<HTMLElement>(el, '.group') as HTMLElement;
    g.focus();
    await press(el, 'Home');
    expect(q(el, '.tip')).not.toBeNull();
    g.blur();
    await el.updateComplete;
    expect(q(el, '.tip')).toBeNull();
    expect(text(el, '[role=status]')).toBe('');
  });

  it('keeps a tooltip open on a touch until Esc or a press elsewhere', async () => {
    const el = await chart();
    const overlay = q<SVGRectElement>(el, '.overlay') as SVGRectElement;
    const r = overlay.getBoundingClientRect();
    overlay.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: r.left + 20,
        clientY: r.top + 5,
        pointerType: 'touch',
        bubbles: true,
        composed: true,
      }),
    );
    await el.updateComplete;
    q(el, '.chart')?.dispatchEvent(
      new PointerEvent('pointerleave', { pointerType: 'touch' }),
    );
    await el.updateComplete;
    expect(q(el, '.tip')).not.toBeNull();
    document.body.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, composed: true }),
    );
    await el.updateComplete;
    expect(q(el, '.tip')).toBeNull();
  });

  it('explains a hidden value with the info button', async () => {
    const el = await chart();
    await hover(el, 0.4); // day 4: hidden
    let explained = 0;
    el.addEventListener('zw-explain', () => explained++);
    q<HTMLButtonElement>(el, '.tip button.info')?.click();
    expect(explained).toBe(1);
  });
});

describe('line chart table', () => {
  it('is in the DOM, visually hidden, until the toggle shows it', async () => {
    const el = await chart({ comparison: points(PREVIOUS, -30) });
    const table = q<HTMLTableElement>(el, 'table') as HTMLTableElement;
    expect(table.closest('.vh')).not.toBeNull();
    expect(
      (table.closest('.vh') as HTMLElement).getBoundingClientRect().width,
    ).toBeLessThanOrEqual(1);
    expect(table.rows).toHaveLength(11);
    // Hidden cells read as in the bar table; no buttons are reachable while hidden.
    expect(table.rows[4]?.cells[1]?.textContent.trim()).toBe('< 5');
    expect(table.rows[8]?.cells[1]?.textContent.trim()).toBe('hidden');
    expect(table.querySelector('button')).toBeNull();

    const toggle = q<HTMLButtonElement>(
      el,
      'button.toggle',
    ) as HTMLButtonElement;
    expect(toggle.textContent.trim()).toBe('Show as table');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    toggle.click();
    await el.updateComplete;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(table.getBoundingClientRect().width).toBeGreaterThan(100);
    expect(q<HTMLElement>(el, '.chart')?.offsetParent).toBeNull();
    expect(table.querySelectorAll('button.info').length).toBe(3 + 1); // hidden cells with ⓘ
    // The numbers are the series' own, in order, and nothing is added up.
    expect(
      [...(table.tBodies[0]?.rows ?? [])].map((r) =>
        r.cells[1]?.textContent.replace(/[ⓘ\s]+/g, ''),
      ),
    ).toEqual(['10', '20', '15', '<5', '<5', '30', '25', 'hidden', '40', '35']);
    expect(
      table.rows[2]?.cells[2]?.textContent.replace(/\s+/g, ' ').trim(),
    ).toBe('Oct 3: 12');
    expect(table.textContent).not.toMatch(/\b(Total|Summe)\b/);
    toggle.click();
    await el.updateComplete;
    expect(q<HTMLElement>(el, '.chart')?.offsetParent).not.toBeNull();
  });

  it('is in German for the de locale', async () => {
    const el = await chart({ locale: 'de' });
    expect(text(el, 'button.toggle')).toBe('Als Tabelle anzeigen');
    expect(text(el, '.note')).toBe('3 Tage ausgeblendet (< 5, ausgeblendet)');
    expect(text(el, 'thead th')).toBe('Datum');
  });
});

describe('sparkline', () => {
  const spark = async (values: Num[]) => {
    const el = mount<ZwSparkline>('zw-sparkline', { values }, '120px');
    await el.updateComplete;
    return el;
  };

  it('is aria-hidden and has no interaction', async () => {
    const el = await spark([v(1), v(3), v(2)]);
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(root(el).querySelector('button, [tabindex], a')).toBeNull();
    expect(
      root(el).querySelector('path')?.getBoundingClientRect().width,
    ).toBeGreaterThan(50);
  });

  it('breaks at hidden points and never bridges or draws zero', async () => {
    const el = await spark([v(5), v(6), below, v(7), compl, v(9), v(8)]);
    const d = q(el, 'path')?.getAttribute('d') ?? '';
    // Runs: 0-1, 3 (lone), 5-6.
    expect(d.split('M')).toHaveLength(4);
    const ys = [...d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((m) =>
      Number(m[2]),
    );
    expect(ys).toHaveLength(5);
    // The lowest visible value sits on the baseline margin, never below it.
    expect(Math.max(...ys)).toBeLessThan(28);
    const xs = [...d.matchAll(/[ML]([\d.]+) /g)].map((m) => Number(m[1]));
    expect(
      xs.some((x) => Math.abs(x - 33.33) < 0.1 || Math.abs(x - 16.67) < 0.1),
    ).toBe(true);
  });

  it('draws nothing when every point is hidden', async () => {
    const el = await spark([below, compl]);
    expect(q(el, 'path')?.getAttribute('d')).toBe('');
  });

  it('sits in the stat tile slot', async () => {
    const tile = mount<ZwStatTile>('zw-stat-tile', {
      label: 'Views',
      value: v(12),
    });
    const s = mount<ZwSparkline>('zw-sparkline', {
      values: [v(1), v(2), below, v(4)],
    });
    tile.append(s); // moves it from the body into the tile's slot
    await tile.updateComplete;
    await s.updateComplete;
    const slot = q<HTMLSlotElement>(tile, 'slot') as HTMLSlotElement;
    expect(slot.assignedElements()).toEqual([s]);
    expect(s.getBoundingClientRect().height).toBeGreaterThan(20);
    await expectNoAxeViolations(tile);
  });
});

describe('axe', () => {
  it('finds no violations in the line chart, in either view, with a tooltip and a comparison', async () => {
    const el = await chart({ comparison: points(PREVIOUS, -30) });
    await expectNoAxeViolations(el);
    await press(el, 'ArrowLeft');
    await expectNoAxeViolations(el);
    q<HTMLButtonElement>(el, 'button.toggle')?.click();
    await el.updateComplete;
    await expectNoAxeViolations(el);
  });

  it('finds no violations in the sparkline', async () => {
    const el = mount<ZwSparkline>('zw-sparkline', {
      values: [v(1), below, v(3)],
    });
    await el.updateComplete;
    await expectNoAxeViolations(el);
  });
});
