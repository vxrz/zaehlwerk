import { afterEach, describe, expect, it, vi } from 'vitest';
import '../index.js';
import type { ZaehlwerkChart } from './chart.js';
import type { StatsAnswer } from '../api/types.js';
import type { ZwCard } from '../ui/card.js';
import { HIDDEN_DAY, fakeApi, world, type Asked } from '../test/api-fake.js';
import { expectNoAxeViolations } from '../test/axe.js';
import { fakeFetch, jsonResponse } from '../test/fakes.js';

const PERIOD = { from: '2026-11-01', to: '2026-11-30' };
const mounted: Element[] = [];

async function mount(
  attrs: Record<string, string>,
  fetchFn: ZaehlwerkChart['fetch'] = fakeApi(),
): Promise<ZaehlwerkChart> {
  const el = document.createElement('zaehlwerk-chart');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.fetch = fetchFn;
  document.body.append(el);
  mounted.push(el);
  await settled(el);
  return el;
}

const card = (el: ZaehlwerkChart) =>
  el.shadowRoot?.querySelector('zw-card') as ZwCard;

async function settled(el: ZaehlwerkChart) {
  await vi.waitFor(() => {
    expect(card(el).state).not.toMatch(/^(loading|refetching)$/);
  });
  await el.updateComplete;
  await card(el).updateComplete;
}

/** What the card says itself and what is slotted into it as text. */
const cardText = (el: ZaehlwerkChart) =>
  `${card(el).shadowRoot?.textContent ?? ''} ${card(el).textContent}`
    .replace(/\s+/g, ' ')
    .trim();

const q = (el: ZaehlwerkChart, selector: string) =>
  el.shadowRoot?.querySelector(selector) ?? null;

const question = (extra: Record<string, unknown>) =>
  JSON.stringify({ period: PERIOD, ...extra });

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

