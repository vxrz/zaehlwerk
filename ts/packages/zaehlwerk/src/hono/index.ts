// The Hono adapter (spec "SDK integration", decision 0005): one middleware.
// Hono is an optional peer dependency (decision 0002). It runs on every
// Hono runtime, so nothing here imports node: modules.
import type { Context, MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { Zaehlwerk } from '../core/index.js';
import { inMount, recordFailed } from '../internal/shared.js';

export interface ZaehlwerkHonoOptions {
  /**
   * The connection's address. Hono has no portable way to get it
   * (`hono/conninfo` differs per runtime), so the host passes it, for
   * example `getConnInfo(c).remote.address`. Without it the core gets no
   * address, as with `zaehlwerk/web`: see "Plain Node and fetch runtimes"
   * in the TypeScript guide for what that costs.
   */
  clientAddress?(c: Context): string | null | undefined;
}

/**
 * Converts Hono's path syntax to the spec's template: a regex constraint
 * (`:id{[0-9]+}`) and an optional marker (`:id?`) go; a parameter that
 * matches the rest of the path (`:path{.*}`) becomes `*`.
 */
export function routeTemplate(path: string): string {
  let out = '';
  for (let i = 0; i < path.length; i += 1) {
    const c = path.charAt(i);
    if (c !== '{') {
      out += c;
      continue;
    }
    let depth = 0;
    let j = i;
    for (; j < path.length; j += 1) {
      if (path.charAt(j) === '\\') j += 1;
      else if (path.charAt(j) === '{') depth += 1;
      else if (path.charAt(j) === '}' && --depth === 0) break;
    }
    const constraint = path.slice(i + 1, j);
    if (/^\.[*+]$/.test(constraint)) out = out.replace(/:\w+$/, '*');
    i = j;
  }
  return out.replace(/(:\w+)\?/g, '$1');
}

/**
 * The template of the route handler that answered: the entry at
 * `routeIndex`, which after `next()` is the last handler that ran. An
 * `app.use` entry (method `ALL`, such as `app.use('/*', mw)`) is not a
 * route. Read after `next()`, so it is the handler's path, not this
 * middleware's own.
 */
function template(c: Context): string | null {
  const route = matchedRoutes(c)[c.req.routeIndex];
  return route === undefined || route.method === 'ALL'
    ? null
    : routeTemplate(route.path);
}

/**
 * `app.use(zaehlwerkHono(zw))`: answers requests under `basePath` (API,
 * collector, dashboard) and records every other request after its handler
 * has answered. Register it before the routes it should observe.
 */
export function zaehlwerkHono(
  zw: Zaehlwerk,
  options: ZaehlwerkHonoOptions = {},
): MiddlewareHandler {
  if (typeof (zw as Partial<Zaehlwerk> | undefined)?.record !== 'function')
    throw new TypeError('zaehlwerk/hono: a Zählwerk core is required');

  const address = (c: Context): string | undefined => {
    try {
      return options.clientAddress?.(c) ?? undefined;
    } catch (error) {
      recordFailed(zw, error);
      return undefined;
    }
  };

  return async (c, next) => {
    const request = c.req.raw;
    if (inMount(new URL(request.url).pathname, zw.basePath))
      return zw.handler(request, { request, remoteAddress: address(c) });

    await zw.withRequest(request, () => next());
    try {
      const done = zw
        .record({
          method: request.method,
          url: request.url,
          route: template(c),
          status: c.res.status,
          contentType: c.res.headers.get('content-type'),
          headers: request.headers,
          remoteAddress: address(c),
          request,
        })
        .catch((error: unknown) => {
          recordFailed(zw, error);
        });
      // Workers: keep the runtime alive. Reading executionCtx throws
      // elsewhere.
      try {
        c.executionCtx.waitUntil(done);
      } catch {
        // not on Workers
      }
    } catch (error) {
      recordFailed(zw, error);
    }
    return undefined;
  };
}
