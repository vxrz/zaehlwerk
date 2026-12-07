// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { StrictMode, createElement, type ReactNode } from 'react';
import {
  MemoryRouter,
  RouterProvider,
  createMemoryRouter,
  createRoutesFromElements,
  Route,
  Routes,
  useNavigate,
  type RouteObject,
} from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pageview, routeTemplate, templateFor } from './index.js';

const page = (): ReactNode => null;

const routes: RouteObject[] = [
  {
    path: '/',
    Component: () => createElement(Pageview, { routes }),
    children: [
      { index: true, Component: page },
      {
        path: 'processes',
        children: [
          { index: true, Component: page },
          { path: ':id', Component: page },
          { path: ':id/runs/:runId', Component: page },
        ],
      },
      { path: 'docs/*', Component: page },
      { path: 'plain', Component: page },
      { path: '*', Component: page },
    ],
  },
];

let beacon: ReturnType<typeof vi.fn>;
const sent = (): string[] =>
  beacon.mock.calls.map(
    (c) => (JSON.parse(c[1] as string) as { route: string }).route,
  );

beforeEach(() => {
  beacon = vi.fn(() => true);
  Object.defineProperty(navigator, 'sendBeacon', {
    value: beacon,
    configurable: true,
  });
});
afterEach(() => {
  cleanup();
});

/** Renders the routes in a data router at `start`; returns its navigate. */
function mount(
  start: string,
  opts: { basename?: string; strict?: boolean } = {},
) {
  const router = createMemoryRouter(routes, {
    initialEntries: [start],
    ...(opts.basename ? { basename: opts.basename } : {}),
  });
  const tree = createElement(RouterProvider, { router });
  render(opts.strict ? createElement(StrictMode, null, tree) : tree);
  return (to: string) => act(() => router.navigate(to));
}

describe('routeTemplate', () => {
  it('joins paths, drops layout and index routes, restarts on an absolute path', () => {
    expect(routeTemplate(['/', undefined, 'processes', ':id'])).toBe(
      '/processes/:id',
    );
    expect(routeTemplate(['/', undefined])).toBe('/');
    expect(routeTemplate(['/a', 'b', '/c', 'd'])).toBe('/c/d');
    expect(routeTemplate(['x', '', 'y/'])).toBe('/x/y');
  });
  it('drops optional markers and keeps a splat after a prefix', () => {
    expect(routeTemplate(['/:lang?', 'about'])).toBe('/:lang/about');
    expect(routeTemplate(['/', 'files/*'])).toBe('/files/*');
  });
  it('returns null for a branch that is only a splat', () => {
    expect(routeTemplate(['*'])).toBeNull();
    expect(routeTemplate(['/', '*'])).toBeNull();
    expect(routeTemplate(['/*'])).toBeNull();
  });
});

