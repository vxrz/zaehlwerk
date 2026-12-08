import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import './index.js';
import type { ZaehlwerkDashboard } from './dashboard.js';
import type { ZwSavedViews } from './saved-views.js';
import { MAX_VIEWS } from './saved-views-store.js';
import { expectNoAxeViolations } from './test/axe.js';
import { fakeApi } from './test/api-fake.js';

const NOW = Date.parse('2026-12-03T10:00:00Z');
const mounted: Element[] = [];
const KEY = 'zaehlwerk:views:v1:/zw/api/v1';

async function mount(attrs: Record<string, string> = {}) {
  const el = document.createElement('zaehlwerk-dashboard');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.style.width = '900px';
  el.now = () => NOW;
  el.fetch = fakeApi({});
  document.body.append(el);
  mounted.push(el);
  await vi.waitFor(() => {
    expect(el.load.status).toBe('ready');
  });
  await el.updateComplete;
  return el;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const el of mounted.splice(0)) el.remove();
  localStorage.clear();
  window.history.replaceState(null, '', window.location.pathname);
});

const views = (el: ZaehlwerkDashboard) =>
  el.shadowRoot?.querySelector<ZwSavedViews>('zw-saved-views') as ZwSavedViews;
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
const inner = <E extends HTMLElement = HTMLElement>(
  el: ZaehlwerkDashboard,
  sel: string,
) => views(el).shadowRoot?.querySelector<E>(sel) ?? null;
const focusedId = (el: ZaehlwerkDashboard) =>
  views(el).shadowRoot?.activeElement?.id;
const names = (el: ZaehlwerkDashboard) =>
  [...(views(el).shadowRoot?.querySelectorAll('li .name') ?? [])].map(
    (n) => n.textContent,
  );
const status = (el: ZaehlwerkDashboard) =>
  inner(el, '.live')?.textContent.trim();

async function openDialog(el: ZaehlwerkDashboard) {
  inner(el, '#views-button')?.click();
  await views(el).updateComplete;
}

async function saveView(el: ZaehlwerkDashboard, name: string) {
  inner<HTMLInputElement>(el, '#view-name')?.focus();
  await userEvent.keyboard('{Control>}a{/Control}{Backspace}');
  await userEvent.keyboard(name);
  await userEvent.keyboard('{Enter}');
  await views(el).updateComplete;
}

