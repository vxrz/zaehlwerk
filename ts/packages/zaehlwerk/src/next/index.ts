// zaehlwerk/next: route handlers for the Next.js App Router, Node runtime
// (spec "SDK integration", decision 0005). They map the framework's
// `Request` to the core's handler and hold no behaviour. Next is not
// imported: a route handler takes and returns the web `Request` and
// `Response`. The client `<Pageview />` is `zaehlwerk/next/client`.
import type { Zaehlwerk } from '../core/index.js';

export {
  generateManifest,
  writeManifest,
  type ManifestOptions,
} from './manifest.js';
export {
  PAGE_EXTENSIONS,
  matchTemplate,
  templatesFromFile,
} from './templates.js';

export interface ZaehlwerkNextOptions {
  /**
   * The connection's address. Next gives a route handler no socket, so
   * without this the core has no client address: every beacon shares one
   * rate-limit bucket, and no visitor hash can use the IP address (a
   * visitor then counts by user agent and user id only, as the profile
   * allows). Return the address your platform reports (a header it sets
   * itself, such as `x-real-ip`, never one the client can choose), and set
   * the core's `trustProxy` for `X-Forwarded-For`: the core reads that
   * header, this adapter does not.
   */
  clientAddress?: (request: Request) => string | undefined;
}

/** A route handler of the App Router. */
export type RouteHandler = (request: Request) => Promise<Response>;

/**
 * The route handlers for `app/<basePath>/[[...zw]]/route.ts`:
 * `export const { GET, POST, OPTIONS } = zaehlwerkNext(zw)`. Each passes the
 * request to `zw.handler`, which serves the API, the collector and the
 * dashboard under `basePath` and answers anything else with 404. The request
 * is the one `authorize` and `identify` receive.
 */
export function zaehlwerkNext(
  zw: Zaehlwerk,
  options: ZaehlwerkNextOptions = {},
): { GET: RouteHandler; POST: RouteHandler; OPTIONS: RouteHandler } {
  const handle: RouteHandler = (request) => {
    const remoteAddress = options.clientAddress?.(request);
    return zw.handler(request, {
      request,
      ...(remoteAddress === undefined ? {} : { remoteAddress }),
    });
  };
  return { GET: handle, POST: handle, OPTIONS: handle };
}
