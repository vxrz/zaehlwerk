import { classifyDevice } from './device.js';
import { visitorHash } from './hash.js';
import { filterProps } from './props.js';
import { referrerHost } from './referrer.js';
import { truncateTs } from './time.js';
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
  let name: string;
  let props: EventRow['props'] = null;
  if (input.kind === 'view') {
    if (input.route === null || input.route === '') return null;
    name = input.route;
  } else {
    if (input.name === '') return null;
    name = input.name;
    props = filterProps(input.props, ctx.props[name]);
  }

  const visitor = await visitorHash(
    profile.visitor.identity,
    { userId: input.userId, ip: input.ip, userAgent: input.userAgent },
    ctx.app,
    input.at,
    ctx.salts,
  );

  const countryOn = profile.country.allowed && ctx.country?.enabled === true;
  const country =
    countryOn && input.ip !== undefined
      ? normalizeCountry(ctx.country?.lookup(input.ip))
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
    country,
    device: classifyDevice(input.userAgent),
  };
}

function normalizeCountry(code: string | null | undefined): string | null {
  return code === null || code === undefined || code === ''
    ? null
    : code.toUpperCase();
}
