import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import './index.js';
import type { ZaehlwerkDashboard } from './dashboard.js';
import type { Meta } from './api/types.js';
import { expectNoAxeViolations } from './test/axe.js';
import { fakeApi } from './test/api-fake.js';
import { META, fakeFetch, jsonResponse } from './test/fakes.js';
import { answer, fakeApi53 } from './screens/fakes53.js';

const NOW = Date.parse('2026-12-03T10:00:00Z');
const mounted: Element[] = [];

async function mount(
  over: Partial<Meta> = {},
  attrs: Record<string, string> = {},
  width = '900px',
): Promise<ZaehlwerkDashboard> {
  const el = document.createElement('zaehlwerk-dashboard');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.style.width = width;
  el.now = () => NOW;
  el.fetch = fakeApi({ meta: over });
  document.body.append(el);
  mounted.push(el);
  await vi.waitFor(() => {
    expect(el.load.status).toBe('ready');
  });
  await el.updateComplete;
  return el;
}

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  window.history.replaceState(null, '', window.location.pathname);
});

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
const q = <E extends Element = HTMLElement>(
  el: ZaehlwerkDashboard,
  sel: string,
) => el.shadowRoot?.querySelector<E>(sel) ?? null;
const qa = <E extends Element>(el: ZaehlwerkDashboard, sel: string) => [
  ...(el.shadowRoot?.querySelectorAll<E>(sel) ?? []),
];
const tabs = (el: ZaehlwerkDashboard) =>
  qa<HTMLElement>(el, '[role=tab]').map((t) => t.textContent.trim());
const key = (target: Element | null, k: string) =>
  target?.dispatchEvent(
    new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true }),
  );
const focused = (el: ZaehlwerkDashboard) => el.shadowRoot?.activeElement;

describe('header', () => {
  it('shows the profile badge with k, and the day-close status', async () => {
    const el = await mount();
    expect(q(el, '[part=profile]')?.textContent).toContain(
      'internal-betrvg · k 5',
    );
    expect(q(el, '[part=status]')?.textContent).toBe('✓ Closed Dec 2');
    expect(q(el, '.banner')).toBeNull();
  });

  it('shows the overdue banner and status', async () => {
    const el = await mount({ day_close_overdue: true });
    expect(q(el, '[part=banner]')?.textContent).toContain(
      'Day close is overdue. Last run: Dec 2, 12:14 AM UTC.',
    );
    expect(q(el, '[part=status]')?.textContent).toContain('Day close overdue');
  });

  it('opens the explanation from the badge; Esc returns focus', async () => {
    const el = await mount();
    const badge = q(el, '[part=profile]');
    badge?.focus();
    badge?.click();
    const dialog = q<HTMLDialogElement>(el, '#explain');
    expect(dialog?.open).toBe(true);
    expect(dialog?.textContent).toContain('fewer than 5 people');
    expect(dialog?.textContent).toContain('pages, events, and devices');
    await userEvent.keyboard('{Escape}');
    expect(dialog?.open).toBe(false);
    expect(focused(el)).toBe(badge);
  });
});

describe('wording', () => {
  it('renders German with locale="de" and falls back to the page lang', async () => {
    const el = await mount({}, { locale: 'de' });
    expect(tabs(el)).toEqual(['Überblick', 'Seiten', 'Ereignisse', 'Geräte']);
    expect(q(el, '[part=status]')?.textContent).toBe('✓ Abgeschlossen 2. Dez.');
    expect(q(el, 'main')?.getAttribute('lang')).toBe('de');
    expect(el.shadowRoot?.textContent).toContain('Mit den 30 Tagen davor');
  });
});

