// The Koa adapter (spec "SDK integration", decision 0005): one middleware
// over the node bridge. Koa is an optional peer dependency (decision 0002):
// only types are imported.
import type { Context, Middleware } from 'koa';
import type { Zaehlwerk } from '../core/index.js';
import { recordOnFinish } from '../internal/node-http.js';
import { zaehlwerkNode } from '../node/index.js';

/**
 * The route template `@koa/router` matched, or null. Koa itself has no
 * routing: without a router, or for a request that only reached other
 * middleware, there is no template and the request is not recorded.
 * `@koa/router` keeps the full path of the matched route layer, a router
 * prefix included, in `ctx._matchedRoute`; a RegExp route has no template.
 */
function template(ctx: Context): string | null {
  const route = (ctx as { _matchedRoute?: unknown })._matchedRoute;
  return typeof route === 'string' && route !== '' ? route : null;
}

/**
 * `app.use(zaehlwerkKoa(zw))`: answers requests under `basePath` (API,
 * collector, dashboard) and passes all others on with `next()`, after
 * arranging for them to be recorded when the response finishes.
 *
 * Mount it first, before body parsers (the collector reads the raw body)
 * and before the router it should observe.
 */
export function zaehlwerkKoa(zw: Zaehlwerk): Middleware {
  if (typeof (zw as Partial<Zaehlwerk> | undefined)?.record !== 'function')
    throw new TypeError('zaehlwerk/koa: a Zählwerk core is required');
  const node = zaehlwerkNode(zw);
  return async (ctx, next) => {
    if (await node.handle(ctx.req, ctx.res)) {
      ctx.respond = false; // the bridge wrote the response
      return;
    }
    // The router sets its match while handling: read it when the response
    // finishes.
    recordOnFinish(zw, ctx.req, ctx.res, () => template(ctx));
    await zw.withRequest(
      {
        headers: ctx.req.headers,
        remoteAddress: ctx.req.socket.remoteAddress,
        request: ctx.req,
      },
      next,
    );
  };
}
