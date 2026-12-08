import { describe, expect, it } from 'vitest';
import {
  defaultView,
  formatFragment,
  parseFragment,
  type ViewState,
} from './view-state.js';

describe('view state fragment', () => {
  it('round-trips', () => {
    const view: ViewState = {
      section: 'pages',
      period: { from: '2026-11-01', to: '2026-11-30' },
      compare: false,
      filters: { route: '/a b', device: 'mobile' },
    };
    const f = formatFragment(view);
    expect(f).toBe(
      '#section=pages&period=2026-11-01..2026-11-30&compare=off&filter.device=mobile&filter.route=%2Fa+b',
    );
    expect(parseFragment(f, defaultView())).toEqual(view);
  });

  it('round-trips a preset with comparison on', () => {
    const view = defaultView({ preset: 'last-month' });
    expect(formatFragment(view)).toBe('#section=overview&period=last-month');
    expect(parseFragment(formatFragment(view), defaultView())).toEqual(view);
  });

  it('keeps the base for anything it does not understand', () => {
    const base = defaultView({ preset: '90d' });
    const v = parseFragment(
      '#section=nope&period=2026-02-30..2026-03-01&filter.=x&filter.route=',
      base,
    );
    expect(v).toEqual(base);
  });

  it('refuses a reversed custom range', () => {
    expect(
      parseFragment('#period=2026-11-30..2026-11-01', defaultView()).period,
    ).toEqual({
      preset: '30d',
    });
  });

  it('an empty fragment gives the base view', () => {
    const base = defaultView({ preset: '7d' });
    expect(parseFragment('', base)).toEqual(base);
  });
});

describe('today in the fragment', () => {
  it('round-trips the today preset', () => {
    const view = defaultView({ preset: 'today' });
    expect(formatFragment(view)).toBe('#section=overview&period=today');
    expect(parseFragment('#period=today', defaultView())).toEqual(view);
  });
});
