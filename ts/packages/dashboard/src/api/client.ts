import { ApiError, errorFromResponse } from './errors.js';
import type {
  AccessLogPage,
  AccessLogParams,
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

  /** All questions at once, in parallel; rejects with the first failure. */
  statsAll(questions: StatsQuestion[]): Promise<StatsAnswer[]> {
    return Promise.all(questions.map((q) => this.stats(q)));
  }

  accessLog(params: AccessLogParams = {}): Promise<AccessLogPage> {
    const p = new URLSearchParams();
    if (params.limit !== undefined) p.set('limit', String(params.limit));
    if (params.before !== undefined) p.set('before', String(params.before));
    return this.#get<AccessLogPage>('access-log', p.toString());
  }

  async #get<T>(endpoint: string, query = ''): Promise<T> {
    const url = `${this.#base}/${endpoint}${query === '' ? '' : `?${query}`}`;
    const doFetch: FetchLike =
      this.#fetch?.() ?? ((input, init) => globalThis.fetch(input, init));
    let response: Response;
    try {
      response = await doFetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      });
    } catch (e) {
      throw new ApiError('network', 0, 'The API could not be reached', {
        cause: e,
      });
    }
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
