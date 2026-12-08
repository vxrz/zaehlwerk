import { afterEach, describe, expect, it, vi } from 'vitest';
import '../index.js';
import { expectNoAxeViolations } from '../test/axe.js';
import { jsonResponse } from '../test/fakes.js';
import { META53, answer, fakeApi53, type Api53 } from './fakes53.js';

const NOW = Date.parse('2026-12-03T10:00:00Z');
const mounted: Element[] = [];

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  window.history.replaceState(null, '', window.location.pathname);
});

/** The text a person reads, through shadow roots. */
function text(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  let out = '';
  if (node instanceof Element && node.shadowRoot !== null)
    out += text(node.shadowRoot);
  for (const child of node.childNodes) out += ` ${text(child)}`;
  return out.replace(/\s+/g, ' ');
}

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

const META_GOALS = {
  ...META53,
  profile: 'product',
  dimensions: [...META53.dimensions, 'goal'],
};

async function mount(
  api: Api53,
  attrs: Record<string, string> = {},
  hash = '#section=goals',
) {
  const el = document.createElement('zaehlwerk-dashboard');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.style.width = '900px';
  el.now = () => NOW;
  const fetch = fakeApi53({ meta: META_GOALS, ...api });
  el.fetch = fetch;
  window.history.replaceState(null, '', hash);
  el.setAttribute('sync-url', '');
  document.body.append(el);
  mounted.push(el);
  await vi.waitFor(() => {
    expect(el.load.status).toBe('ready');
  });
  await vi.waitFor(() => {
    const screen = deep(el.shadowRoot as ShadowRoot, 'zw-goals-screen')[0];
    expect(screen).toBeDefined();
    const card = deep(screen?.shadowRoot as ParentNode, 'zw-card')[0] as
      (HTMLElement & { state: string }) | undefined;
    expect(card).toBeDefined();
    expect(['loading', 'refetching']).not.toContain(card?.state);
  });
  return { el, fetch };
}

const STEPS = ['pricing', 'trial', 'paid'];
const funnelAnswer = (rows: Record<string, number | null>[]) =>
  answer(
    rows.map((r, i) => ({ step: STEPS[i] ?? '', ...r })),
    rows.flatMap((r, i) =>
      r['visitor_days'] === null
        ? [{ cell: { step: STEPS[i] ?? '' }, reason: 'below_k' as const }]
        : [],
    ),
  );

const api = (): Api53 => ({
  stats: (dims, url) => {
    if (url.searchParams.get('funnel') === 'checkout')
      return funnelAnswer([
        { visitor_days: 400, conversion: 1 },
        { visitor_days: null, conversion: null },
        { visitor_days: 40, conversion: 0.1 },
      ]);
    if (dims[0] === 'goal')
      return answer(
        [
          { goal: 'paid', visitor_days: 40 },
          { goal: 'pricing', visitor_days: 400 },
          { goal: 'trial', visitor_days: null },
        ],
        [{ cell: { goal: 'trial' }, reason: 'complementary' }],
      );
    return answer([]);
  },
});

