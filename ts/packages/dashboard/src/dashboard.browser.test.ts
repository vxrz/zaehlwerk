import { afterEach, describe, expect, it, vi } from 'vitest';
import './index.js';
import type { ZaehlwerkDashboard } from './dashboard.js';
import { ApiError } from './api/errors.js';
import { expectNoAxeViolations } from './test/axe.js';
import { META, fakeFetch, jsonResponse } from './test/fakes.js';

const mounted: Element[] = [];

async function mount(
  fetchFn: ZaehlwerkDashboard['fetch'],
  attrs: Record<string, string> = {},
): Promise<ZaehlwerkDashboard> {
  const el = document.createElement('zaehlwerk-dashboard');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.fetch = fetchFn;
  document.body.append(el);
  mounted.push(el);
  await settled(el);
  return el;
}

async function settled(el: ZaehlwerkDashboard) {
  await el.updateComplete;
  await vi.waitFor(() => {
    expect(el.load.status).not.toBe('loading');
  });
  await el.updateComplete;
}

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  window.history.replaceState(null, '', window.location.pathname);
});

describe('<zaehlwerk-dashboard>', () => {
  it('fetches meta through the client and renders the profile name', async () => {
    const f = fakeFetch(() => jsonResponse(META));
    const el = await mount(f, {
      api: '/zw/api/v1',
      heading: 'Steward analytics',
    });
    const root = el.shadowRoot;
    expect(root?.querySelector('h2')?.textContent).toBe('Steward analytics');
    expect(root?.querySelector('[part=profile]')?.textContent).toContain(
      'internal-betrvg · k 5',
    );
    expect(f.calls.filter((c) => c.includes('/meta'))).toEqual([
      '/zw/api/v1/meta',
    ]);
    await expectNoAxeViolations(el);
  });

  it('draws the default heading without no-heading', async () => {
    const el = await mount(fakeFetch(() => jsonResponse(META)));
    const root = el.shadowRoot;
    expect(root?.querySelector('h2')?.textContent).toBe('Analytics');
    expect(root?.querySelector('main')?.hasAttribute('aria-label')).toBe(false);
  });

  it('draws no heading with no-heading and names the landmark', async () => {
    const el = await mount(
      fakeFetch(() => jsonResponse(META)),
      {
        'no-heading': '',
        locale: 'de',
      },
    );
    const main = el.shadowRoot?.querySelector('main');
    expect(el.shadowRoot?.querySelector('h2')).toBeNull();
    expect(main?.getAttribute('aria-label')).toBe('Analyse');
    await expectNoAxeViolations(el);
  });

  it('names the landmark from the host aria-labelledby or aria-label', async () => {
    const title = document.createElement('h2');
    title.id = 'host-title';
    title.textContent = 'Usage analytics';
    document.body.append(title);
    mounted.push(title);
    const el = await mount(
      fakeFetch(() => jsonResponse(META)),
      {
        'no-heading': '',
        'aria-labelledby': 'host-title',
      },
    );
    const main = el.shadowRoot?.querySelector('main');
    expect(main?.getAttribute('aria-label')).toBe('Usage analytics');
    el.removeAttribute('aria-labelledby');
    el.setAttribute('aria-label', 'Reports');
    await el.updateComplete;
    expect(main?.getAttribute('aria-label')).toBe('Reports');
    await expectNoAxeViolations(el);
  });

  it('uses a host aria-label alone', async () => {
    const el = await mount(
      fakeFetch(() => jsonResponse(META)),
      {
        'no-heading': '',
        'aria-label': 'Reports',
      },
    );
    expect(el.shadowRoot?.querySelector('main')?.ariaLabel).toBe('Reports');
  });

  it('joins the text of several aria-labelledby ids', async () => {
    for (const [id, text] of [
      ['host-a', 'Usage'],
      ['host-b', 'analytics'],
    ] as const) {
      const n = document.createElement('span');
      n.id = id;
      n.textContent = text;
      document.body.append(n);
      mounted.push(n);
    }
    const el = await mount(
      fakeFetch(() => jsonResponse(META)),
      {
        'no-heading': '',
        'aria-labelledby': 'host-a host-b',
      },
    );
    expect(el.shadowRoot?.querySelector('main')?.ariaLabel).toBe(
      'Usage analytics',
    );
  });

  it('falls back when aria-labelledby names no element', async () => {
    const el = await mount(
      fakeFetch(() => jsonResponse(META)),
      {
        'no-heading': '',
        'aria-labelledby': 'missing.example',
        'aria-label': 'Reports',
      },
    );
    const main = el.shadowRoot?.querySelector('main');
    expect(main?.ariaLabel).toBe('Reports');
    el.removeAttribute('aria-label');
    await el.updateComplete;
    expect(main?.ariaLabel).toBe('Analytics');
  });

  it('shows "no rights" on a 403 and fires zw-error', async () => {
    const errors: ApiError[] = [];
    const el = document.createElement('zaehlwerk-dashboard');
    el.addEventListener('zw-error', (e) =>
      errors.push((e as CustomEvent<ApiError>).detail),
    );
    el.fetch = fakeFetch(() => jsonResponse({ error: 'forbidden' }, 403));
    document.body.append(el);
    mounted.push(el);
    await settled(el);
    expect(el.shadowRoot?.textContent).toContain('You do not have access');
    expect(el.shadowRoot?.querySelector('button')).toBeNull();
    expect(errors.map((e) => e.state)).toEqual(['no-rights']);
    await expectNoAxeViolations(el);
  });

  it('shows a retry button on a server error and loads again', async () => {
    let fail = true;
    const el = await mount(
      fakeFetch(() =>
        fail ? jsonResponse({ error: 'unavailable' }, 503) : jsonResponse(META),
      ),
    );
    expect(el.shadowRoot?.textContent).toContain('Could not load the numbers.');
    fail = false;
    el.shadowRoot?.querySelector<HTMLButtonElement>('main > button')?.click();
    await settled(el);
    expect(
      el.shadowRoot?.querySelector('[part=profile]')?.textContent,
    ).toContain('internal-betrvg');
  });

  it('keeps the view in the URL fragment with sync-url and fires zw-view', async () => {
    window.history.replaceState(
      null,
      '',
      '#section=pages&period=7d&filter.route=%2Fa',
    );
    const views: unknown[] = [];
    const el = document.createElement('zaehlwerk-dashboard');
    el.addEventListener('zw-view', (e) =>
      views.push((e as CustomEvent).detail),
    );
    el.setAttribute('sync-url', '');
    el.fetch = fakeFetch(() => jsonResponse(META));
    document.body.append(el);
    mounted.push(el);
    await settled(el);
    expect(el.currentView).toMatchObject({
      section: 'pages',
      period: { preset: '7d' },
      filters: { route: '/a' },
    });
    el.setView({ compare: false });
    await settled(el);
    expect(window.location.hash).toContain('compare=off');
    expect(views.at(-1)).toMatchObject({ section: 'pages', compare: false });
    window.history.back();
    await vi.waitFor(() => {
      expect(el.currentView.compare).toBe(true);
    });
  });

  describe('history', () => {
    async function mountSynced(hash: string) {
      window.history.replaceState(
        null,
        '',
        hash === '' ? window.location.pathname : hash,
      );
      const el = document.createElement('zaehlwerk-dashboard');
      el.setAttribute('sync-url', '');
      el.fetch = fakeFetch(() => jsonResponse(META));
      document.body.append(el);
      mounted.push(el);
      await settled(el);
      return el;
    }

    it.each([
      ['', '#section=overview&period=30d'],
      ['#period=7d', '#section=overview&period=7d'],
    ])('adds no history entry on load from %j', async (start, canonical) => {
      const before = window.history.length;
      await mountSynced(start);
      expect(window.history.length).toBe(before);
      expect(window.location.hash).toBe(canonical);
    });

    it('goes back in one step after one change', async () => {
      const el = await mountSynced('');
      const start = window.location.hash;
      el.setView({ section: 'pages' });
      await settled(el);
      expect(window.location.hash).not.toBe(start);
      window.history.back();
      await vi.waitFor(() => {
        expect(window.location.hash).toBe(start);
        expect(el.currentView.section).toBe('overview');
      });
    });
  });

  it('keeps the section and filters when only the period attribute changes', async () => {
    window.history.replaceState(null, '', '#section=pages&filter.route=%2Fa');
    const el = document.createElement('zaehlwerk-dashboard');
    el.setAttribute('sync-url', '');
    el.fetch = fakeFetch(() => jsonResponse(META));
    document.body.append(el);
    mounted.push(el);
    await settled(el);
    el.setAttribute('period', '90d');
    await settled(el);
    expect(el.currentView).toMatchObject({
      section: 'pages',
      period: { preset: '90d' },
      filters: { route: '/a' },
    });
  });

  it('leaves the URL alone without sync-url', async () => {
    const before = window.location.href;
    const el = await mount(fakeFetch(() => jsonResponse(META)));
    el.setView({ section: 'events' });
    await settled(el);
    expect(window.location.href).toBe(before);
  });
});
