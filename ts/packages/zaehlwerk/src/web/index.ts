// The fetch-style adapter (spec "SDK integration", decision 0005) for Deno,
// Bun, Cloudflare Workers and any `(Request) => Response` function. The
// host gives the route template; the core decides what counts as a view.
import type { Zaehlwerk } from '../core/index.js';
import { inMount, recordFailed } from '../internal/shared.js';

/** A fetch handler; extra arguments (Workers' `env, ctx`) pass through. */
export type FetchHandler<A extends unknown[] = []> = (
  request: Request,
  ...args: A
) => Response | Promise<Response>;

export interface WithZaehlwerkOptions<A extends unknown[] = []> {
  /**
   * The matched route template (`/processes/:id`) for a request, or null.
   * Called after the handler has answered. Never return the raw path.
   */
  route(request: Request, ...args: A): string | null | undefined;
  /**
   * The connection's address. Fetch runtimes expose it differently (Deno
   * `info.remoteAddr.hostname`, Bun `server.requestIP(request)?.address`,
   * Workers the `CF-Connecting-IP` header). Without it the core gets no
   * address: no country, no rate-limit key, and no IP-based visitor hash.
   */
  clientAddress?(request: Request, ...args: A): string | null | undefined;
  /**
   * Keeps the runtime alive until recording is done, e.g. Workers'
   * `ctx.waitUntil(promise)`.
   */
  waitUntil?(promise: Promise<unknown>, request: Request, ...args: A): void;
}

/**
 * Answers requests under `basePath` through `zw.handler` and passes all
 * others to `handler`, whose response is recorded after it is produced.
 */
export function withZaehlwerk<A extends unknown[] = []>(
  zw: Zaehlwerk,
  options: WithZaehlwerkOptions<A>,
  handler: FetchHandler<A>,
): FetchHandler<A> {
  if (typeof (zw as Partial<Zaehlwerk> | undefined)?.record !== 'function')
    throw new TypeError('zaehlwerk/web: a Zählwerk core is required');

  const address = (request: Request, args: A): string | undefined => {
    try {
      return options.clientAddress?.(request, ...args) ?? undefined;
    } catch (error) {
      recordFailed(zw, error);
      return undefined;
    }
  };

  return async (request, ...args) => {
    if (inMount(new URL(request.url).pathname, zw.basePath))
      return zw.handler(request, {
        request,
        remoteAddress: address(request, args),
      });

    const response = await handler(request, ...args);
    try {
      const done = zw
        .record({
          method: request.method,
          url: request.url,
          route: options.route(request, ...args) ?? null,
          status: response.status,
          contentType: response.headers.get('content-type'),
          headers: request.headers,
          remoteAddress: address(request, args),
          request,
        })
        .catch((error: unknown) => {
          recordFailed(zw, error);
        });
      options.waitUntil?.(done, request, ...args);
    } catch (error) {
      recordFailed(zw, error);
    }
    return response;
  };
}
