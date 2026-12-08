// The bridge between node:http and fetch-style Request/Response, shared by
// the adapters that run on node:http (zaehlwerk/node, later Express). It
// holds no analytics behaviour (decision 0005).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebStream } from 'node:stream/web';
import type { Zaehlwerk } from '../core/index.js';
import { recordFailed } from './shared.js';

/** A request the bridge refuses before the core sees it. */
export class BridgeError extends Error {
  constructor(
    readonly status: 400 | 413,
    readonly code: 'bad_request' | 'payload_too_large',
  ) {
    super(code);
  }
}

// A Host header that is a plain host[:port]; anything else (a path, query,
// credentials or spaces smuggled in) is not trusted to build the URL.
const HOST = /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

/**
 * The absolute URL of a node request, or null if it cannot be one. The path
 * always comes from `req.url` alone, so a crafted Host header cannot move a
 * request into or out of `basePath`; an invalid Host becomes `localhost`.
 * Absolute-form and asterisk-form targets (proxy requests) are not ours.
 */
export function requestUrl(req: IncomingMessage): URL | null {
  const target = req.url ?? '/';
  if (!target.startsWith('/')) return null;
  const scheme = 'encrypted' in req.socket ? 'https' : 'http';
  const host = req.headers.host;
  try {
    return new URL(
      `${scheme}://${host !== undefined && HOST.test(host) ? host : 'localhost'}${target}`,
    );
  } catch {
    return null;
  }
}

/**
 * Converts the request, buffering the body up to `limit` bytes (the
 * collector's own, smaller limit decides in the core).
 */
export async function toRequest(
  req: IncomingMessage,
  url: URL,
  limit: number,
): Promise<Request> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || name.startsWith(':')) continue;
    for (const v of Array.isArray(value) ? value : [value])
      headers.append(name, v);
  }
  const method = req.method ?? 'GET';
  let body: Uint8Array<ArrayBuffer> | null = null;
  if (method !== 'GET' && method !== 'HEAD') {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > limit) throw new BridgeError(413, 'payload_too_large');
      chunks.push(chunk);
    }
    body = new Uint8Array(Buffer.concat(chunks));
  }
  try {
    return new Request(url, { method, headers, body });
  } catch {
    throw new BridgeError(400, 'bad_request');
  }
}

/** Writes a `Response` to the node response: status, headers, streamed body. */
export async function sendResponse(
  res: ServerResponse,
  response: Response,
  head = false,
): Promise<void> {
  res.statusCode = response.status;
  for (const [name, value] of response.headers) {
    if (name !== 'set-cookie') res.setHeader(name, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) res.setHeader('set-cookie', cookies);
  if (head || response.body === null) {
    res.end();
    return;
  }
  await pipeline(
    Readable.fromWeb(response.body as unknown as NodeWebStream),
    res,
  );
}

/**
 * Records the request when `res` finishes. `route` is read then, so a
 * router that only knows its match after handling can answer late. Returns
 * at once; a failure goes to `record_failed` and never reaches the response.
 */
export function recordOnFinish(
  zw: Zaehlwerk,
  req: IncomingMessage,
  res: ServerResponse,
  route: () => string | null,
): void {
  res.once('finish', () => {
    try {
      const contentType = res.getHeader('content-type');
      void zw
        .record({
          method: req.method ?? 'GET',
          // Express rewrites req.url under a mount path; originalUrl is whole.
          url: (req as { originalUrl?: string }).originalUrl ?? req.url,
          route: route(),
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
}