describe('Goals', () => {
  it('is offered only where meta lists the goal dimension', async () => {
    const f = fakeApi53({ meta: META53, stats: () => answer([]) });
    const el = document.createElement('zaehlwerk-dashboard');
    el.now = () => NOW;
    el.fetch = f;
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('ready');
    });
    expect(text(el.shadowRoot as ShadowRoot)).not.toContain('Goals');
  });

  it('asks one goal question and one question per named funnel', async () => {
    const { fetch } = await mount(api(), { funnels: 'checkout' });
    const asked = fetch.calls.filter((c) => c.includes('/stats')).sort();
    expect(asked).toEqual([
      '/zw/api/v1/stats?metrics=visitor_days%2Cconversion&funnel=checkout&from=2026-11-03&to=2026-12-02',
      '/zw/api/v1/stats?metrics=visitor_days&dimension=goal&from=2026-11-03&to=2026-12-02',
    ]);
  });

  it('asks for visitors, not visitor-days, over one day', async () => {
    const { fetch } = await mount(
      api(),
      { funnels: 'checkout' },
      '#section=goals&period=2026-12-02..2026-12-02',
    );
    expect(
      fetch.calls.filter((c) => c.includes('metrics=visitors%2Cconversion')),
    ).toHaveLength(1);
  });

  it('shows goals as the API answered, a hidden one as hidden and never as 0', async () => {
    const { el } = await mount(api());
    const rows = deep(el.shadowRoot as ShadowRoot, 'tbody tr:not(.detail)');
    const row = (name: string) =>
      rows.find((r) => r.querySelector('th')?.textContent.trim() === name);
    expect(row('pricing')?.textContent).toContain('400');
    expect(row('paid')?.textContent).toContain('40');
    const trial = row('trial')?.textContent ?? '';
    expect(trial).toContain('hidden');
    expect(trial).not.toMatch(/\d/);
    // The goal rows are not added up anywhere.
    expect(text(el.shadowRoot as ShadowRoot)).not.toContain('Total');
    expect(text(el.shadowRoot as ShadowRoot)).toContain(
      'the rows do not add up to a total',
    );
  });

  it('draws a funnel in the API order, a suppressed step with no number and no share', async () => {
    const { el } = await mount(api(), { funnels: 'checkout' });
    const root = el.shadowRoot as ShadowRoot;
    const heading = deep(root, 'h4')[0];
    expect(heading?.textContent).toBe('Funnel checkout');
    const rows = deep(root, 'zw-goals-screen')[0]?.shadowRoot?.querySelectorAll(
      'table tbody tr',
    );
    expect(rows).toHaveLength(3);
    const cells = [...(rows ?? [])].map((r) =>
      r.textContent.replace(/\s+/g, ' ').trim(),
    );
    expect(cells[0]).toMatch(/^pricing .*400.*100\s?%/);
    expect(cells[2]).toMatch(/^paid .*40.*10\s?%/);
    // The hidden middle step: no digit at all, in either column.
    expect(cells[1]).toMatch(/^trial/);
    expect(cells[1]?.replace('trial', '').replace('< 5', '')).not.toMatch(/\d/);
    expect(cells[1]).toContain('< 5');
    // Bars come only from the API's shares: two steps have one, the hidden none.
    const bars = [...(rows ?? [])].map(
      (r) => r.querySelector('svg.bar') !== null,
    );
    expect(bars).toEqual([true, false, true]);
    // Its explaining button is the shared one.
    const info = rows?.[1]?.querySelector('button.info');
    expect(info).not.toBeNull();
  });

  it('explains hidden steps with the shared explanation dialog', async () => {
    const { el } = await mount(api(), { funnels: 'checkout' });
    const screen = deep(el.shadowRoot as ShadowRoot, 'zw-goals-screen')[0];
    const info =
      screen?.shadowRoot?.querySelector<HTMLButtonElement>('table button.info');
    info?.click();
    await vi.waitFor(() => {
      const dialog =
        el.shadowRoot?.querySelector<HTMLDialogElement>('#explain');
      expect(dialog?.open).toBe(true);
    });
    expect(text(el.shadowRoot as ShadowRoot)).toContain(
      'Why some numbers are hidden',
    );
    expect(text(screen as Node)).toContain('A step counts');
  });

  it('names the profile when the API refuses funnels under it, and says why', async () => {
    const { el } = await mount(
      {
        meta: { ...META_GOALS, profile: 'internal-betrvg' },
        stats: (dims, url) => {
          if (url.searchParams.has('funnel'))
            return jsonResponse(
              {
                error: 'not_allowed_by_profile',
                message: 'funnels are not allowed by internal-betrvg',
              },
              403,
            );
          return dims[0] === 'goal'
            ? answer([{ goal: 'opened', visitor_days: 70 }])
            : answer([]);
        },
      },
      { funnels: 'checkout' },
    );
    const body = text(el.shadowRoot as ShadowRoot);
    expect(body).toContain(
      'Funnel checkout is not available under the profile internal-betrvg.',
    );
    expect(body).toContain('do not allow that');
    expect(body).toContain('works agreement');
    expect(body).toContain('funnels are not allowed by internal-betrvg');
    // The goals still answer under this profile.
    expect(body).toContain('opened');
    expect(body).toContain('70');
    // No chart is drawn for the refused funnel.
    const screen = deep(el.shadowRoot as ShadowRoot, 'zw-goals-screen')[0];
    expect(screen?.shadowRoot?.querySelector('table')).toBeNull();
  });

  it('does not blame the profile for an unknown funnel id', async () => {
    const { el } = await mount(
      {
        stats: (dims, url) =>
          url.searchParams.has('funnel')
            ? jsonResponse(
                {
                  error: 'invalid_question',
                  message: 'unknown funnel "nope"',
                },
                400,
              )
            : dims[0] === 'goal'
              ? answer([{ goal: 'opened', visitor_days: 70 }])
              : answer([]),
      },
      { funnels: 'nope' },
    );
    const body = text(el.shadowRoot as ShadowRoot);
    expect(body).toContain('Funnel nope cannot be shown.');
    expect(body).toContain('unknown funnel "nope"');
    expect(body).not.toContain('not available under the profile');
    expect(body).not.toContain('internal-betrvg');
    expect(body).toContain('opened');
  });

  it('leaves a step out under suppressed_rows: hide and says so', async () => {
    const { el } = await mount(
      {
        stats: (dims, url) => {
          const a = answer(
            url.searchParams.has('funnel')
              ? [{ step: 'pricing', visitor_days: 400, conversion: 1 }]
              : [{ goal: 'pricing', visitor_days: 400 }],
          );
          return { ...a, suppressed_rows: 'hide' as const };
        },
      },
      { funnels: 'checkout' },
    );
    const body = text(el.shadowRoot as ShadowRoot);
    expect(body).toContain('fewer than 5 people are left out');
    const screen = deep(el.shadowRoot as ShadowRoot, 'zw-goals-screen')[0];
    const rows = screen?.shadowRoot?.querySelectorAll('table tbody tr');
    expect(rows).toHaveLength(1);
  });

  it('shows no share when the API gives none for a shown step', async () => {
    const { el } = await mount(
      {
        stats: (dims, url) =>
          url.searchParams.has('funnel')
            ? answer([{ step: 'pricing', visitor_days: 400, conversion: null }])
            : answer([{ goal: 'pricing', visitor_days: 400 }]),
      },
      { funnels: 'checkout' },
    );
    expect(text(el.shadowRoot as ShadowRoot)).toContain('No share shown');
    // A bar comes only from a share the API gave.
    const screen = deep(el.shadowRoot as ShadowRoot, 'zw-goals-screen')[0];
    expect(screen?.shadowRoot?.querySelector('table svg.bar')).toBeNull();
  });

  it('says there are no goals, and in German', async () => {
    const { el } = await mount({ stats: () => answer([]) }, { locale: 'de' });
    const body = text(el.shadowRoot as ShadowRoot);
    expect(body).toContain('Ziele');
    expect(body).toContain('In diesem Zeitraum wurde kein Ziel erreicht.');
  });

  it.each(['light', 'dark'])(
    'has no axe violations in %s, with a hidden step and a refused funnel',
    async (theme) => {
      const { el } = await mount(
        {
          stats: (dims, url) => {
            const funnel = url.searchParams.get('funnel');
            if (funnel === 'checkout')
              return funnelAnswer([
                { visitor_days: 400, conversion: 1 },
                { visitor_days: null, conversion: null },
                { visitor_days: 40, conversion: 0.1 },
              ]);
            if (funnel !== null)
              return jsonResponse(
                { error: 'invalid_question', message: 'unknown funnel' },
                400,
              );
            return api().stats?.(dims, url) ?? answer([]);
          },
        },
        { funnels: 'checkout other', theme },
      );
      await expectNoAxeViolations(el);
    },
  );
});
