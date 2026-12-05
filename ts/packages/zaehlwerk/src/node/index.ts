// The plain node:http adapter (spec "SDK integration", decision 0005). It
// needs no framework: the host gives the route template, the core decides
// what counts as a view.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { COLLECT_MAX_BODY_LIMIT } from '../core/collect.js';
import type { Zaehlwerk } from '../core/index.js';
import {
  BridgeError,
  requestUrl,
  sendResponse,
  toRequest,
} from '../internal/node-http.js';
import { inMount, recordFailed } from '../internal/shared.js';

// Responses already hooked by `record`, so a second call records nothing.
const hooked = new WeakSet<ServerResponse>();

export interface ZaehlwerkNode {
  /**
   * Answers the request when it is under `basePath` (API, collector,
   * dashboard) and returns true; returns false for any other request, so
   * the host handles it. Never records the request. Does not throw.
   */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /**
   * Records the request when `res` finishes, with the route template the
   * host matched (`/processes/:id`) or null for none. Never pass the raw
   * path. Returns at once; a failure goes to `onWarning` and never reaches
   * the response. Only the first call per response counts.
   */
  record(req: IncomingMessage, res: ServerResponse, route: string | null): void;
}

/** `const zwNode = zaehlwerkNode(zw)`, then `handle` and `record`. */
export function zaehlwerkNode(zw: Zaehlwerk): ZaehlwerkNode {
  if (typeof (zw as Partial<Zaehlwerk> | undefined)?.record !== 'function')
    throw new TypeError('zaehlwerk/node: a Zählwerk core is required');

  return {
    async handle(req, res) {
      const url = requestUrl(req);
      if (url === null || !inMount(url.pathname, zw.basePath)) return false;
      try {
        const request = await toRequest(req, url, COLLECT_MAX_BODY_LIMIT);
        const response = await zw.handler(request, {
          request: req,
          remoteAddress: req.socket.remoteAddress,
        });
        await sendResponse(res, response, req.method === 'HEAD');
      } catch (error) {
        if (res.headersSent) {
          res.destroy();
        } else {
          const status = error instanceof BridgeError ? error.status : 500;
          const code =
            error instanceof BridgeError ? error.code : 'internal_error';
          res.statusCode = status;
          res.setHeader('content-type', 'application/json');
          res.setHeader('cache-control', 'no-store');
          res.end(JSON.stringify({ error: code }));
        }
      }
      return true;
    },

    record(req, res, route) {
      if (hooked.has(res)) return;
      hooked.add(res);
      res.once('finish', () => {
        try {
          const contentType = res.getHeader('content-type');
          void zw
            .record({
              method: req.method ?? 'GET',
              route,
              status: res.statusCode,
              contentType: typeof contentType === 'string' ? contentType : null,
              headers: req.headers,
              remoteAddress: req.socket.remoteAddress,
              request: req,
            })
            .catch((error: unknown) => {
              recordFailed(zw, error);
            });
        } catch (error) {
          recordFailed(zw, error);
        }
      });
    },
  };
}
