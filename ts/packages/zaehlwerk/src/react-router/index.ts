// zaehlwerk/react-router: `<Pageview />` for single-page apps on React
// Router (spec "SDK integration"). It holds no behaviour of its own: it
// finds the route template of the current location and hands it to
// `pageview()` from `zaehlwerk/browser`. React and React Router are
// optional peer dependencies of this entry point only; the main entry
// never imports it.

import { useEffect, useRef } from 'react';
import { matchRoutes, useLocation, type RouteObject } from 'react-router';
import { pageview, type BeaconOptions } from '../browser/index.js';

export interface PageviewProps extends BeaconOptions {
  /**
   * The route definitions the app's router was built from: the array given
   * to `createBrowserRouter()` or `createMemoryRouter()`, or
   * `createRoutesFromElements(<Route ... />)` for a declarative router. The
   * template is the matched branch's `path` values joined, so a URL is never
   * part of it. Required unless `route` is given.
   */
  routes?: RouteObject[];
  /**
   * A fixed template for this component, such as `/processes/:id`. Wins over
   * `routes`. Use it when the page is not matched by `routes`. Never build
   * it from the URL (`location.pathname`): that would send raw ids.
   */
  route?: string;
}

/**
 * Joins the `path` values of a matched route branch (outermost first) into a
 * template with `:name` parameters. A path that starts with `/` restarts the
 * template, as it does in React Router; routes without a path (layout and
 * index routes) add nothing. A trailing `?` on a segment (an optional
 * segment) is dropped, as the Fastify adapter does. Returns `null` when
 * nothing worth recording is left: a branch that is only a splat (`*`).
 */
export function routeTemplate(
  paths: readonly (string | undefined)[],
): string | null {
  let segments: string[] = [];
  for (const path of paths) {
    if (path === undefined || path === '') continue;
    if (path.startsWith('/')) segments = [];
    for (const segment of path.split('/')) {
      if (segment !== '') segments.push(segment.replace(/\?$/, ''));
    }
  }
  if (segments.length > 0 && segments.every((s) => s === '*')) return null;
  return `/${segments.join('/')}`;
}

/**
 * The template for a pathname (relative to the router's `basename`, as
 * `useLocation()` reports it), or `null` when no route matches or the match
 * is only a splat.
 */
export function templateFor(
  routes: RouteObject[],
  pathname: string,
): string | null {
  const matches = matchRoutes(routes, pathname);
  if (matches === null) return null;
  return routeTemplate(matches.map((m) => m.route.path));
}

/**
 * Sends one page view for each navigation to a different path. Render it
 * once, inside the router (for example in the root layout route). It renders
 * nothing.
 *
 * `basename` needs no handling: `useLocation()` is already relative to it,
 * and the template never contains it.
 */
export function Pageview(props: PageviewProps): null {
  const { routes, route, endpoint, respectGpc } = props;
  const location = useLocation();
  // The last pathname sent. A ref survives React StrictMode's second run of
  // the effect, so a navigation counts once.
  const last = useRef<{ key: string; pathname: string } | null>(null);

  useEffect(() => {
    const seen = last.current;
    if (seen?.key === location.key) return;
    // A new location with the same path (a query or hash change, or a click
    // on the current page's own link) is the same page view.
    last.current = { key: location.key, pathname: location.pathname };
    if (seen?.pathname === location.pathname) return;

    let template: string | null = null;
    if (route !== undefined) template = routeTemplate([route]);
    else if (routes !== undefined)
      template = templateFor(routes, location.pathname);
    if (template === null) return;
    const options: BeaconOptions = {};
    if (endpoint !== undefined) options.endpoint = endpoint;
    if (respectGpc !== undefined) options.respectGpc = respectGpc;
    pageview(template, options);
  }, [location.key, location.pathname, routes, route, endpoint, respectGpc]);

  return null;
}