describe('saved views', () => {
  it('saves the view, opens it again and keeps it across mounts', async () => {
    const el = await mount({ 'sync-url': '' });
    el.setView({ section: 'events', compare: false, filters: { name: 'x' } });
    await el.updateComplete;
    await openDialog(el);
    expect(inner(el, 'dialog')?.hasAttribute('open')).toBe(true);
    await saveView(el, 'Events, no compare');
    expect(names(el)).toEqual(['Events, no compare']);
    expect(status(el)).toBe('Saved view “Events, no compare”.');
    expect(focusedId(el)).toBe('view-name');
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown[];
    expect(stored).toEqual([
      {
        name: 'Events, no compare',
        fragment: '#section=events&period=30d&compare=off&filter.name=x',
      },
    ]);

    el.setView({ section: 'pages', compare: true, filters: {} });
    await el.updateComplete;
    inner(el, '[data-open="0"]')?.click();
    await el.updateComplete;
    expect(el.currentView).toMatchObject({
      section: 'events',
      compare: false,
      filters: { name: 'x' },
    });
    expect(inner(el, 'dialog')?.hasAttribute('open')).toBe(false);
    await vi.waitFor(() => {
      expect(focusedId(el)).toBe('views-button');
    });

    const again = await mount();
    await openDialog(again);
    expect(names(again)).toEqual(['Events, no compare']);
  });

  it('keeps two dashboards with different apis apart', async () => {
    const a = await mount({ api: '/a/api/v1' });
    await openDialog(a);
    await saveView(a, 'Only A');
    const b = await mount({ api: '/b/api/v1' });
    await openDialog(b);
    expect(names(b)).toEqual([]);
    expect(localStorage.getItem('zaehlwerk:views:v1:/a/api/v1')).not.toBeNull();
  });

  it('renames by keyboard and puts focus back on the Rename button', async () => {
    const el = await mount();
    await openDialog(el);
    await saveView(el, 'One');
    await saveView(el, 'Two');
    inner(el, '[data-rename="1"]')?.focus();
    await userEvent.keyboard('{Enter}');
    await views(el).updateComplete;
    expect(focusedId(el)).toBe('rename-input');
    await userEvent.keyboard('{Control>}a{/Control}Second{Enter}');
    await views(el).updateComplete;
    await views(el).updateComplete;
    expect(names(el)).toEqual(['One', 'Second']);
    expect(status(el)).toBe('Renamed to “Second”.');
    expect(focusedId(el)).toBe('rename-1');
  });

  it('cancels a rename with Escape without closing the dialog', async () => {
    const el = await mount();
    await openDialog(el);
    await saveView(el, 'One');
    inner(el, '[data-rename="0"]')?.click();
    await views(el).updateComplete;
    await views(el).updateComplete;
    await userEvent.keyboard('{Escape}');
    await views(el).updateComplete;
    await views(el).updateComplete;
    expect(inner(el, 'dialog')?.hasAttribute('open')).toBe(true);
    expect(names(el)).toEqual(['One']);
    expect(focusedId(el)).toBe('rename-0');
  });

  it('deletes, announces it and moves focus to a neighbour', async () => {
    const el = await mount();
    await openDialog(el);
    await saveView(el, 'One');
    await saveView(el, 'Two');
    inner(el, '[data-delete="0"]')?.click();
    await views(el).updateComplete;
    await views(el).updateComplete;
    expect(names(el)).toEqual(['Two']);
    expect(status(el)).toBe('Deleted view “One”.');
    expect(focusedId(el)).toBe('open-0');
    inner(el, '[data-delete="0"]')?.click();
    await views(el).updateComplete;
    await views(el).updateComplete;
    expect(names(el)).toEqual([]);
    expect(focusedId(el)).toBe('view-name');
  });

  it('names every row button after its view and refuses bad names', async () => {
    const el = await mount();
    await openDialog(el);
    await saveView(el, 'One');
    expect(inner(el, '#delete-0')?.getAttribute('aria-labelledby')).toBe(
      'delete-0 name-0',
    );
    await saveView(el, 'one');
    expect(status(el)).toBe('A view named “one” already exists.');
    await saveView(el, ' ');
    expect(status(el)).toContain('Enter a name of 1 to 60');
    expect(names(el)).toEqual(['One']);
  });

  it('stops at the cap and says so', async () => {
    const el = await mount();
    await openDialog(el);
    for (let i = 0; i < MAX_VIEWS; i++) await saveView(el, `v${String(i)}`);
    await saveView(el, 'extra');
    expect(names(el)).toHaveLength(MAX_VIEWS);
    expect(status(el)).toContain(`${String(MAX_VIEWS)} views`);
  });

  it('shows malformed stored entries as nothing and names as text', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify([
        {
          name: '<img src=x onerror=window.__zw=1>',
          fragment: '#section=events&period=7d',
        },
        { name: 'Broken', fragment: 'javascript:window.__zw=1' },
      ]),
    );
    const el = await mount();
    await openDialog(el);
    expect(names(el)).toEqual(['<img src=x onerror=window.__zw=1>']);
    expect(inner(el, 'li img')).toBeNull();
    expect((window as unknown as { __zw?: number }).__zw).toBeUndefined();
    await expectNoAxeViolations(el);
  });

  it('degrades with a message when storage throws on write', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const el = await mount();
    await openDialog(el);
    await saveView(el, 'One');
    expect(status(el)).toContain('Could not save');
    expect(names(el)).toEqual([]);
  });

  it('degrades with a message when storage is unavailable', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const el = await mount();
    await openDialog(el);
    expect(status(el)).toContain('not available here');
    expect(inner(el, '#view-name')).toBeNull();
    await expectNoAxeViolations(el);
  });

  it('is in the page language and tells that views are not shared', async () => {
    const el = await mount({ locale: 'fr' });
    await openDialog(el);
    expect(inner(el, '#views-button')?.textContent.trim()).toBe(
      'Vues enregistrées',
    );
    expect(inner(el, 'dialog .note')?.textContent).toContain('uniquement');
  });

  it('passes axe closed, open, with views, and while renaming', async () => {
    const el = await mount();
    await expectNoAxeViolations(el);
    await openDialog(el);
    await expectNoAxeViolations(el);
    await saveView(el, 'One');
    await saveView(el, 'Two');
    await expectNoAxeViolations(el);
    inner(el, '[data-rename="0"]')?.click();
    await views(el).updateComplete;
    await expectNoAxeViolations(el);
  });
});
