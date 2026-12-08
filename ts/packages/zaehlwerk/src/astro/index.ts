// The Astro adapter (spec "SDK integration", decision 0005): one middleware.
// Astro is an optional peer dependency (decision 0002): only types are
// imported. Server views come from the middleware; with Astro's view
// transitions (`<ClientRouter />`) navigations are client-side, and
// `pageviewOnPageLoad` sends the beacon for them.
import type { APIContext, MiddlewareHandler } from 'astro';
import { pageview } from '../browser/index.js';
import type { BeaconOptions } from '../browser/index.js';
import type { Zaehlwerk } from '../core/index.js';
import { beaconOptions } from '../internal/beacon-options.js';
import { bracketTemplate } from '../internal/bracket-route.js';
import { inMount, recordFailed } from '../internal/shared.js';

export { bracketTemplate as routeTemplate };

export interface ZaehlwerkAstroOptions {
  /**
   * Keeps the runtime alive until recording is done, e.g. Cloudflare's
   * `context.locals.cfContext.waitUntil(promise)`.
   */
  waitUntil?(promise: Promise<unknown>, context: APIContext): void;
}

/**
 * `defineMiddleware(zaehlwerkAstro(zw))` or `sequence(zaehlwerkAstro(zw), …)`
 * in `src/middleware.ts`: answers requests under `basePath` (API,
 * collector, dashboard) and records every other request after Astro has
 * answered it, with `context.routePattern` as the template. Needs on-demand
 * rendering (`output: 'server'` or `export const prerender = false`): a
 * prerendered page is not served by the middleware.
 */
export function zaehlwerkAstro(
  zw: Zaehlwerk,
  options: ZaehlwerkAstroOptions = {},
): MiddlewareHandler {
  if (typeof (zw as Partial<Zaehlwerk> | undefined)?.record !== 'function')
    throw new TypeError('zaehlwerk/astro: a Zählwerk core is required');

  // clientAddress throws when the platform adapter cannot tell.
  const address = (context: APIContext): string | undefined => {
    try {
      return context.clientAddress;
    } catch {
      return undefined;
    }
  };

  return async (context, next) => {
    const { request } = context;
    const remoteAddress = address(context);
    if (inMount(context.url.pathname, zw.basePath))
      return zw.handler(request, { request, remoteAddress });

    const response = await zw.withRequest(
      { headers: request.headers, remoteAddress, request },
      () => next(),
    );
    try {
      const done = zw
        .record({
          method: request.method,
          // Read after next(): a rewrite changes the pattern.
          route: bracketTemplate(context.routePattern),
          status: response.status,
          contentType: response.headers.get('content-type'),
          headers: request.headers,
          remoteAddress,
          request,
        })
        .catch((error: unknown) => {
          recordFailed(zw, error);
        });
      options.waitUntil?.(done, context);
    } catch (error) {
      recordFailed(zw, error);
    }
    return response;
  };
}

export interface PageviewOnPageLoadOptions extends BeaconOptions {
  /**
   * Also send for the first page load. Default false: the server already
   * recorded it. Set it for prerendered pages or when `views` is `'none'`.
   */
  enter?: boolean;
}

/**
 * For a script in the layout: `pageviewOnPageLoad()`. On every
 * `astro:page-load` after the first it sends the beacon with the template
 * the layout put on the root element, `<html data-zw-route={Astro.routePattern}>`
 * (Astro swaps it on each navigation). Returns a function that stops it.
 */
export function pageviewOnPageLoad(
  options: PageviewOnPageLoadOptions = {},
): () => void {
  const { enter, endpoint, respectGpc } = options;
  let first = true;
  const onLoad = (): void => {
    const isFirst = first;
    first = false;
    if (isFirst && enter !== true) return;
    const template = bracketTemplate(
      document.documentElement.getAttribute('data-zw-route'),
    );
    if (template === null) return;
    pageview(template, beaconOptions({ endpoint, respectGpc }));
  };
  document.addEventListener('astro:page-load', onLoad);
  return () => {
    document.removeEventListener('astro:page-load', onLoad);
  };
}
