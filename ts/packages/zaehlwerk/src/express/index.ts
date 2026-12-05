// The Express adapter (spec "SDK integration", decision 0005): one
// middleware over the node bridge. Express is an optional peer dependency
// (decision 0002): only types are imported.
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Zaehlwerk } from '../core/index.js';
import { recordOnFinish } from '../internal/node-http.js';
import { zaehlwerkNode } from '../node/index.js';

// The parts of Express's router this adapter reads. `req.baseUrl` holds the
// concrete mount path (`/processes/4711` for a mount at `/processes/:id`),
// so the template is found from the routers instead.
interface RouterLayer {
  rawPath?: unknown;
  route?: unknown;
  handle?: { stack?: RouterLayer[] };
}
interface RouterLike {
  stack?: RouterLayer[];
}

/** Mount templates leading to `route`, found by walking the router tree. */
function mounts(
  stack: RouterLayer[] | undefined,
  route: unknown,
  prefix: string,
  found: string[],
): void {
  for (const layer of stack ?? []) {
    if (layer.route === route) {
      found.push(prefix);
    } else if (Array.isArray(layer.handle?.stack)) {
      const raw = layer.rawPath;
      // An array or RegExp mount has no single template: skip it.
      if (typeof raw !== 'string') continue;
      mounts(
        layer.handle.stack,
        route,
        prefix + (raw === '/' ? '' : raw),
        found,
      );
    }
  }
}

/** Whether a mount template can have produced the concrete `baseUrl`. */
function fits(mount: string, baseUrl: string): boolean {
  const a = mount.split('/');
  const b = baseUrl.split('/');
  return (
    a.length === b.length &&
    a.every((seg, i) => /[:*{(]/.test(seg) || seg === b[i])
  );
}

/**
 * The route template Express matched, or null. `req.route` exists only for
 * a route-level match, so `app.use` middleware, `express.static` and a 404
 * give null. Express's own syntax stays (`/{*splat}`, `/*splat`):
 * the core knows which segments are catch-alls. The mount path comes from
 * the router tree, never from `req.baseUrl`, which holds the concrete
 * values; `baseUrl` only has to fit it. The tree is walked for top-level
 * routes too: when an error handler answers, the router has already reset
 * `baseUrl` while `req.route` is still the nested route, and that must not
 * pass for a top-level one. If the tree does not show the route (a
 * sub-app, a RegExp mount, a router without `rawPath`), the request is not
 * recorded.
 */
function template(req: Request): string | null {
  const route = req.route as { path?: unknown } | undefined;
  const path = route?.path;
  if (typeof path !== 'string') return null; // no match, a RegExp or an array
  const app = req.app as unknown as {
    router?: RouterLike;
    _router?: RouterLike;
  };
  const found: string[] = [];
  mounts((app.router ?? app._router)?.stack, req.route, '', found);
  const mount = found.find((m) => fits(m, req.baseUrl));
  if (mount === undefined) return null;
  const joined = mount + (path === '/' && mount !== '' ? '' : path);
  return joined === '' ? null : joined;
}

/**
 * `app.use(zaehlwerkExpress(zw))`: answers requests under `basePath`
 * (API, collector, dashboard) and passes all others on with `next()`, after
 * arranging for them to be recorded when the response finishes.
 *
 * Mount it on the app itself, before body parsers (the collector reads the
 * raw body), and before the routes it should observe.
 */
export function zaehlwerkExpress(zw: Zaehlwerk): RequestHandler {
  if (typeof (zw as Partial<Zaehlwerk> | undefined)?.record !== 'function')
    throw new TypeError('zaehlwerk/express: a Zählwerk core is required');
  const node = zaehlwerkNode(zw);
  return (req: Request, res: Response, next: NextFunction): void => {
    void node.handle(req, res).then((handled) => {
      if (handled) return;
      // req.route is set by routing: read it when the response finishes.
      recordOnFinish(zw, req, res, () => template(req));
      zw.withRequest(
        {
          headers: req.headers,
          remoteAddress: req.socket.remoteAddress,
          request: req,
        },
        () => {
          next();
        },
      );
    }, next);
  };
}
