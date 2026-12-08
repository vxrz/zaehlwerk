// The Nuxt adapter (spec "SDK integration", decision 0005): one Nitro
// server middleware over the node bridge, for Nitro's Node presets. Nuxt,
// Nitro and h3 are optional peers (decision 0002): none is imported, the
// event is described by the few fields this adapter reads.
//
// Nitro matches a page request to the one renderer route, so the template
// of a page comes from vue-router: an app plugin passes it to the event with
// `setPageRoute`, and the middleware reads it when the response finishes.
// API and server routes use the route Nitro's router matched.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pageview } from '../browser/index.js';
import type { BeaconOptions } from '../browser/index.js';
import type { RequestContext, Zaehlwerk } from '../core/index.js';
import { beaconOptions } from '../internal/beacon-options.js';
import { recordOnFinish } from '../internal/node-http.js';
import { zaehlwerkNode } from '../node/index.js';

/** The part of an h3 event (Nuxt 4, Nitro 2, h3 1) this adapter reads. */
export interface NuxtEventLike {
  node: { req: IncomingMessage; res: ServerResponse };
  context: { matchedRoute?: { path?: string }; [key: string]: unknown };
}

const KEY = 'zaehlwerkRoute';
const SEGMENT = /^:([A-Za-z_][A-Za-z0-9_]*)(?:\((?:.*)\))?([?*+])?$/;
const CATCH_ALL = /\(\.[*+]\)/;

/**
 * The spec's template for a route path as vue-router or Nitro's router
 * writes it, or null when it has none:
 *
 * - `:id`, `:id?` and `:id(\\d+)` (Nuxt writes `:id()`) are `:id`;
 * - `:path(.*)*`, `:path+`, `:path*`, `**` and `**:name` are `*`, which must
 *   be the last segment;
 * - a segment that mixes text and a parameter has no template, and the
 *   route is not recorded.
 */
export function routeTemplate(path: string | null | undefined): string | null {
  if (typeof path !== 'string' || !path.startsWith('/')) return null;
  const out: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '') continue;
    if (segment.startsWith('**')) {
      out.push('*');
    } else if (segment.startsWith(':')) {
      const m = SEGMENT.exec(segment);
      if (m === null) return null;
      const rest = CATCH_ALL.test(segment) || m[2] === '*' || m[2] === '+';
      out.push(rest ? '*' : `:${m[1] ?? ''}`);
    } else if (/[:()[\]]/.test(segment)) {
      return null;
    } else {
      out.push(segment);
    }
  }
  const star = out.indexOf('*');
  if (star >= 0 && star !== out.length - 1) return null;
  return `/${out.join('/')}`;
}

/**
 * For the server side of a Nuxt plugin: remembers the matched vue-router
 * path on the event so the middleware records it, for example
 * `setPageRoute(useRequestEvent(), to.matched.at(-1)?.path)` in
 * `router.afterEach`. Never pass the raw path.
 */
export function setPageRoute(
  event: Pick<NuxtEventLike, 'context'> | undefined,
  path: string | null | undefined,
): void {
  if (event !== undefined) event.context[KEY] = routeTemplate(path);
}

export interface ZaehlwerkNuxt {
  /**
   * The server middleware: `export default defineEventHandler(zw.handler)`
   * in `server/middleware/zaehlwerk.ts`. Answers requests under `basePath`
   * (API, collector, dashboard); records every other request when its
   * response finishes. Returns nothing, so Nitro goes on.
   */
  handler(event: NuxtEventLike): Promise<void>;
  /**
   * What `zw.track(name, props, { request })` needs in a Nitro handler.
   * Nitro middleware cannot wrap the handlers that follow it, so unlike the
   * other adapters the request is passed by hand.
   */
  requestContext(event: NuxtEventLike): RequestContext;
}

/** `const zwNuxt = zaehlwerkNuxt(zw)`, then `zwNuxt.handler`. */
export function zaehlwerkNuxt(zw: Zaehlwerk): ZaehlwerkNuxt {
  if (typeof (zw as Partial<Zaehlwerk> | undefined)?.record !== 'function')
    throw new TypeError('zaehlwerk/nuxt: a Zählwerk core is required');
  const node = zaehlwerkNode(zw);

  const template = (event: NuxtEventLike): string | null => {
    const page = event.context[KEY];
    if (typeof page === 'string') return page;
    return routeTemplate(event.context.matchedRoute?.path);
  };

  return {
    async handler(event) {
      const { req, res } = event.node;
      if (await node.handle(req, res)) return;
      // The router sets its match while handling: read it when the response
      // finishes.
      recordOnFinish(zw, req, res, () => template(event));
    },
    requestContext(event) {
      const { req } = event.node;
      return {
        headers: req.headers,
        remoteAddress: req.socket.remoteAddress,
        request: event,
      };
    },
  };
}

/** The part of vue-router's `RouteLocationNormalized` this adapter reads. */
export interface RouteLike {
  matched: readonly { path: string }[];
}

/**
 * For the client side of a Nuxt plugin: sends the beacon with the template
 * of the page navigated to, for example in `router.afterEach((to, from) =>
 * { if (from !== START_LOCATION) pageviewForRoute(to) })`. The server counts
 * the first load, so skip it there. Returns whether a beacon was sent.
 */
export function pageviewForRoute(
  route: RouteLike,
  options: BeaconOptions = {},
): boolean {
  const template = routeTemplate(route.matched.at(-1)?.path);
  if (template === null) return false;
  return pageview(template, beaconOptions(options));
}
