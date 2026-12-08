import { classifyDevice } from './device.js';
import { visitorHash } from './hash.js';
import { filterProps } from './props.js';
import { referrerHost } from './referrer.js';
import { truncateTs } from './time.js';
import { keptUtmSource } from './utm.js';
import type {
  EventRow,
  IngestContext,
  TrackInput,
  ViewInput,
} from './types.js';

/**
 * The only place IP address, user agent, user id and raw path are read. The
 * returned row carries none of them; null means "not recorded".
 */
export async function ingest(
  input: ViewInput | TrackInput,
  ctx: IngestContext,
): Promise<EventRow | null> {
  const { profile } = ctx;
  const at: unknown = input.at;
  if (typeof at !== 'number' || !Number.isSafeInteger(at)) {
    throw new TypeError('ingest: at must be an integer millisecond timestamp');
  }
  const userId = nonEmpty(input.userId);
  const ip = nonEmpty(input.ip);
  const userAgent = typeof input.userAgent === 'string' ? input.userAgent : '';

  let name: string;
  let props: EventRow['props'] = null;
  if (input.kind === 'view') {
    const route: unknown = input.route;
    if (route !== null && typeof route !== 'string') {
      throw new TypeError('ingest: route must be a string or null');
    }
    if (route === null || route === '') return null;
    name = route;
  } else {
    const n: unknown = input.name;
    if (typeof n !== 'string' || n === '') {
      throw new TypeError('ingest: event name must be a non-empty string');
    }
    name = n;
    const allowed: unknown = Object.hasOwn(ctx.props, name)
      ? ctx.props[name]
      : undefined;
    props = filterProps(
      input.props,
      Array.isArray(allowed) ? (allowed as string[]) : undefined,
    );
  }

  const visitor = await visitorHash(
    profile.visitor.identity,
    { userId, ip, userAgent },
    ctx.app,
    input.at,
    ctx.salts,
  );

  const countryOn = profile.country.allowed && ctx.country?.enabled === true;
  const country =
    countryOn && ip !== undefined
      ? normalizeCountry(ctx.country?.lookup(ip))
      : null;

  return {
    ts: truncateTs(input.at, profile.time_resolution),
    app: ctx.app,
    kind: input.kind,
    name,
    props,
    visitor,
    referrer_host:
      profile.referrer_host && input.kind === 'view'
        ? referrerHost(input.referrer)
        : null,
    // Only views, only where the host turned it on (decision 0014).
    ...(profile.utm_source &&
    ctx.utmSource !== undefined &&
    input.kind === 'view'
      ? { utm_source: keptUtmSource(input.utmSource, ctx.utmSource.allow) }
      : {}),
    country,
    device: classifyDevice(userAgent),
  };
}

function nonEmpty(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

function normalizeCountry(code: unknown): string | null {
  if (typeof code !== 'string') return null;
  const upper = code.toUpperCase();
  return /^[A-Z]{2}$/.test(upper) ? upper : null;
}
