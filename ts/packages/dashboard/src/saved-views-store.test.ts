import { describe, expect, it } from 'vitest';
import {
  cleanName,
  MAX_NAME,
  MAX_VIEWS,
  parseStored,
  SavedViews,
  viewOf,
} from './saved-views-store.js';
import { defaultView } from './view-state.js';

/** A `Storage` in memory; `fail` makes it throw like a full or blocked one. */
function memory(fail: 'none' | 'write' | 'read' = 'none') {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => {
      if (fail === 'read') throw new Error('blocked');
      return data.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (fail === 'write')
        throw new DOMException('full', 'QuotaExceededError');
      data.set(k, v);
    },
  } as unknown as Storage;
  return { data, storage };
}

const view = {
  ...defaultView({ preset: '7d' }),
  section: 'pages' as const,
  compare: false,
  filters: { route: '/a b' },
};

describe('saved views store', () => {
  it('saves, lists, renames and deletes, keeping the fragment state', () => {
    const { storage, data } = memory();
    const store = new SavedViews('/zw/api/v1', () => storage);
    expect(store.save('  Weekly   pages ', view).ok).toBe(true);
    const [saved, ...rest] = store.list();
    expect(rest).toEqual([]);
    expect(saved?.name).toBe('Weekly pages');
    expect(saved?.fragment).toContain('section=pages');
    expect(viewOf(store.list()[0]?.fragment ?? '')).toEqual(view);
    expect(store.rename('Weekly pages', 'Weekly').ok).toBe(true);
    expect(store.list().map((v) => v.name)).toEqual(['Weekly']);
    expect(store.remove('Weekly').ok).toBe(true);
    expect(store.list()).toEqual([]);
    expect([...data.keys()]).toEqual(['zaehlwerk:views:v1:/zw/api/v1']);
  });

  it('keeps one dashboard instance apart from another', () => {
    const { storage } = memory();
    const a = new SavedViews('/a/api/v1', () => storage);
    const b = new SavedViews('/b/api/v1', () => storage);
    a.save('Mine', view);
    expect(a.list()).toHaveLength(1);
    expect(b.list()).toEqual([]);
  });

  it('refuses bad, taken and too many names', () => {
    const { storage } = memory();
    const store = new SavedViews('x', () => storage);
    const error = (r: ReturnType<typeof store.save>) =>
      r.ok ? undefined : r.error;
    expect(error(store.save('   ', view))).toBe('invalid_name');
    expect(error(store.save('a'.repeat(MAX_NAME + 1), view))).toBe(
      'invalid_name',
    );
    expect(error(store.save('bad\u0000name', view))).toBe('invalid_name');
    expect(store.save('a'.repeat(MAX_NAME), view).ok).toBe(true);
    expect(error(store.save('A'.repeat(MAX_NAME), view))).toBe('taken');
    expect(error(store.rename('nope', 'x'))).toBe('missing');
    expect(error(store.remove('nope'))).toBe('missing');
    for (let i = 1; i < MAX_VIEWS; i++) store.save(`v${String(i)}`, view);
    expect(error(store.save('one more', view))).toBe('full');
    expect(store.list()).toHaveLength(MAX_VIEWS);
  });

  it('ignores malformed, oversized and foreign entries on load', () => {
    const good = {
      name: 'Good',
      fragment: '#section=events&period=30d',
    };
    const raw = JSON.stringify([
      good,
      { name: 'Dup', fragment: good.fragment },
      { name: 'good', fragment: good.fragment },
      { name: '<img src=x onerror=alert(1)>', fragment: 'javascript:alert(1)' },
      { name: 'Not canonical', fragment: '#period=30d&section=events' },
      {
        name: 'Long',
        fragment: `#section=events&period=30d&filter.x=${'y'.repeat(2500)}`,
      },
      { name: 5, fragment: good.fragment },
      { name: 'Missing' },
      null,
      'text',
    ]);
    expect(parseStored(raw).map((v) => v.name)).toEqual(['Good', 'Dup']);
    expect(parseStored('not json')).toEqual([]);
    expect(parseStored('{"a":1}')).toEqual([]);
    expect(parseStored(null)).toEqual([]);
    expect(parseStored(' '.repeat(70_000))).toEqual([]);
  });

  it('caps the number of views read from storage', () => {
    const many = Array.from({ length: MAX_VIEWS * 3 }, (_, i) => ({
      name: `v${String(i)}`,
      fragment: '#section=overview&period=30d',
    }));
    expect(parseStored(JSON.stringify(many))).toHaveLength(MAX_VIEWS);
  });

  it('keeps markup as plain text and never changes a name', () => {
    expect(cleanName('<b>x</b>')).toBe('<b>x</b>');
    expect(cleanName(42)).toBeUndefined();
  });

  it('says so when storage is missing, blocked or full', () => {
    const none = new SavedViews('x', () => undefined);
    expect(none.available).toBe(false);
    expect(none.list()).toEqual([]);
    expect(none.save('a', view)).toMatchObject({
      ok: false,
      error: 'unavailable',
    });
    const full = new SavedViews('x', () => memory('write').storage);
    expect(full.save('a', view)).toMatchObject({
      ok: false,
      error: 'write_failed',
    });
    const blocked = new SavedViews('x', () => memory('read').storage);
    expect(blocked.list()).toEqual([]);
  });
});
