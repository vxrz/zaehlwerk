/** The longest campaign source kept (decision 0014). */
export const UTM_SOURCE_MAX = 64;
const VALID = /^[a-z0-9._-]{1,64}$/;

/**
 * A campaign source as stored: trimmed, lower-cased, runs of white space
 * as `-`, then only `[a-z0-9._-]`, 1 to 64 characters. Null for anything
 * else, so an email address, a URL or other free text never reaches the
 * database.
 */
export function normalizeUtmSource(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // Bounded before any work: a long value is dropped anyway.
  if (raw.length > 4 * UTM_SOURCE_MAX) return null;
  const v = raw.trim().toLowerCase().replace(/\s+/g, '-');
  return VALID.test(v) ? v : null;
}

/**
 * The first `utm_source` parameter of a request URL (absolute, or a path
 * with a query), as it arrives; undefined when there is none. The URL is
 * not kept.
 */
export function utmSourceOfUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  const q = url.indexOf('?');
  if (q < 0) return undefined;
  const end = url.indexOf('#', q);
  const params = new URLSearchParams(
    url.slice(q + 1, end < 0 ? undefined : end),
  );
  return params.get('utm_source') ?? undefined;
}

/** The source kept for a view under `utmSource`, or null. */
export function keptUtmSource(
  raw: unknown,
  allow: ReadonlySet<string> | undefined,
): string | null {
  const v = normalizeUtmSource(raw);
  if (v === null) return null;
  return allow === undefined || allow.has(v) ? v : null;
}
