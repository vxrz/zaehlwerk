import type { CollectorConfig } from './config.js';

/** Default largest beacon body in bytes. */
export const COLLECT_BODY_LIMIT = 1024;
/** The largest `collector.bodyLimit` allowed; adapters accept bodies this big. */
export const COLLECT_MAX_BODY_LIMIT = 65_536;
/** Default beacons per client address and minute, per process. */
export const COLLECT_RATE_LIMIT = 60;
const WINDOW_MS = 60_000;
/** At most this many addresses are tracked; the oldest window gives way. */
const MAX_KEYS = 10_000;
/** Longest `rateLimitKey` that counts; a longer one is treated as no key. */
const MAX_HOST_KEY = 256;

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
 *
 * This is the rule the collector applies to every beacon, exported so a
 * host can check its `collector.routes` list at build time. It does not
 * check the allow-list itself; a route must also be on `collector.routes`.
 *
 * @example
 * isRouteTemplate('/processes/:id'); // true
 * isRouteTemplate('/processes/4711'); // false: a raw id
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

/** Web Vitals values (decision 0018): ms for LCP and INP, CLS in thousandths. */
export interface VitalsValues {
  lcp?: number;
  inp?: number;
  cls?: number;
}

/** A parsed beacon: a view, or with `vitals` a Web Vitals sample. */
export interface Beacon {
  route: string;
  referrer?: string;
  vitals?: VitalsValues;
}

const VITALS_MAX = 2_147_483_647;