describe('sections as a tablist', () => {
  it('moves with arrows, Home and End and keeps one tab stop', async () => {
    const el = await mount();
    const [first] = qa<HTMLElement>(el, '[role=tab]');
    first?.focus();
    expect(qa(el, '[role=tab][tabindex="0"]')).toHaveLength(1);
    key(first ?? null, 'ArrowRight');
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Pages');
    });
    expect(el.currentView.section).toBe('pages');
    expect(q(el, '[role=tab][aria-selected=true]')?.textContent.trim()).toBe(
      'Pages',
    );
    key(focused(el) ?? null, 'End');
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Devices');
    });
    key(focused(el) ?? null, 'ArrowRight');
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Overview');
    });
    key(focused(el) ?? null, 'ArrowLeft');
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Devices');
    });
    key(focused(el) ?? null, 'Home');
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Overview');
    });
    expect(q(el, '[role=tabpanel]')?.getAttribute('aria-labelledby')).toBe(
      'tab-overview',
    );
  });

  it('shows only the allowed sections, in the host order', async () => {
    const audit = { rights: { view: true, admin: false, audit: true } };
    expect(tabs(await mount(audit))).toContain('Access log');
    expect(tabs(await mount())).not.toContain('Access log');
    const el = await mount({ routes: ['/a'] }, { sections: 'unused events' });
    expect(tabs(el)).toEqual(['Unused', 'Events']);
  });

  it('becomes a native select below 600 px of its own width', async () => {
    const el = await mount({}, {}, '400px');
    await vi.waitFor(() => {
      expect(q(el, 'select')).not.toBeNull();
    });
    expect(q(el, '[role=tablist]')).toBeNull();
    expect(q(el, 'label[for=section-select]')?.textContent).toBe('Section');
    const select = q<HTMLSelectElement>(el, 'select');
    if (select === null) throw new Error('no select');
    select.value = 'events';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(el.currentView.section).toBe('events');
    el.style.width = '900px';
    await vi.waitFor(() => {
      expect(q(el, '[role=tablist]')).not.toBeNull();
    });
  });
});

