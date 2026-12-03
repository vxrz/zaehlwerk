import type { HeadersLike, RecordInput, ResolvedConfig } from './config.js';

/** Reads one header from a `Headers` object or a Node-style record. */
export function header(
  headers: HeadersLike | undefined,
  name: string,
): string | undefined {
  if (headers === undefined) return undefined;
  if (typeof (headers as { get?: unknown }).get === 'function') {
    const v = (headers as { get(n: string): string | null }).get(name);
    return v ?? undefined;
  }
  const rec = headers as Record<string, string | string[] | undefined>;
  const lower = name.toLowerCase();
  const key = Object.keys(rec).find((k) => k.toLowerCase() === lower);
  const v = key === undefined ? undefined : rec[key];
  return Array.isArray(v) ? v.join(', ') : v;
}

/** Strips an IPv4-mapped IPv6 prefix and IPv6 brackets. */
function normalizeIp(ip: string): string {
  const s = ip.trim().replace(/^\[(.*)\]$/, '$1');
  return s.startsWith('::ffff:') && s.includes('.') ? s.slice(7) : s;
}

/**
 * The client address. The chain is the `X-Forwarded-For` addresses
 * followed by the connection's; with a hop count the client is that many
 * places from the end, with a list of proxies it is the last address not
 * in the list. Without `trustProxy` the header is ignored.
 */
export function clientIp(
  forwardedFor: string | undefined,
  remoteAddress: string | undefined,
  trust: ResolvedConfig['trustProxy'],
): string | undefined {
  const remote =
    remoteAddress === undefined || remoteAddress === ''
      ? undefined
      : normalizeIp(remoteAddress);
  if (trust === false || forwardedFor === undefined || remote === undefined)
    return remote;
  const chain = [
    ...forwardedFor
      .split(',')
      .map((s) => normalizeIp(s))
      .filter((s) => s !== ''),
    remote,
  ];
  if (typeof trust === 'number')
    return chain[Math.max(0, chain.length - 1 - trust)];
  const proxies = new Set(trust.map(normalizeIp));
  for (let i = chain.length - 1; i >= 0; i--) {
    const addr = chain[i] as string;
    if (!proxies.has(addr)) return addr;
  }
  return chain[0];
}

const PREFETCH = (r: RecordInput): boolean => {
  const purpose = (
    header(r.headers, 'sec-purpose') ??
    header(r.headers, 'purpose') ??
    ''
  ).toLowerCase();
  return (
    purpose.includes('prefetch') ||
    header(r.headers, 'next-router-prefetch') !== undefined
  );
};

/** Whether a finished request counts as a page view under `views`. */
export function isView(
  r: RecordInput,
  views: ResolvedConfig['views'],
): boolean {
  if (views === 'none') return false;
  if (r.method.toUpperCase() !== 'GET' || PREFETCH(r)) return false;
  if (r.status < 200 || r.status > 299) return false;
  if (views === 'all') return true;
  if (views === 'html') return /^\s*text\/html\b/i.test(r.contentType ?? '');
  return views(r);
}

/** A segment that matches the rest of the path: `*`, `{*splat}`, `:path(*)`, `[...slug]`. */
const CATCH_ALL = /^(\*\w*|\{\*\w*\}|:\w+(\(\.?\*\)|\*)|\[\[?\.\.\.\w+\]\]?)$/;

/**
 * The template to record: a route that is only a catch-all is null; a
 * catch-all after a fixed prefix becomes the prefix and `*`.
 */
export function recordedRoute(route: string): string | null {
  const segments = route.split('/');
  const last = segments.length - 1;
  if (!CATCH_ALL.test(segments[last] ?? '')) return route;
  const prefix = segments.slice(0, last).join('/');
  return prefix === '' ? null : `${prefix}/*`;
}

/** `routes.exclude`: a template, a prefix ending in `*`, or a RegExp. */
export function isExcluded(
  route: string,
  exclude: readonly (string | RegExp)[],
): boolean {
  return exclude.some((p) =>
    typeof p === 'string'
      ? p.endsWith('*')
        ? route.startsWith(p.slice(0, -1))
        : route === p
      : p.test(route),
  );
}

// Crawlers, link previews, monitors, headless browsers and HTTP libraries.
const BOT =
  /bot\b|bot\/|crawl|spider|slurp|scrape|archiver|facebookexternalhit|embedly|preview|headless|lighthouse|pingdom|uptime|monitor|python-requests|python-urllib|aiohttp|httpx|go-http-client|okhttp|java\/|curl\/|wget\/|libwww|axios\/|node-fetch|undici|postman/i;

/** Known bots and crawlers, by user agent. */
export function isBot(userAgent: string | undefined): boolean {
  return userAgent !== undefined && BOT.test(userAgent);
}