describe('<zaehlwerk-chart>', () => {
  it('draws a number from the API and asks only through it', async () => {
    const api = fakeApi();
    const el = await mount(
      {
        type: 'number',
        heading: 'Views in November',
        question: question({ metrics: ['events'], filters: { kind: 'view' } }),
      },
      api,
    );
    expect(card(el).heading).toBe('Views in November');
    const tile = q(el, 'zw-stat-tile') as HTMLElement & {
      updateComplete: Promise<boolean>;
    };
    await tile.updateComplete;
    // 100 views a day for 30 days, as the API answered; nothing is added up.
    expect(tile.shadowRoot?.textContent).toContain('3,000');
    expect(api.calls.map((c) => c.split('?')[0])).toEqual([
      '/zw/api/v1/meta',
      '/zw/api/v1/stats',
    ]);
    expect(api.asked).toEqual([
      expect.objectContaining({
        metrics: ['events'],
        filters: { kind: 'view' },
        from: '2026-11-01',
        to: '2026-11-30',
      }),
    ]);
    await expectNoAxeViolations(el);
  });

  it('sends requests with the host fetch and same-origin credentials', async () => {
    const api = fakeApi();
    await mount(
      { type: 'number', question: question({ metrics: ['events'] }) },
      api,
    );
    expect(api.inits.length).toBeGreaterThan(0);
    for (const init of api.inits) {
      expect(init?.credentials).toBe('same-origin');
      expect(init?.method).toBe('GET');
    }
  });

  it('draws a line with the hidden day as a gap, announced in words', async () => {
    const el = await mount({
      type: 'line',
      heading: 'Views per day',
      question: question({ metrics: ['events'], filters: { kind: 'view' } }),
    });
    const line = q(el, 'zw-line-chart') as HTMLElement & {
      updateComplete: Promise<boolean>;
    };
    await line.updateComplete;
    const group = line.shadowRoot?.querySelector('.group') as HTMLElement;
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-roledescription')).toBe('chart');
    expect(group.tabIndex).toBe(0);
    expect(group.getAttribute('aria-label')).toContain('1 day hidden');
    const press = async (key: string) => {
      group.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
      await line.updateComplete;
    };
    await press('Home');
    for (let i = 0; i < 9; i++) await press('ArrowRight');
    const live = line.shadowRoot?.querySelector('[role=status]')?.textContent;
    expect(HIDDEN_DAY).toBe('2026-11-10');
    expect(live).toContain('hidden, fewer than 5 people');
    expect(live).not.toMatch(/: 0\b/);
    expect(line.shadowRoot?.querySelector('table')).not.toBeNull();
    await expectNoAxeViolations(el);
  });

  it('draws bars; a hidden row reads < k, never 0, and explains itself', async () => {
    const el = await mount({
      type: 'bars',
      heading: 'Pages',
      question: question({ metrics: ['events'], dimensions: ['route'] }),
    });
    const table = q(el, 'zw-bar-table') as HTMLElement & {
      updateComplete: Promise<boolean>;
    };
    await table.updateComplete;
    const rows = [...(table.shadowRoot?.querySelectorAll('tbody tr') ?? [])];
    const sso = rows.find((r) => r.textContent.includes('/settings/sso'));
    expect(sso?.textContent).toContain('< 5');
    expect(sso?.textContent).not.toMatch(/(^|\s)0(\s|$)/);
    await expectNoAxeViolations(el);

    // The explanation: from the cell's ⓘ and from the link under the table.
    const info = sso?.querySelector<HTMLButtonElement>('button.info');
    info?.click();
    const dialog = q(el, 'dialog#explain') as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('Why some numbers are hidden');
    expect(dialog.textContent).toContain('internal-betrvg');
    expect(dialog.textContent).toContain('Totals include the hidden numbers.');
    await expectNoAxeViolations(el);
    dialog.close();
    expect(dialog.open).toBe(false);
  });

  it('asks the total as its own question and shows it, not the sum of rows', async () => {
    const api = fakeApi();
    const el = await mount(
      {
        type: 'bars',
        question: question({ metrics: ['events'], dimensions: ['route'] }),
      },
      api,
    );
    expect(api.asked.map((a) => a.dimensions)).toEqual([['route'], []]);
    const table = q(el, 'zw-bar-table') as HTMLElement & {
      updateComplete: Promise<boolean>;
    };
    await table.updateComplete;
    expect(table.shadowRoot?.textContent).toContain('4,500'); // 30 x 150
  });

  it('draws segments as a bar and a table; hidden parts are not drawn as shares', async () => {
    const el = await mount({
      type: 'segments',
      heading: 'Devices',
      question: question({ metrics: ['events'], dimensions: ['device'] }),
    });
    const table = q(el, 'zw-bar-table') as HTMLElement & {
      updateComplete: Promise<boolean>;
    };
    await table.updateComplete;
    expect(table.shadowRoot?.textContent).toContain('tablet');
    expect(table.shadowRoot?.textContent).toContain('< 5');
    const bar = q(el, 'zw-segmented-bar') as HTMLElement & {
      updateComplete: Promise<boolean>;
    };
    await bar.updateComplete;
    // The segmented bar draws nothing while a part is hidden.
    expect(bar.shadowRoot?.querySelector('svg rect')).toBeNull();
    await expectNoAxeViolations(el);
  });

  it('says that rows below k are left out under suppressed_rows: hide', async () => {
    const hide = (a: Asked): StatsAnswer => {
      const w = world(a);
      return {
        ...w,
        suppressed_rows: 'hide',
        rows: w.rows.filter((r) => a.metrics.some((m) => r[m] !== null)),
        suppressed: [],
        partial: [],
      };
    };
    const el = await mount(
      {
        type: 'bars',
        question: question({ metrics: ['events'], dimensions: ['route'] }),
      },
      fakeApi({ stats: hide }),
    );
    expect(cardText(el)).toContain(
      'Groups and days with fewer than 5 people are left out.',
    );
    const table = q(el, 'zw-bar-table') as HTMLElement & {
      updateComplete: Promise<boolean>;
    };
    await table.updateComplete;
    expect(table.shadowRoot?.textContent).not.toContain('/settings/sso');
    await expectNoAxeViolations(el);
  });

  it('shows "no rights" when the host authorize refuses, with no numbers', async () => {
    const api = fakeFetch((url) =>
      url.pathname.endsWith('/meta')
        ? jsonResponse({ error: 'forbidden', message: 'no' }, 403)
        : jsonResponse({}, 500),
    );
    const el = document.createElement('zaehlwerk-chart');
    const errors: unknown[] = [];
    el.addEventListener('zw-error', (e) =>
      errors.push((e as CustomEvent).detail),
    );
    el.setAttribute('type', 'number');
    el.setAttribute('question', question({ metrics: ['events'] }));
    el.fetch = api;
    document.body.append(el);
    mounted.push(el);
    await settled(el);
    expect(card(el).state).toBe('no-rights');
    expect(q(el, 'zw-stat-tile')).toBeNull();
    expect(api.calls.some((c) => c.includes('/stats'))).toBe(false);
    expect(errors).toHaveLength(1);
    await expectNoAxeViolations(el);
  });

  it('shows "no rights" when only the stats answer is refused', async () => {
    const el = await mount(
      { type: 'number', question: question({ metrics: ['events'] }) },
      fakeApi({
        stats: () => jsonResponse({ error: 'forbidden', message: 'no' }, 403),
      }),
    );
    expect(card(el).state).toBe('no-rights');
    expect(q(el, 'zw-stat-tile')).toBeNull();
  });

  it('shows the profile’s refusal in words, without a reset button', async () => {
    const el = await mount(
      {
        type: 'bars',
        question: question({ metrics: ['events'], dimensions: ['country'] }),
      },
      fakeApi({
        stats: () =>
          jsonResponse(
            {
              error: 'not_allowed_by_profile',
              message: 'This profile does not allow country.',
            },
            403,
          ),
      }),
    );
    expect(card(el).state).toBe('refused');
    expect(cardText(el)).toContain('This profile does not allow country.');
    expect(card(el).shadowRoot?.querySelector('button')).toBeNull();
    await expectNoAxeViolations(el);
  });

  it('offers a retry after a failure and asks again', async () => {
    let fail = true;
    const api = fakeApi({
      stats: (a) =>
        fail ? jsonResponse({ error: 'unavailable' }, 503) : world(a),
    });
    const el = await mount(
      { type: 'number', question: question({ metrics: ['events'] }) },
      api,
    );
    expect(card(el).state).toBe('error');
    fail = false;
    card(el).shadowRoot?.querySelector('button')?.click();
    await vi.waitFor(() => {
      expect(card(el).state).toBe('ready');
    });
  });

  it('says so, and asks nothing, when the type or question is not valid', async () => {
    const api = fakeApi();
    const el = await mount(
      { type: 'number', question: '{"metrics":["events"]}' },
      api,
    );
    expect(cardText(el)).toContain('set up incorrectly');
    expect(api.asked).toEqual([]);
    expect(card(el).heading).toBe('Analytics');
    await expectNoAxeViolations(el);
  });

  it('asks no meta while the chart is invalid, and once it becomes valid', async () => {
    const api = fakeApi();
    const el = await mount({ type: 'number', question: '{"metrics":[]}' }, api);
    expect(api.calls).toEqual([]);
    el.setAttribute('question', question({ metrics: ['events'] }));
    await vi.waitFor(() => {
      expect(api.calls.map((c) => c.split('?')[0])).toEqual([
        '/zw/api/v1/meta',
        '/zw/api/v1/stats',
      ]);
    });
  });

  it('resolves a relative period again on retry, from the clock', async () => {
    let fail = true;
    const api = fakeApi({
      stats: (a) =>
        fail
          ? (jsonResponse({ error: 'unavailable' }, 503))
          : world(a),
    });
    const el = document.createElement('zaehlwerk-chart');
    let now = Date.parse('2026-12-08T12:00:00Z');
    el.now = () => now;
    el.setAttribute('type', 'number');
    el.setAttribute(
      'question',
      JSON.stringify({ metrics: ['events'], period: '30d' }),
    );
    el.fetch = api;
    document.body.append(el);
    mounted.push(el);
    await settled(el);
    expect(card(el).state).toBe('error');
    expect(api.asked.at(-1)?.from).toBe('2026-11-08');
    fail = false;
    now = Date.parse('2026-12-09T01:00:00Z'); // the page stayed open overnight
    card(el).shadowRoot?.querySelector('button')?.click();
    await vi.waitFor(() => {
      expect(card(el).state).toBe('ready');
    });
    expect(api.asked.at(-1)).toEqual(
      expect.objectContaining({ from: '2026-11-09', to: '2026-12-08' }),
    );
  });

  it('asks again when the question changes', async () => {
    const api = fakeApi();
    const el = await mount(
      { type: 'number', question: question({ metrics: ['events'] }) },
      api,
    );
    el.setAttribute('question', question({ metrics: ['visitors'] }));
    await vi.waitFor(() => {
      expect(api.asked.map((a) => a.metrics)).toEqual([
        ['events'],
        ['visitors'],
      ]);
    });
  });

  it('takes the language from locale, then the page', async () => {
    const el = await mount({
      type: 'bars',
      locale: 'de',
      question: question({ metrics: ['events'], dimensions: ['route'] }),
    });
    expect(card(el).heading).toBe('Ereignisse');
    const table = q(el, 'zw-bar-table') as HTMLElement & {
      updateComplete: Promise<boolean>;
    };
    await table.updateComplete;
    expect(table.shadowRoot?.textContent).toContain('ausgeblendet');
    const bad = await mount({ type: 'x', locale: 'fr' });
    expect(cardText(bad)).toContain('mal configuré');
    await expectNoAxeViolations(el);
  });

  it.each(['light', 'dark'])(
    'has no axe violations in the %s theme',
    async (theme) => {
      for (const [type, extra] of [
        ['number', { metrics: ['events'] }],
        ['line', { metrics: ['events'], filters: { kind: 'view' } }],
        ['bars', { metrics: ['events'], dimensions: ['route'] }],
        ['segments', { metrics: ['events'], dimensions: ['device'] }],
      ] as const) {
        const el = await mount({ type, theme, question: question(extra) });
        await expectNoAxeViolations(el);
      }
    },
  );
});