describe('period controls', () => {
  it('opens a menu button, moves with arrows, picks a preset', async () => {
    const el = await mount();
    const button = q(el, '#period-button');
    expect(button?.getAttribute('aria-haspopup')).toBe('menu');
    expect(button?.textContent).toContain('Last 30 days');
    button?.click();
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Last 30 days');
    });
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    expect(qa(el, '[role^=menuitem][tabindex="0"]')).toHaveLength(1);
    key(focused(el) ?? null, 'ArrowUp');
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Last 7 days');
    });
    key(focused(el) ?? null, 'End');
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Custom range…');
    });
    key(focused(el) ?? null, 'Home');
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Today');
    });
    key(focused(el) ?? null, 'ArrowDown');
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Last 7 days');
    });
    key(focused(el) ?? null, 'ArrowDown');
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Last 30 days');
    });
    key(focused(el) ?? null, 'ArrowDown');
    await vi.waitFor(() => {
      expect(focused(el)?.textContent.trim()).toBe('Last 90 days');
    });
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(el.currentView.period).toEqual({ preset: '90d' });
    });
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(focused(el)).toBe(button);
  });

  it('closes the menu on a press outside it, not on a press inside', async () => {
    const el = await mount();
    const button = q<HTMLButtonElement>(el, '#period-button');
    button?.click();
    await vi.waitFor(() => {
      expect(button?.getAttribute('aria-expanded')).toBe('true');
    });
    q(el, '.menu-foot')?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, composed: true }),
    );
    await el.updateComplete;
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    document.body.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    );
    await vi.waitFor(() => {
      expect(button?.getAttribute('aria-expanded')).toBe('false');
    });
  });

  it('keeps the "Days in UTC" note out of the menu role', async () => {
    const el = await mount();
    expect(q(el, '[role=menu] .menu-foot')).toBeNull();
    expect(q(el, '.popup > .menu-foot')?.textContent).toBe('Days in UTC');
  });

  it('closes the menu on Esc and returns focus to the button', async () => {
    const el = await mount();
    const button = q(el, '#period-button');
    button?.focus();
    await userEvent.keyboard('{ArrowDown}');
    await vi.waitFor(() => {
      expect(button?.getAttribute('aria-expanded')).toBe('true');
    });
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => {
      expect(button?.getAttribute('aria-expanded')).toBe('false');
    });
    expect(focused(el)).toBe(button);
  });

  it('takes a custom range in a dialog and checks it against meta', async () => {
    const el = await mount();
    const button = q(el, '#period-button');
    button?.click();
    await vi.waitFor(() => {
      expect(focused(el)).not.toBeNull();
    });
    q(el, '[role=menuitem]')?.click();
    const dialog = q<HTMLDialogElement>(el, '#custom');
    expect(dialog?.open).toBe(true);
    const from = q<HTMLInputElement>(el, '#custom-from');
    const to = q<HTMLInputElement>(el, '#custom-to');
    if (from === null || to === null) throw new Error('no inputs');
    from.value = '2026-11-20';
    to.value = '2026-11-10';
    q(el, 'dialog#custom [type=submit]')?.click();
    await el.updateComplete;
    expect(q(el, '#custom [role=alert]')?.textContent).toBe(
      'The end is before the start.',
    );
    to.value = '2026-11-25';
    q(el, 'dialog#custom [type=submit]')?.click();
    expect(el.currentView.period).toEqual({
      from: '2026-11-20',
      to: '2026-11-25',
    });
    expect(dialog?.open).toBe(false);
    await el.updateComplete;
    expect(button?.textContent).toContain('2026');
  });

  it('returns focus to the period button when the custom dialog closes with Esc', async () => {
    const el = await mount();
    const button = q(el, '#period-button');
    button?.focus();
    button?.click();
    await vi.waitFor(() => {
      expect(focused(el)).not.toBe(button);
    });
    q(el, '[role=menuitem]')?.click();
    await userEvent.keyboard('{Escape}');
    expect(q<HTMLDialogElement>(el, '#custom')?.open).toBe(false);
    expect(focused(el)).toBe(button);
  });

  it('toggles the comparison, and turns it off where retention does not reach', async () => {
    const el = await mount();
    const box = q<HTMLInputElement>(el, 'input[type=checkbox]');
    expect(box?.checked).toBe(true);
    box?.click();
    expect(el.currentView.compare).toBe(false);
    const short = await mount(
      {
        retention: {
          raw_days: 0,
          rollup_hour_months: null,
          rollup_day_months: 1,
        },
      },
      { period: '90d' },
    );
    const off = q<HTMLInputElement>(short, 'input[type=checkbox]');
    expect(off?.disabled).toBe(true);
    expect(off?.checked).toBe(false);
    expect(short.shadowRoot?.textContent).toContain('no longer kept');
  });

  it('labels the comparison with the number of days', async () => {
    const el = await mount({}, { period: '7d' });
    expect(q(el, 'label')?.textContent).toContain(
      'Compare with the previous 7 days',
    );
  });
});

describe('page states', () => {
  it('shows the empty install with the time of the next day close', async () => {
    const el = await mount({ last_day_close: null });
    expect(el.shadowRoot?.textContent).toContain('No numbers yet.');
    expect(el.shadowRoot?.textContent).toContain(
      'Next day close: Dec 4, 12:05 AM UTC',
    );
    expect(q(el, '[role=tablist]')).toBeNull();
    await expectNoAxeViolations(el);
  });

  it('shows "no rights" when meta grants neither view nor audit', async () => {
    const el = await mount({
      rights: { view: false, admin: false, audit: false },
    });
    expect(q(el, '[role=alert]')?.textContent).toBe(
      'You do not have access to analytics.',
    );
    expect(q(el, 'header')).toBeNull();
  });

  it('is busy and says "Loading…" on the first load', async () => {
    const el = document.createElement('zaehlwerk-dashboard');
    el.fetch = fakeFetch(() => new Promise<Response>(() => undefined));
    document.body.append(el);
    mounted.push(el);
    await el.updateComplete;
    expect(q(el, 'main')?.getAttribute('aria-busy')).toBe('true');
    expect(q(el, '[role=status]')?.textContent).toBe('Loading…');
    await expectNoAxeViolations(el);
  });

  it('shows an error and retry in German', async () => {
    const el = document.createElement('zaehlwerk-dashboard');
    el.setAttribute('locale', 'de');
    el.fetch = fakeFetch(() => jsonResponse({ error: 'unavailable' }, 503));
    document.body.append(el);
    mounted.push(el);
    await vi.waitFor(() => {
      expect(el.load.status).toBe('failed');
    });
    await el.updateComplete;
    expect(el.shadowRoot?.textContent).toContain(
      'Die Zahlen konnten nicht geladen werden.',
    );
    expect(q(el, 'main > button')?.textContent.trim()).toBe('Erneut versuchen');
  });
});

