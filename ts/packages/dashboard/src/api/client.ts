import { ApiError, errorFromResponse } from './errors.js';
import type {
  AccessLogPage,
  AccessLogParams,
  Annotation,
  Meta,
  StatsAnswer,
  StatsQuestion,
} from './types.js';

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface ClientOptions {
  /** Where the API is, e.g. `/zw/api/v1`. */
  api: string;
  /**
   * The host's own `fetch` (bearer token, CSRF header). Read on every
   * request, so it may be replaced later. Default: the global `fetch`.
   */
  fetch?: () => FetchLike | undefined;
}

/** The query string of a question; parameter names as in the spec. */
export function statsParams(q: StatsQuestion): URLSearchParams {
  const p = new URLSearchParams();
  p.set('metrics', q.metrics.join(','));
  for (const d of q.dimensions ?? []) p.append('dimension', d);
  for (const [dim, value] of Object.entries(q.filters ?? {}).sort(([a], [b]) =>
    a < b ? -1 : 1,
  ))
    p.set(`filter.${dim}`, value);
  if (q.granularity !== undefined) p.set('granularity', q.granularity);
  p.set('from', q.period.from);
  p.set('to', q.period.to);
  return p;
}

/**
 * A typed client for the HTTP API. Meta is fetched once; each stats answer
 * is cached per question for the life of the client (concurrent identical
 * questions share one request); failures are not cached, so a retry asks
 * again. The access log is never cached: reading it is itself logged.
 */
export class ApiClient {
  readonly #base: string;
  readonly #fetch: ClientOptions['fetch'];
  #meta: Promise<Meta> | undefined;
  readonly #stats = new Map<string, Promise<StatsAnswer>>();
  readonly #annotations = new Map<string, Promise<Annotation[]>>();

  constructor(options: ClientOptions) {
    this.#base = options.api.replace(/\/+$/, '');
    this.#fetch = options.fetch;
  }

  meta(): Promise<Meta> {
    this.#meta ??= this.#get<Meta>('meta').catch((e: unknown) => {
      this.#meta = undefined;
      throw e;
    });
    return this.#meta;
  }

  stats(question: StatsQuestion): Promise<StatsAnswer> {
    const query = statsParams(question).toString();
    let answer = this.#stats.get(query);
    if (answer === undefined) {
      answer = this.#get<StatsAnswer>('stats', query).catch((e: unknown) => {
        this.#stats.delete(query);
        throw e;
      });
      this.#stats.set(query, answer);
    }
    return answer;
  }

  /**
   * The operator's notes on the days of a period (inclusive), cached per
   * period like a stats answer. A server without annotations answers 404:
   * that is an error here, and the caller leaves the notes out.
   */
  annotations(period: { from: string; to: string }): Promise<Annotation[]> {
    const query = new URLSearchParams({
      from: period.from,
      to: period.to,
    }).toString();
    let notes = this.#annotations.get(query);
    if (notes === undefined) {
      notes = this.#get<{ annotations: Annotation[] }>(
        'annotations',
        query,
      ).then(
        (body) => (Array.isArray(body.annotations) ? body.annotations : []),
        (e: unknown) => {
          this.#annotations.delete(query);
          throw e;
        },
      );
      this.#annotations.set(query, notes);
    }
    return notes;
  }

  /** All questions at once, in parallel; rejects with the first failure. */
  statsAll(questions: StatsQuestion[]): Promise<StatsAnswer[]> {
    return Promise.all(questions.map((q) => this.stats(q)));
  }

  accessLog(params: AccessLogParams = {}): Promise<AccessLogPage> {
    const p = new URLSearchParams();
    if (params.limit !== undefined) p.set('limit', String(params.limit));
    if (params.before !== undefined) p.set('before', params.before);
    if (params.actor !== undefined) p.set('actor', params.actor);
    if (params.outcome !== undefined) p.set('outcome', params.outcome);
    return this.#get<AccessLogPage>('access-log', p.toString());
  }

  /**
   * One page of the access log as CSV (`format=csv`; only where the profile
   * exports it), as the server wrote it, with the id for the next page from
   * the `x-zaehlwerk-next` header. Not cached.
   */
  async accessLogCsv(
    params: AccessLogParams = {},
  ): Promise<{ csv: string; next: string | null }> {
    const p = new URLSearchParams({ format: 'csv' });
    if (params.limit !== undefined) p.set('limit', String(params.limit));
    if (params.before !== undefined) p.set('before', params.before);
    if (params.actor !== undefined) p.set('actor', params.actor);
    if (params.outcome !== undefined) p.set('outcome', params.outcome);
    const response = await this.#request(
      'access-log',
      p.toString(),
      'text/csv',
    );
    if (!response.ok) {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        // No JSON body: the status says enough.
      }
      throw errorFromResponse(response.status, body);
    }
    let csv: string;
    try {
      csv = await response.text();
    } catch (e) {
      throw new ApiError('server', response.status, 'Unreadable answer', {
        cause: e,
      });
    }
    const next = response.headers.get('x-zaehlwerk-next');
    return { csv, next: next === null || next === '' ? null : next };
  }

  async #request(
    endpoint: string,
    query: string,
    accept: string,
  ): Promise<Response> {
    const url = `${this.#base}/${endpoint}${query === '' ? '' : `?${query}`}`;
    const doFetch: FetchLike =
      this.#fetch?.() ?? ((input, init) => globalThis.fetch(input, init));
    try {
      return await doFetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { accept },
      });
    } catch (e) {
      throw new ApiError('network', 0, 'The API could not be reached', {
        cause: e,
      });
    }
  }

  async #get<T>(endpoint: string, query = ''): Promise<T> {
    const response = await this.#request(endpoint, query, 'application/json');
    let body: unknown;
    try {
      body = await response.json();
    } catch (e) {
      if (response.ok)
        throw new ApiError('server', response.status, 'Unreadable answer', {
          cause: e,
        });
    }
    if (!response.ok) throw errorFromResponse(response.status, body);
    return body as T;
  }
}
