import type { CollectorConfig } from './config.js';

/** Default largest beacon body in bytes. */
export const COLLECT_BODY_LIMIT = 1024;
/** Default beacons per client address and minute, per process. */
export const COLLECT_RATE_LIMIT = 60;
const WINDOW_MS = 60_000;
/** Above this many tracked addresses, expired windows are swept. */
const SWEEP_AT = 10_000;

const MAX_ROUTE = 200;
const MAX_SEGMENTS = 16;
const PARAM = /^:[A-Za-z_][A-Za-z0-9_]*$/;
const LITERAL = /^[A-Za-z0-9._~!$&'()*+,;=:-]+$/;
const DIGITS = /^\d+$/;
const UUID =
  /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const LONG_HEX = /^[0-9a-f]{16,}$/i;

/** Why a beacon was dropped before storage; the content is never kept. */
export type CollectRejection = 'malformed' | 'invalid_route' | 'unknown_route';

/**
 * Whether `route` looks like a route template (spec "Collector"): starts
 * with `/`, at most 200 characters and 16 segments, parameters only as
 * `:name`, no query, fragment, `@` or `%`, and no segment that looks like a
 * value (only digits, a UUID, 16 or more hex digits). `*` is allowed only
 * as the last segment.
 */
export function isRouteTemplate(route: string): boolean {
  if (route.length > MAX_ROUTE || !route.startsWith('/')) return false;
  if (/[?#@%\s]/.test(route)) return false;
  if (route === '/') return true;
  const segments = route.slice(1).split('/');
  if (segments.length > MAX_SEGMENTS) return false;
  return segments.every((s, i) => {
    if (s === '') return i === segments.length - 1 && i > 0; // trailing slash
    if (s === '*') return i === segments.length - 1;
    if (s.startsWith(':')) return PARAM.test(s);
    if (!LITERAL.test(s)) return false;
    return !DIGITS.test(s) && !UUID.test(s) && !LONG_HEX.test(s);
  });
}

/** Whether the allow-list accepts `route`; a throwing predicate rejects. */
export function isAllowedRoute(
  route: string,
  routes: CollectorConfig['routes'],
): boolean {
  if (routes === undefined) return true;
  if (typeof routes === 'function') {
    try {
      return (routes(route) as unknown) === true;
    } catch {
      return false;
    }
  }
  return routes.includes(route);
}

/** The beacon body `{ route, referrer? }`, or a rejection. */
export function parseBeacon(
  text: string,
): { route: string; referrer?: string } | CollectRejection {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return 'malformed';
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return 'malformed';
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b))
    if (key !== 'route' && key !== 'referrer') return 'malformed';
  if (typeof b.route !== 'string') return 'malformed';
  if (b.referrer !== undefined && b.referrer !== null) {
    if (typeof b.referrer !== 'string') return 'malformed';
    return { route: b.route, referrer: b.referrer };
  }
  return { route: b.route };
}

/**
 * Fixed one-minute windows per client address, in memory and per process.
 * Addresses are held only until their window ends and never stored.
 */
export function createRateLimiter(limit: number) {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    /** Counts one request; returns the seconds to wait when over the limit. */
    take(key: string, now: number): number | undefined {
      if (windows.size > SWEEP_AT)
        for (const [k, w] of windows)
          if (now - w.start >= WINDOW_MS) windows.delete(k);
      const w = windows.get(key);
      if (w === undefined || now - w.start >= WINDOW_MS) {
        windows.set(key, { start: now, count: 1 });
        return undefined;
      }
      w.count += 1;
      if (w.count <= limit) return undefined;
      return Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000));
    },
  };
}

/**
 * Reads at most `limit` bytes of the body as UTF-8; undefined when it is
 * longer (the rest is not read).
 */