describe('rights and empty states', () => {
  it('lets an audit-only person reach the access log on a fresh install, without period filters', async () => {
    const el = await mount({
      last_day_close: null,
      rights: { view: false, admin: false, audit: true },
    });
    expect(tabs(el)).toEqual(['Access log']);
    expect(q(el, '[part=filters]')).toBeNull();
    expect(el.shadowRoot?.textContent).not.toContain('No numbers yet.');
  });

  it('shows a message when no section is available', async () => {
    const el = await mount({ dimensions: [] }, { sections: 'pages' });
    expect(q(el, '[role=tablist]')).toBeNull();
    expect(el.shadowRoot?.textContent).toContain('Nothing to show');
    const de = await mount(
      { dimensions: [] },
      { sections: 'pages', locale: 'de' },
    );
    expect(de.shadowRoot?.textContent).toContain('Nichts anzuzeigen');
  });

  it('uses the locale heading unless one is set', async () => {
    expect(q(await mount(), 'h2')?.textContent).toBe('Analytics');
    expect(q(await mount({}, { locale: 'de' }), 'h2')?.textContent).toBe(
      'Analyse',
    );
    expect(q(await mount({}, { heading: 'Steward' }), 'h2')?.textContent).toBe(
      'Steward',
    );
  });

  it('names dimensions in the explanation, in German too', async () => {
    const el = await mount(
      { dimensions: ['route', 'referrer_host', 'prop.x'] },
      { locale: 'de' },
    );
    expect(q(el, '#explain')?.textContent).toContain(
      'Seiten, Herkunft und prop.x',
    );
  });
});

describe('theme', () => {
  const token = (el: Element, name: string) =>
    getComputedStyle(el).getPropertyValue(name).trim();

  it('has light and dark defaults and lets the host override them', async () => {
    const el = await mount({}, { theme: 'light' });
    expect(token(el, '--zw-surface')).toBe('#ffffff');
    expect(token(el, '--zw-radius')).toBe('8px');
    el.setAttribute('theme', 'dark');
    await el.updateComplete;
    expect(token(el, '--zw-surface')).toBe('#242424');
    expect(token(el, '--zw-text')).toBe('#efefef');
    el.style.setProperty('--zw-surface', '#123456');
    expect(token(el, '--zw-surface')).toBe('#123456');
  });

  it('reflects the default theme as auto', async () => {
    const el = await mount();
    expect(el.getAttribute('theme')).toBe('auto');
  });

  it('exposes the listed parts', async () => {
    const el = await mount({ day_close_overdue: true });
    for (const part of [
      'header',
      'profile',
      'status',
      'filters',
      'sections',
      'banner',
      'dialog',
    ])
      expect(q(el, `[part~=${part}]`), part).not.toBeNull();
    // The cards are inside the screen; it forwards their part.
    const screen = q(el, 'zw-overview');
    expect(screen?.getAttribute('exportparts')).toBe('card');
    expect(screen?.shadowRoot?.querySelector('[part~=card]')).not.toBeNull();
  });
});

