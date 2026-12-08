// The SvelteKit adapter (spec "SDK integration", decision 0005): one `handle`
// hook. SvelteKit is an optional peer dependency (decision 0002): only types
// are imported. Server views come from the hook; client-side navigations
// send the beacon from `afterNavigate` (`pageviewOnNavigate`).
import type { RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { pageview } from '../browser/index.js';
import type { BeaconOptions } from '../browser/index.js';
import type { Zaehlwerk } from '../core/index.js';
import { beaconOptions } from '../internal/beacon-options.js';
import { bracketTemplate } from '../internal/bracket-route.js';
import { inMount, recordFailed } from '../internal/shared.js';

export { bracketTemplate as routeTemplate };

export interface ZaehlwerkSvelteKitOptions {
  /**
   * Keeps the runtime alive until recording is done, e.g. Cloudflare's
   * `event.platform.ctx.waitUntil(promise)`.
   */
  waitUntil?(promise: Promise<unknown>, event: RequestEvent): void;
}

/**
 * `export const handle = zaehlwerkSvelteKit(zw)` in `src/hooks.server.ts`
 * (or one entry of `sequence()`): answers requests under `basePath` (API,
 * collector, dashboard) and records every other request after SvelteKit has
 * answered it, with `event.route.id` as the template. A request that
 * matched no route (`route.id` null) is not recorded.
 */
export function zaehlwerkSvelteKit(
  zw: Zaehlwerk,
  options: ZaehlwerkSvelteKitOptions = {},
): Handle {
  if (typeof (zw as Partial<Zaehlwerk> | undefined)?.record !== 'function')
    throw new TypeError('zaehlwerk/sveltekit: a Zählwerk core is required');

  // getClientAddress() throws when the platform adapter cannot tell.
  const address = (event: RequestEvent): string | undefined => {
    try {
      return event.getClientAddress();
    } catch {
      return undefined;
    }
  };

  return async ({ event, resolve }) => {
    const { request } = event;
    const remoteAddress = address(event);
    if (inMount(event.url.pathname, zw.basePath))
      return zw.handler(request, { request, remoteAddress });

    const response = await zw.withRequest(
      { headers: request.headers, remoteAddress, request },
      () => resolve(event),
    );
    try {
      const done = zw
        .record({
          method: request.method,
          route: bracketTemplate(event.route.id),
          status: response.status,
          contentType: response.headers.get('content-type'),
          headers: request.headers,
          remoteAddress,
          request,
        })
        .catch((error: unknown) => {
          recordFailed(zw, error);
        });
      options.waitUntil?.(done, event);
    } catch (error) {
      recordFailed(zw, error);
    }
    return response;
  };
}

/** The part of SvelteKit's `Navigation` this adapter reads. */
export interface NavigationLike {
  type: string;
  to: { route: { id: string | null } } | null;
}

export interface PageviewOnNavigateOptions extends BeaconOptions {
  /**
   * Also send for the first page load (`type: 'enter'`). Default false: the
   * server already recorded it. Set it when pages are not rendered on the
   * server (`ssr = false`, a static fallback) or `views` is `'none'`.
   */
  enter?: boolean;
}

/**
 * For the root layout: `afterNavigate(pageviewOnNavigate())`. Sends the
 * beacon with the route template of the page navigated to. The server
 * counts the first load, so that one is skipped unless `enter` is set; a
 * page must be counted by one side only, or it counts twice.
 */
export function pageviewOnNavigate(
  options: PageviewOnNavigateOptions = {},
): (navigation: NavigationLike) => void {
  const { enter, endpoint, respectGpc } = options;
  return (navigation) => {
    if (navigation.type === 'enter' && enter !== true) return;
    const template = bracketTemplate(navigation.to?.route.id);
    if (template === null) return;
    pageview(template, beaconOptions({ endpoint, respectGpc }));
  };
}