describe('<Pageview /> with a data router', () => {
  it('sends the matched template on mount and on each navigation', async () => {
    const go = mount('/');
    expect(sent()).toEqual(['/']);
    await go('/processes');
    await go('/processes/4711');
    await go('/processes/4711/runs/9');
    expect(sent()).toEqual([
      '/',
      '/processes',
      '/processes/:id',
      '/processes/:id/runs/:runId',
    ]);
    // Each body is exactly the template: nothing of the URL.
    expect(beacon.mock.calls.map((c) => c[1] as string)).toEqual([
      '{"route":"/"}',
      '{"route":"/processes"}',
      '{"route":"/processes/:id"}',
      '{"route":"/processes/:id/runs/:runId"}',
    ]);
  });

  it('sends again on back and forward, and after a splat-only page', async () => {
    const go = mount('/plain');
    await go('/processes/1');
    await go('/plain');
    await go('/nowhere');
    await go('/plain');
    const back = -1 as unknown as string; // router.navigate(-1)
    await go(back); // to /nowhere: a splat, nothing
    await go(back); // to /plain again
    expect(sent()).toEqual([
      '/plain',
      '/processes/:id',
      '/plain',
      '/plain',
      '/plain',
    ]);
  });

  it('records an index route as its parent path', () => {
    mount('/processes');
    expect(sent()).toEqual(['/processes']);
  });

  it('never records a route that is only a splat', async () => {
    const go = mount('/');
    await go('/nowhere/at/all');
    await go('/plain');
    expect(sent()).toEqual(['/', '/plain']);
  });

  it('records a splat after a prefix as /prefix/*', async () => {
    const go = mount('/');
    await go('/docs/a/b/c');
    expect(sent()).toEqual(['/', '/docs/*']);
  });

  it('leaves the base path out of the template', async () => {
    const go = mount('/steward/processes/12', { basename: '/steward' });
    await go('/plain');
    expect(sent()).toEqual(['/processes/:id', '/plain']);
  });

  it('counts a navigation once, also in StrictMode and on re-render', async () => {
    const go = mount('/', { strict: true });
    expect(sent()).toEqual(['/']);
    await go('/plain');
    expect(sent()).toEqual(['/', '/plain']);
  });

  it('does not count a query or hash change or the same page again', async () => {
    const go = mount('/processes/1');
    await go('/processes/1?tab=runs');
    await go('/processes/1?tab=runs#top');
    await go('/processes/1');
    await go('/processes/2');
    expect(sent()).toEqual(['/processes/:id', '/processes/:id']);
  });
});

describe('<Pageview /> with a declarative router', () => {
  const tree = createRoutesFromElements(
    createElement(
      Route,
      { path: '/' },
      createElement(Route, { path: 'processes/:id', element: null }),
    ),
  );
  let navigate: ReturnType<typeof useNavigate> = () => Promise.resolve();
  function Nav(): null {
    navigate = useNavigate();
    return null;
  }

  it('takes the template from the routes prop, with a basename', async () => {
    render(
      createElement(
        MemoryRouter,
        { basename: '/app', initialEntries: ['/app/processes/7'] },
        createElement(Pageview, { routes: tree }),
        createElement(Nav),
      ),
    );
    expect(sent()).toEqual(['/processes/:id']);
    await act(() => navigate('/processes/8'));
    expect(sent()).toEqual(['/processes/:id', '/processes/:id']);
  });

  it('uses the route prop as is, and sends nothing for a splat-only one', () => {
    render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/x/1'] },
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: 'x/:n',
            element: createElement(Pageview, { route: '/x/:n' }),
          }),
          createElement(Route, {
            path: '*',
            element: createElement(Pageview, { route: '*' }),
          }),
        ),
      ),
    );
    expect(sent()).toEqual(['/x/:n']);
  });

  it('sends nothing without routes or route', () => {
    render(createElement(MemoryRouter, null, createElement(Pageview)));
    expect(beacon).not.toHaveBeenCalled();
  });
});

describe('options', () => {
  it('passes endpoint, and respectGpc suppresses the beacon', () => {
    const t = [{ path: '/', Component: page }];
    Object.defineProperty(navigator, 'globalPrivacyControl', {
      value: true,
      configurable: true,
    });
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(Pageview, {
          routes: t,
          endpoint: '/a/collect',
          respectGpc: true,
        }),
      ),
    );
    expect(beacon).not.toHaveBeenCalled();
    Reflect.deleteProperty(navigator, 'globalPrivacyControl');
    cleanup();
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(Pageview, { routes: t, endpoint: '/a/collect' }),
      ),
    );
    expect(beacon.mock.calls[0]?.[0]).toBe('/a/collect');
  });
});

describe('basePath', () => {
  it('posts to <basePath>/collect', () => {
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(Pageview, {
          routes: [{ path: '/', Component: page }],
          basePath: '/analytics',
        }),
      ),
    );
    expect(beacon.mock.calls[0]?.[0]).toBe('/analytics/collect');
  });
});

describe('templateFor', () => {
  it('is null when nothing matches', () => {
    expect(templateFor([{ path: '/a' }], '/b')).toBeNull();
  });
});