describe('accessibility', () => {
  it.each(['light', 'dark'])('has no axe violations in %s', async (theme) => {
    const el = await mount({ day_close_overdue: true }, { theme });
    await expectNoAxeViolations(el);
    q(el, '#period-button')?.click();
    await el.updateComplete;
    await expectNoAxeViolations(el);
  });

  it('has no axe violations with a dialog open, narrow and in German', async () => {
    const el = await mount({}, { locale: 'de', theme: 'dark' }, '400px');
    await vi.waitFor(() => {
      expect(q(el, 'select')).not.toBeNull();
    });
    q(el, '[part=profile]')?.click();
    await expectNoAxeViolations(el);
  });

  it('draws a 2 px focus ring on keyboard focus', async () => {
    const el = await mount();
    await userEvent.tab();
    const active = focused(el);
    expect(active).toBe(q(el, '[part=profile]'));
    const style = getComputedStyle(active as Element);
    expect(style.outlineStyle).toBe('solid');
    expect(style.outlineWidth).toBe('2px');
    expect(style.outlineOffset).toBe('2px');
  });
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

const drawn = (el: Element) =>
  deepAll(el, 'zw-line-chart').filter((c) => c.shadowRoot?.querySelector('svg'))
    .length;

describe('strict content security policy', () => {
  it('raises no securitypolicyviolation under the policy the core serves', async () => {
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
      const el = await mount({ day_close_overdue: true }, { theme: 'dark' });
      q<HTMLButtonElement>(el, '#period-button')?.click();
      await el.updateComplete;
      q<HTMLButtonElement>(el, '[part=profile]')?.click();
      // Overview, with data, then Pages and a route detail with its chart.
      await vi.waitFor(() => {
        expect(
          deepAll(el, 'zw-bar-table').some(
            (t) => (t as { rows?: unknown[] }).rows?.length,
          ),
        ).toBe(true);
      });
      expect(drawn(el)).toBeGreaterThan(0);
      q<HTMLButtonElement>(el, '[role=tab]:nth-child(2)')?.click();
      await vi.waitFor(() => {
        expect(q(el, 'zw-pages')).not.toBeNull();
      });
      await vi.waitFor(() => {
        expect(
          deepAll(q(el, 'zw-pages') as Element, 'button.rowlink').length,
        ).toBeGreaterThan(0);
      });
      deepAll<HTMLButtonElement>(
        q(el, 'zw-pages') as Element,
        'button.rowlink',
      )[0]?.click();
      await vi.waitFor(() => {
        expect(el.currentView.filters).toEqual({ route: '/processes' });
        expect(drawn(el)).toBeGreaterThan(0);
      });
      deepAll<HTMLButtonElement>(el, '#add-filter')[0]?.click();
      await el.updateComplete;
      // A data screen: the devices card, with its segmented bar and table.
      el.fetch = fakeApi53({
        meta: { ...META, day_close_overdue: true },
        stats: (dims) =>
          answer(
            dims.length === 0
              ? [{ events: 10, visitor_days: 4 }]
              : [{ device: 'desktop', events: 10, visitor_days: 4 }],
          ),
      });
      el.setView({ section: 'devices' });
      await vi.waitFor(() => {
        expect(
          q(el, 'zw-devices-screen')?.shadowRoot?.querySelector('zw-bar-table'),
        ).not.toBeNull();
      });
      // No inline style and no data: URL anywhere, in any shadow tree.
      expect(deepAll(el, '[style]')).toEqual([]);
      expect(deepAll(el, '[src^="data:"], [href^="data:"]')).toEqual([]);
      expect(deepAll(el, 'style')).toEqual([]);
      // Styles reach the shadow root through adoptedStyleSheets.
      expect(getComputedStyle(el).getPropertyValue('--zw-surface').trim()).toBe(
        '#242424',
      );
      // Two frames after the last interaction: violations are queued as events.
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