function parseVitals(v: unknown): VitalsValues | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return;
  const out: VitalsValues = {};
  for (const [key, value] of Object.entries(v)) {
    if (key !== 'lcp' && key !== 'inp' && key !== 'cls') return;
    if (!Number.isInteger(value) || (value as number) < 0) return;
    if ((value as number) > VITALS_MAX) return;
    out[key] = value as number;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * The beacon body `{ route, referrer? }`, or with `vitals` allowed also
 * `{ route, vitals }`; else a rejection.
 */
export function parseBeacon(
  text: string,
  vitals = false,
): Beacon | CollectRejection {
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
    if (key !== 'route' && key !== 'referrer' && (key !== 'vitals' || !vitals))
      return 'malformed';
  if (typeof b.route !== 'string') return 'malformed';
  if (b.vitals !== undefined) {
    const values = parseVitals(b.vitals);
    if (values === undefined || b.referrer !== undefined) return 'malformed';
    return { route: b.route, vitals: values };
  }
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
export function createRateLimiter(limit: number, maxKeys = MAX_KEYS) {
  // Insertion order is start order: a window is re-inserted when it restarts.
  const windows = new Map<string, { start: number; count: number }>();
  return {
    /** Counts one request; returns the seconds to wait when over the limit. */
    take(key: string, now: number): number | undefined {
      // Drop expired windows from the front; stops at the first live one.
      for (const [k, w] of windows) {
        if (now - w.start < WINDOW_MS) break;
        windows.delete(k);
      }
      const w = windows.get(key);
      if (w === undefined || now - w.start >= WINDOW_MS) {
        windows.delete(key);
        // Bounded memory: under a flood of new addresses the oldest window
        // gives way (its address may then send again early).
        if (windows.size >= maxKeys) {
          const oldest = windows.keys().next();
          if (oldest.done !== true) windows.delete(oldest.value);
        }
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
 * on the allow-list (returned so the response can name it).
 * `Sec-Fetch-Site: same-origin` is the browser's own verdict and wins.
 * Without it, `Origin` is compared by host with `hosts` (the request URL's
 * host, the `Host` header and, behind a trusted proxy, `X-Forwarded-Host`),
 * so a TLS-terminating proxy does not make the page look foreign. Requests
 * without `Origin` and `Sec-Fetch-Site` (not from a browser) pass: they can
 * forge either header anyway.
 */
export function originOf(
  request: Request,
  origins: readonly string[],
  hosts: readonly string[],
): { ok: false } | { ok: true; cors?: string } {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  if (site === 'same-origin') return { ok: true };
  if (origin !== null && origin !== 'null') {
    if (origins.includes(origin)) return { ok: true, cors: origin };
    if (site !== null && site !== 'none') return { ok: false };
    let host: string;
    try {
      host = new URL(origin).host.toLowerCase();
    } catch {
      return { ok: false };
    }
    return hosts.includes(host) ? { ok: true } : { ok: false };
  }
  if (site === null || site === 'none') return { ok: true };
  return { ok: false };
}

/** The hosts a same-origin page may have, as `originOf` compares them. */
export function ownHosts(request: Request, trustProxy: boolean): string[] {
  const out = [new URL(request.url).host.toLowerCase()];
  const host = request.headers.get('host');
  if (host !== null) out.push(host.trim().toLowerCase());
  const forwarded = request.headers.get('x-forwarded-host');
  if (trustProxy && forwarded !== null)
    for (const h of forwarded.split(',')) out.push(h.trim().toLowerCase());
  return out;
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
  /** The host's `collector.rateLimitKey`, called with the framework's request. */
  hostKey?(
    request: Request,
    ctx: C,
  ): string | null | undefined | Promise<string | null | undefined>;
  /** Whether `X-Forwarded-Host` may name the page's own host. */
  trustProxy: boolean;
  /**
   * Records a validated Web Vitals sample; only with `collector.vitals`.
   * Without it a beacon with `vitals` is malformed.
   */
  vitals?(
    beacon: { route: string; vitals: VitalsValues },
    request: Request,
    ctx: C,
  ): Promise<unknown>;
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
  const perKey = deps.config.rateLimit ?? COLLECT_RATE_LIMIT;
  const keyLimiter = createRateLimiter(perKey);
  const addressLimiter = createRateLimiter(perKey);
  // With a host key the address only bounds one abusive client, whose key
  // can rotate: a higher ceiling (spec "Collector").
  const ceilingLimiter = createRateLimiter(
    deps.config.rateLimitPerAddress ?? perKey * 10,
  );

  return async function collect(request: Request, ctx: C): Promise<Response> {
    const from = originOf(request, origins, ownHosts(request, deps.trustProxy));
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
    let hostKey: string | null | undefined;
    if (deps.hostKey !== undefined) {
      try {
        hostKey = await deps.hostKey(request, ctx);
      } catch {
        // A failing callback means the address alone limits; never the key.
        hostKey = undefined;
      }
    }
    const address = deps.client(request, ctx);
    const now = deps.now();
    // With a key, the key bucket decides first: a refused request is not
    // counted in the address ceiling, so one noisy key cannot drain it.
    const wait =
      typeof hostKey === 'string' &&
      hostKey !== '' &&
      hostKey.length <= MAX_HOST_KEY
        ? (keyLimiter.take(hostKey, now) ?? ceilingLimiter.take(address, now))
        : addressLimiter.take(address, now);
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

    const beacon = parseBeacon(text, deps.vitals !== undefined);
    try {
      const reason: CollectRejection | undefined =
        typeof beacon === 'string'
          ? beacon
          : !isRouteTemplate(beacon.route)
            ? 'invalid_route'
            : !isAllowedRoute(beacon.route, deps.config.routes)
              ? 'unknown_route'
              : undefined;
      if (reason !== undefined || typeof beacon === 'string') {
        // Counted without content: the route is never kept.
        await deps.reject(reason ?? 'malformed');
        return reply(400, { error: 'invalid_beacon', reason }, cors);
      }
      if (beacon.vitals !== undefined && deps.vitals !== undefined)
        await deps.vitals(
          { route: beacon.route, vitals: beacon.vitals },
          request,
          ctx,
        );
      else await deps.record(beacon, request, ctx);
      return reply(204, undefined, cors);
    } catch (error) {
      deps.fail(error);
      return reply(500, { error: 'internal' }, cors);
    }
  };
}
