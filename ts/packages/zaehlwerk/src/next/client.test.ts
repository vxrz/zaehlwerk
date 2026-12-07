// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { StrictMode, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => {
  const state: { pathname: string | null } = { pathname: '/' };
  return state;
});
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

import { Pageview, type PageviewProps } from './client.js';

const MANIFEST = [
  '/',
  '/processes',
  '/processes/:id',
  '/processes/new',
  '/docs/*',
];

let beacon: ReturnType<typeof vi.fn>;
const sent = (): string[] =>
  beacon.mock.calls.map(
    (c) => (JSON.parse(c[1] as string) as { route: string }).route,
  );

beforeEach(() => {
  nav.pathname = '/';
  beacon = vi.fn(() => true);
  Object.defineProperty(navigator, 'sendBeacon', {
    value: beacon,
    configurable: true,
  });
});
afterEach(() => {
  cleanup();
});

/** Renders `<Pageview />`; `go` is a navigation followed by a re-render. */
function mount(props: PageviewProps, strict = false) {
  const element = (p: PageviewProps) => {
    const view = createElement(Pageview, p);
    return strict ? createElement(StrictMode, null, view) : view;
  };
  const view = render(element(props));
  return {
    go: (pathname: string | null, next: PageviewProps = props) => {
      nav.pathname = pathname;
      view.rerender(element(next));
    },
  };
}

describe('<Pageview /> with a manifest', () => {
  it('sends the template of each navigation, never the path', () => {
    nav.pathname = '/processes/4711';
    const { go } = mount({ manifest: MANIFEST });
    go('/processes/new');
    go('/docs/a/b');
    expect(sent()).toEqual(['/processes/:id', '/processes/new', '/docs/*']);
    expect(beacon.mock.calls.map((c) => c[1] as string)).toEqual([
      '{"route":"/processes/:id"}',
      '{"route":"/processes/new"}',
      '{"route":"/docs/*"}',
    ]);
    expect(JSON.stringify(beacon.mock.calls)).not.toContain('4711');
  });

  it('sends nothing for a pathname without a match', () => {
    nav.pathname = '/secret/4711';
    const { go } = mount({ manifest: MANIFEST });
    go('/processes/1/2/3');
    go(null);
    expect(beacon).not.toHaveBeenCalled();
  });

  it('sends nothing without a route or a manifest', () => {
    const { go } = mount({});
    go('/processes');
    expect(beacon).not.toHaveBeenCalled();
  });

  it('sends nothing for an empty manifest', () => {
    mount({ manifest: [] });
    expect(beacon).not.toHaveBeenCalled();
  });
});

describe('<Pageview /> with a route', () => {
  it('sends the fixed template, whatever the pathname is', () => {
    nav.pathname = '/processes/4711';
    mount({ route: '/processes/:id' });
    expect(sent()).toEqual(['/processes/:id']);
  });

  it('wins over the manifest', () => {
    nav.pathname = '/processes';
    mount({ route: '/custom', manifest: MANIFEST });
    expect(sent()).toEqual(['/custom']);
  });

  it('sends nothing for an empty route', () => {
    mount({ route: '', manifest: MANIFEST });
    expect(beacon).not.toHaveBeenCalled();
  });
});

describe('<Pageview /> once per navigation', () => {
  it('does not send again on a re-render or a new manifest array', () => {
    nav.pathname = '/processes';
    const { go } = mount({ manifest: MANIFEST });
    go('/processes');
    go('/processes', { manifest: [...MANIFEST] });
    expect(sent()).toEqual(['/processes']);
  });

  it('sends once under StrictMode', () => {
    nav.pathname = '/processes';
    const { go } = mount({ manifest: MANIFEST }, true);
    go('/processes');
    expect(sent()).toEqual(['/processes']);
  });

  it('sends again on a return to an earlier page', () => {
    const { go } = mount({ manifest: MANIFEST });
    go('/processes');
    go('/');
    go('/processes');
    expect(sent()).toEqual(['/', '/processes', '/', '/processes']);
  });
});

describe('<Pageview /> options', () => {
  it('sends to a custom endpoint', () => {
    mount({ manifest: MANIFEST, endpoint: '/admin/analytics/collect' });
    expect(beacon.mock.calls[0]?.[0]).toBe('/admin/analytics/collect');
  });

  it('sends to <basePath>/collect', () => {
    mount({ manifest: MANIFEST, basePath: '/analytics' });
    expect(beacon.mock.calls[0]?.[0]).toBe('/analytics/collect');
  });

  it('defaults to /zw/collect', () => {
    mount({ manifest: MANIFEST });
    expect(beacon.mock.calls[0]?.[0]).toBe('/zw/collect');
  });

  it('sends nothing under Global Privacy Control with respectGpc', () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', {
      value: true,
      configurable: true,
    });
    try {
      mount({ manifest: MANIFEST, respectGpc: true });
      expect(beacon).not.toHaveBeenCalled();
      cleanup();
      mount({ manifest: MANIFEST });
      expect(beacon).toHaveBeenCalledTimes(1);
    } finally {
      Reflect.deleteProperty(navigator, 'globalPrivacyControl');
    }
  });
});