export async function readLimited(
  request: Request,
  limit: number,
): Promise<string | undefined> {
  const length = request.headers.get('content-length');
  if (length !== null && Number(length) > limit) return undefined;
  if (request.body === null) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/**
 * Whether a browser request comes from the page's own origin, or from one
 * on the allow-list (returned so the response can name it). Requests
 * without `Origin` and `Sec-Fetch-Site` (not from a browser) pass: they
 * can forge either header anyway.
 */
export function originOf(
  request: Request,
  origins: readonly string[],
): { ok: false } | { ok: true; cors?: string } {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  const own = new URL(request.url).origin;
  if (origin !== null && origin !== 'null') {
    if (origin === own) return { ok: true };
    return origins.includes(origin)
      ? { ok: true, cors: origin }
      : { ok: false };
  }
  if (site === null || site === 'same-origin' || site === 'none')
    return { ok: true };
  return { ok: false };
}

export interface CollectorDeps<C> {
  config: CollectorConfig;
  /** Records a validated beacon view like a server view. */
  record(
    beacon: { route: string; referrer?: string },
    request: Request,
    ctx: C,
  ): Promise<unknown>;
  /** Counts a dropped beacon in meta, without its content. */
  reject(reason: CollectRejection): Promise<void>;
  /** The client address the rate limit is keyed on. */
  client(request: Request, ctx: C): string;
  /** Reports a failure to `onWarning` (`record_failed`). */
  fail(error: unknown): void;
  now(): number;
}

function reply(
  status: number,
  body?: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      'cache-control': 'no-store',
      ...(body === undefined
        ? {}
        : { 'content-type': 'application/json; charset=utf-8' }),
      ...headers,
    },
  });
}

/** `POST <basePath>/collect` (spec "Collector"); public, not behind authorize. */
export function createCollector<C>(deps: CollectorDeps<C>) {
  const origins = deps.config.origins ?? [];
  const bodyLimit = deps.config.bodyLimit ?? COLLECT_BODY_LIMIT;
  const limiter = createRateLimiter(
    deps.config.rateLimit ?? COLLECT_RATE_LIMIT,
  );

  return async function collect(request: Request, ctx: C): Promise<Response> {
    const from = originOf(request, origins);
    const cors: Record<string, string> =
      from.ok && from.cors !== undefined
        ? { 'access-control-allow-origin': from.cors, vary: 'origin' }
        : origins.length > 0
          ? { vary: 'origin' }
          : {};
    if (request.method === 'OPTIONS') {
      if (!from.ok || from.cors === undefined)
        return reply(403, { error: 'forbidden_origin' });
      return reply(204, undefined, {
        ...cors,
        'access-control-allow-methods': 'POST',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '86400',
      });
    }
    if (request.method !== 'POST')
      return reply(
        405,
        { error: 'method_not_allowed' },
        { allow: origins.length > 0 ? 'POST, OPTIONS' : 'POST' },
      );
    if (!from.ok) return reply(403, { error: 'forbidden_origin' });
    const wait = limiter.take(deps.client(request, ctx), deps.now());
    if (wait !== undefined)
      return reply(
        429,
        { error: 'rate_limited' },
        { ...cors, 'retry-after': String(wait) },
      );
    const type = (request.headers.get('content-type') ?? '').toLowerCase();
    if (!/^(text\/plain|application\/json)\s*(;|$)/.test(type))
      return reply(415, { error: 'unsupported_media_type' }, cors);
    const text = await readLimited(request, bodyLimit);
    if (text === undefined)
      return reply(413, { error: 'payload_too_large' }, cors);

    const beacon = parseBeacon(text);
    const reason: CollectRejection | undefined =
      typeof beacon === 'string'
        ? beacon
        : !isRouteTemplate(beacon.route)
          ? 'invalid_route'
          : !isAllowedRoute(beacon.route, deps.config.routes)
            ? 'unknown_route'
            : undefined;
    try {
      if (reason !== undefined || typeof beacon === 'string') {
        await deps.reject(reason ?? 'malformed');
        return reply(400, { error: 'invalid_beacon', reason }, cors);
      }
      await deps.record(beacon, request, ctx);
      return reply(204, undefined, cors);
    } catch (error) {
      deps.fail(error);
      return reply(500, { error: 'internal' }, cors);
    }
  };
}
