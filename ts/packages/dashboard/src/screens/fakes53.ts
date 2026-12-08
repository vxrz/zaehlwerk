import type { Meta, StatsAnswer, AccessLogPage } from '../api/types.js';
import { META, fakeFetch, jsonResponse } from '../test/fakes.js';

/** A meta with every dimension the screens need and the rights to open them. */
export const META53: Meta = {
  ...META,
  dimensions: ['route', 'name', 'referrer_host', 'device', 'country'],
  rights: { view: true, admin: false, audit: true },
  access_log: true,
  access_log_exportable: false,
};

export const answer = (
  rows: StatsAnswer['rows'],
  suppressed: StatsAnswer['suppressed'] = [],
  partial: StatsAnswer['partial'] = [],
): StatsAnswer => ({
  profile: 'internal-betrvg',
  k: 5,
  rows,
  suppressed,
  partial,
});

export interface Api53 {
  meta?: Meta;
  /** Answers one stats question: its dimensions and the full URL. */
  stats?: (dims: string[], url: URL) => StatsAnswer | Response;
  /** Answers one stats question asked with `format=csv`: its CSV text. */
  statsCsv?: (dims: string[], url: URL) => string | Response;
  /** Answers one access-log request. */
  log?: (url: URL) => AccessLogPage | Response;
  /** The text of a CSV page and the next id. */
  csv?: (url: URL) => { text: string; next?: string } | Response;
}

/** A fake `fetch` for the whole API; it records the URLs it was asked for. */
export function fakeApi53(api: Api53) {
  return fakeFetch((url) => {
    const path = url.pathname.split('/').pop();
    if (path === 'meta') return jsonResponse(api.meta ?? META53);
    if (path === 'stats' && url.searchParams.get('format') === 'csv') {
      const r = api.statsCsv?.(url.searchParams.getAll('dimension'), url);
      if (r === undefined)
        return jsonResponse({ error: 'invalid_question' }, 400);
      return r instanceof Response
        ? r
        : new Response(r, { headers: { 'content-type': 'text/csv' } });
    }
    if (path === 'stats') {
      const r = api.stats?.(url.searchParams.getAll('dimension'), url);
      if (r === undefined)
        return jsonResponse({ error: 'invalid_question' }, 400);
      return r instanceof Response ? r : jsonResponse(r);
    }
    if (url.searchParams.get('format') === 'csv') {
      const r = api.csv?.(url);
      if (r === undefined) return jsonResponse({ error: 'forbidden' }, 403);
      if (r instanceof Response) return r;
      return new Response(r.text, {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          ...(r.next === undefined ? {} : { 'x-zaehlwerk-next': r.next }),
        },
      });
    }
    const r = api.log?.(url);
    if (r === undefined) return jsonResponse({ error: 'forbidden' }, 403);
    return r instanceof Response ? r : jsonResponse(r);
  });
}
